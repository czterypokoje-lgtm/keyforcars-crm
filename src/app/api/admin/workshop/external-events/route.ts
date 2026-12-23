import { requireOfficeUserApi } from '@/lib/crmSession';
import { importStep } from '@/lib/googleCalendarImport';
import { countExternalEvents, removeExternalEventsBefore, saveExternalEvents, WorkshopUnavailable } from '@/lib/workshopAgenda';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const store = { save: saveExternalEvents, count: countExternalEvents, removeBefore: removeExternalEventsBefore };

/**
 * Brings the Google Calendar entries in the agenda (0147) up to date from a
 * fresh export: the agenda's "Google Agenda bijwerken". Office roles only.
 * The steps (begin, rows, finish) and their rules are importStep() in
 * src/lib/googleCalendarImport.ts; this route adds who may call it and the
 * database. These entries are no appointments: nothing here touches
 * kfc_workshop_appointment.
 */
export async function POST(request: Request) {
  const auth = await requireOfficeUserApi();
  if (auth.response) return auth.response;
  const input = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return json({ error: 'Ongeldige aanvraag', code: 'invalid' }, 400);
  try {
    const answer = await importStep(input, store, Date.now());
    if (answer.body.result === 'done') console.info('[workshop external-events]', JSON.stringify({ by: auth.user.id, total: answer.body.total, removed: answer.body.removed, kept: answer.body.kept }));
    return json(answer.body, answer.status);
  } catch (error) {
    console.error('[workshop external-events]', error);
    // 0147 not run on this database yet: say so instead of "try again later".
    const missing = error instanceof WorkshopUnavailable && /does not exist|schema cache/i.test(error.message);
    return json({ error: missing ? 'Migratie 0147 staat nog niet op deze database.' : 'Agenda niet beschikbaar', code: missing ? 'no_table' : 'service_error' }, 503);
  }
}
