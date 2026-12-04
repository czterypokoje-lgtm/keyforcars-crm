import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { recordFormSubmission } from '@/lib/inbox/form';
import { formLeadUsable, mapFormFields, type FormMap } from '@/lib/kfcFormFields';
import { toE164NL } from '@/lib/phone';
import type { WooShop } from '@/lib/kfcWoo';

/*
 * A site form (Contact Form 7 on a webshop) becomes a lead and a thread in
 * Gesprekken, so the office can answer it from the CRM.
 *
 * No alert is sent from here. The shop's own form mail still goes out, and the
 * lead alert of /api/leads (leadNotify) must not be reused: it has an
 * Autosleutel24 default address, and KeyForCars enquiries never go there.
 */

const cap = (value: string | null, max: number) => (value ? value.slice(0, max) : null);

export async function saveFormLead(shop: WooShop, payload: unknown): Promise<{ status: 'done' | 'ignored'; result: string }> {
  const body = (payload ?? {}) as { fields?: unknown; map?: FormMap };
  const lead = mapFormFields(body.fields, body.map ?? {});
  if (!formLeadUsable(lead)) return { status: 'ignored', result: 'form without an e-mail address, phone number or message' };

  const db = createSupabaseAdminClient();
  const source = `form:${shop}`.slice(0, 40);
  const phoneE164 = toE164NL(lead.phone);

  // The same phone number again within 72 hours is flagged, never dropped (as /api/leads does).
  let status: 'duplicate' | undefined;
  if (phoneE164) {
    const since = new Date(Date.now() - 72 * 3600_000).toISOString();
    const { data } = await db.from('leads').select('id').eq('phone_e164', phoneE164).gte('created_at', since).limit(1);
    if (data?.length) status = 'duplicate';
  }

  const inserted = await db.from('leads').insert({
    name: cap(lead.name, 120), email: lead.email, phone: lead.phone, phone_e164: phoneE164,
    service: cap(lead.subject, 120) ?? 'Contactformulier',
    location: cap(lead.company, 200),
    source,
    ...(status ? { status } : {}),
  }).select('id').single();
  // Thrown, so the inbox retries: nothing has been written yet.
  if (inserted.error) throw new Error(`Form ${shop}: ${inserted.error.message}`);
  const leadId = (inserted.data as { id: string }).id;

  // From here on a failure is logged, not retried: a retry would store the lead twice.
  const note = [
    lead.message,
    lead.company && `Bedrijf: ${lead.company}`,
    lead.kenteken && `Kenteken: ${lead.kenteken}`,
    ...Object.entries(lead.extra).map(([key, value]) => `${key}: ${value}`),
  ].filter(Boolean).join('\n').slice(0, 4000).trim();
  if (note) {
    const { error } = await db.from('lead_notes').insert({ lead_id: leadId, body: note, author_email: source });
    if (error) console.warn(`[kfc-forms] note of lead ${leadId} not saved: ${error.message}`);
  }
  try {
    await recordFormSubmission({
      leadId, source, name: lead.name, phone: lead.phone, email: lead.email,
      fields: {
        Naam: lead.name, 'E-mail': lead.email, Telefoon: lead.phone, Bedrijf: lead.company, Kenteken: lead.kenteken,
        Onderwerp: lead.subject, Bericht: lead.message, ...lead.extra,
      },
    });
  } catch (cause) {
    console.warn(`[kfc-forms] inbox thread of lead ${leadId} not created: ${(cause as Error).message}`);
  }
  return { status: 'done', result: `form saved as lead ${leadId}` };
}
