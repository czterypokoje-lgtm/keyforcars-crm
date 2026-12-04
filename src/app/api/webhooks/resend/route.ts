import { NextResponse, after } from 'next/server';
import { verifySvix } from '@/lib/inbox/emailIn';
import { drainEmailEvents, recordEmailEvent } from '@/lib/inbox/emailIntake';
import { isResendId } from '@/lib/inbox/emailParse';

export const dynamic = 'force-dynamic';
/* The answer is immediate; processing and the assistant's draft run in after() within this limit. */
export const maxDuration = 120;

/**
 * Resend `email.received` webhook: a mail forwarded from the office mailbox
 * has arrived at the CRM address.
 *
 * The one rule (0152): answer 200 only once the mail is safely recorded in
 * inbox_email_events, and right after that. Anything before it fails with a
 * non-200, so Resend retries (for about a day). Everything after it — fetching
 * the body, storing the message, copying attachments — runs after the answer
 * and may fail too, but then the event is retried by /api/cron/inbox-email.
 */
export async function POST(request: Request) {
  const raw = await request.text();
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: 'Niet beschikbaar' }, { status: 503 });
  if (!verifySvix(raw, request.headers, secret)) {
    return NextResponse.json({ error: 'Ongeldige handtekening' }, { status: 401 });
  }
  let event: { type?: string; created_at?: string; data?: Record<string, unknown> };
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'Ongeldige aanvraag' }, { status: 400 });
  }
  /* Delivery events (email.delivered, .bounced …) for our own replies come in phase 3. */
  if (event.type !== 'email.received') return NextResponse.json({ ok: true, ignored: event.type ?? null });

  const data = event.data ?? {};
  /* Signed by Resend but without an id: nothing we could ever fetch, so a retry would not help. */
  if (!isResendId(data.email_id)) {
    console.error('[resend] email.received without a usable email_id', JSON.stringify(data).slice(0, 300));
    return NextResponse.json({ ok: true, ignored: 'no-email-id' });
  }

  let recorded: { id: string; created: boolean };
  try {
    recorded = await recordEmailEvent({
      emailId: data.email_id,
      svixId: request.headers.get('svix-id'),
      source: 'webhook',
      envelope: data,
      receivedAt: data.created_at ?? event.created_at,
    });
  } catch (error) {
    console.error('[resend] could not record inbound mail; Resend will retry', error);
    return NextResponse.json({ error: 'Opslaan mislukt' }, { status: 500 });
  }

  /*
   * Recorded: from here on the mail cannot be lost. Answer now — a webhook
   * sender waits only seconds, and a slow answer counts as a failure that can
   * get the endpoint switched off — and process right after the answer.
   * Whatever does not finish here, the cron picks up (lease, then retry).
   */
  after(async () => {
    const followups: Promise<void>[] = [];
    try {
      await drainEmailEvents({
        budgetMs: 50_000,
        onlyId: recorded.id,
        schedule: (task) => {
          followups.push(task().catch((error) => console.error('[resend] follow-up failed', error)));
        },
      });
    } catch (error) {
      console.error('[resend] processing deferred to the cron', error);
    }
    await Promise.allSettled(followups);
  });
  return NextResponse.json({ ok: true, event: recorded.id, duplicate: !recorded.created });
}
