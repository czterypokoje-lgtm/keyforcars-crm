import 'server-only';
import { SITE_CONFIG } from '@/config/site.config';
import { IS_KEYFORCARS } from '@/config/install';
import { sendMail } from './email';
import { sendTelegram, sendTelegramLead } from './telegram';
import { block, esc, euro } from './telegramText';

/**
 * Tell the office a lead just came in.
 *
 * Until this existed, /api/leads inserted the row and returned. Nothing was
 * sent anywhere — no mail, no Telegram, no push. The only way to learn that
 * somebody had asked for a key at 23:40 was for a human to open the CRM and
 * look. 149 of the 199 leads in the table are still at status `new`, which is
 * not a triage backlog so much as a list of people nobody was told about.
 *
 * Two channels, because they fail differently:
 *
 *   e-mail     works today (RESEND_API_KEY is already set) and survives being
 *              read hours later, but nobody watches an inbox at 23:40.
 *   Telegram   is the one that actually buzzes a phone, and is free — but it
 *              needs TELEGRAM_BOT_TOKEN plus a chat id for the office, which
 *              is a thing somebody has to go and set up once.
 *
 * Best-effort by contract: a lead is saved before this runs, and a failure
 * here must never turn a captured lead into an error page for the customer.
 * But "best-effort" is not "silent" — every channel that is not configured
 * says so in the log, because an alert nobody receives is the bug this file
 * was written to end.
 */

export interface LeadAlert {
  id?: string | number | null;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  brand?: string | null;
  model?: string | null;
  year?: string | null;
  service?: string | null;
  location?: string | null;
  postcode?: string | null;
  kenteken?: string | null;
  source?: string | null;
  scenario?: string | null;
  quoted_price?: number | null;
  status?: string | null;
}

/*
 * SITE_CONFIG is Autosleutel24's public site. A KeyForCars lead is never mailed
 * there and never links to that CRM: without LEAD_ALERT_EMAIL the shop's own
 * MAIL_FROM mailbox gets the alert, and without either there is no mail.
 */
function alertAddress(): string | null {
  const configured = process.env.LEAD_ALERT_EMAIL?.trim();
  if (configured) return configured;
  if (!IS_KEYFORCARS) return SITE_CONFIG.email;
  return /[^\s<>]+@[^\s<>]+/.exec(process.env.MAIL_FROM ?? '')?.[0] ?? null;
}

function crmBase(): string {
  if (!IS_KEYFORCARS) return SITE_CONFIG.domain;
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return process.env.NEXT_PUBLIC_SITE_URL || (host ? `https://${host}` : '');
}

/** "Volkswagen Golf 2016", or null when the form did not ask. */
function carLine(lead: LeadAlert): string | null {
  const line = [lead.brand, lead.model, lead.year].filter(Boolean).join(' ');
  return line || null;
}

/**
 * The alert body, shared by both channels so they can never drift apart.
 *
 * Ordered by what decides whether to ring back first: who, on what number,
 * for which car and job, where. A quoted price only appears when the form
 * actually showed one — an invented figure here would be the figure the
 * technician repeats on the phone.
 */
function compose(lead: LeadAlert): { subject: string; text: string } {
  const car = carLine(lead);
  const who = lead.name?.trim() || 'Naam niet opgegeven';
  const where = [lead.postcode, lead.location].filter(Boolean).join(' · ') || 'Locatie onbekend';

  const lines = [
    `Nieuwe lead — ${who}`,
    '',
    `Telefoon:  ${lead.phone ?? '— (geen nummer opgegeven)'}`,
    lead.email ? `E-mail:    ${lead.email}` : null,
    `Locatie:   ${where}`,
    '',
    `Auto:      ${car ?? 'niet opgegeven'}${lead.kenteken ? ` (${lead.kenteken})` : ''}`,
    `Dienst:    ${lead.service ?? 'niet opgegeven'}`,
    lead.scenario ? `Situatie:  ${lead.scenario}` : null,
    typeof lead.quoted_price === 'number' ? `Richtprijs getoond: ${euro(lead.quoted_price)}` : null,
    '',
    `Bron:      ${lead.source ?? 'onbekend'}`,
    /*
     * The intake route flags a repeat of the same number inside 72 hours as
     * `duplicate` rather than dropping it. Saying so here stops somebody
     * ringing a customer who was already called this morning.
     */
    lead.status === 'duplicate'
      ? 'LET OP: zelfde nummer belde/mailde al binnen 72 uur — mogelijk dubbel.'
      : null,
    '',
    `Open in het CRM: ${crmBase()}/admin/leads`,
  ].filter((l) => l !== null);

  const subject = `Nieuwe lead: ${car ?? lead.service ?? 'aanvraag'}${lead.postcode ? ` — ${lead.postcode}` : ''}`;
  return { subject, text: lines.join('\n') };
}

/** Every office chat: the one in the environment plus everyone connected. */
async function officeChats(): Promise<Set<string>> {
  const chats = new Set<string>();
  if (process.env.TELEGRAM_OFFICE_CHAT_ID) chats.add(process.env.TELEGRAM_OFFICE_CHAT_ID);

  try {
    const { createSupabaseAdminClient } = await import('./supabase/admin');
    const { data } = await createSupabaseAdminClient()
      .from('admin_telegram')
      .select('telegram_chat_id');
    for (const row of data ?? []) chats.add(String(row.telegram_chat_id));
  } catch (error) {
    /* The env chat still gets it; a missing service key must not cost the
       alert entirely. */
    console.error('[lead-alert] admin_telegram lookup failed:', error);
  }
  return chats;
}

/**
 * The hero wizard alerts at the phone number, before the customer has chosen
 * a job or seen a price. Those answers arrive later on the same row, so this
 * follows up with them; otherwise Telegram stays on "Nog te bepalen" while the
 * CRM shows the real service.
 */
export async function notifyLeadDetails(lead: LeadAlert): Promise<void> {
  if (!process.env.TELEGRAM_BOT_TOKEN || !lead.id) return;

  const text = block(`Lead aangevuld — ${lead.name?.trim() || 'Naam niet opgegeven'}`, [
    ['Telefoon', lead.phone],
    ['Auto', carLine(lead)],
    ['Dienst', lead.service],
    ['Richtprijs getoond', typeof lead.quoted_price === 'number' ? euro(lead.quoted_price) : null],
  ]);
  for (const chat of await officeChats()) await sendTelegramLead(chat, text, String(lead.id));
}

/**
 * Fire the alert. Returns which channels actually delivered, so the caller
 * can log a lead that reached nobody rather than assuming it was seen.
 */
export async function notifyNewLead(lead: LeadAlert): Promise<{ mail: boolean; telegram: boolean }> {
  const { subject, text } = compose(lead);

  const officeMail = alertAddress();

  /* Both at once: neither is on the other's critical path, and a lead alert
     is not worth two sequential network round trips. */
  const [mail, telegram] = await Promise.all([
    officeMail
      ? sendMail({
          to: officeMail,
          subject,
          text,
          /* Reply goes to the customer when they left an address, so answering
             the alert answers the customer. Without one it stays with the office
             (sendMail's own default is Autosleutel24's address). */
          replyTo: lead.email ?? officeMail,
        }).catch(() => false)
      : false,

    (async () => {
      if (!process.env.TELEGRAM_BOT_TOKEN) return false;

      /*
       * Two audiences, one message.
       *
       * TELEGRAM_OFFICE_CHAT_ID is a single chat set in the environment, from
       * before anyone could connect their own. admin_telegram is everyone who
       * has since done so from Mijn profiel. Both get it, deduplicated — the
       * env chat is often one of the connected ones, and a lead alert arriving
       * twice trains people to stop reading it.
       *
       * With a lead id the alert carries its two answers as buttons, so being
       * called can be recorded from the notification instead of from a laptop
       * somebody is not sitting at.
       */
      const chats = await officeChats();
      if (!chats.size) return false;
      /* Escaped because a stray `&` or `<` in a name makes Telegram refuse the
         whole message, and the mail keeps the plain text. */
      for (const chat of chats) {
        if (lead.id) await sendTelegramLead(chat, esc(text), String(lead.id));
        else await sendTelegram(chat, esc(text));
      }
      return true;
    })().catch(() => false),
  ]);

  if (!mail && !telegram) {
    console.error(
      `[lead-alert] lead ${lead.id ?? '(unknown id)'} reached NOBODY. ` +
        'Set RESEND_API_KEY (e-mail) and/or TELEGRAM_BOT_TOKEN + TELEGRAM_OFFICE_CHAT_ID (push).'
    );
  } else if (!telegram) {
    console.warn(
      '[lead-alert] e-mail only — set TELEGRAM_OFFICE_CHAT_ID for a notification that ' +
        'actually buzzes a phone outside office hours.'
    );
  }

  return { mail, telegram };
}
