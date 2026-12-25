import { NextResponse } from 'next/server';
import { INBOX_V2 } from '@/config/install';
import { requireOfficeUserApi } from '@/lib/crmSession';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[pect]:.{1,318}$/;
const MAX_NOTE = 4000;
const MAX_TASK = 300;
const MAX_SNOOZE_DAYS = 60;
const MAX_THREADS = 40;

type Body = {
  key?: unknown;
  action?: unknown;
  userId?: unknown;
  until?: unknown;
  threadIds?: unknown;
  text?: unknown;
  leadId?: unknown;
  description?: unknown;
  dueAt?: unknown;
  taskId?: unknown;
};

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
const uuids = (value: unknown): string[] | null =>
  Array.isArray(value) && value.length <= MAX_THREADS && value.every((v) => typeof v === 'string' && UUID.test(v)) ? (value as string[]) : null;

/**
 * Gesprekken v2: what the office decides about a customer. Who has it, until
 * when it is parked, that it is handled, an internal note, the next step.
 *
 * Nothing here reaches the customer; sending stays in /api/admin/inbox. All
 * writes use the caller's session client, so RLS (0160, 0105, 0047, 0049:
 * owner and kantoor) is the real guard.
 */
export async function POST(request: Request) {
  if (!INBOX_V2) return bad('Niet beschikbaar', 404);
  const { user, response } = await requireOfficeUserApi();
  if (response) return response;

  let body: Body;
  try {
    body = await request.json();
  } catch {
    return bad('Ongeldige aanvraag');
  }
  if (!body || typeof body.key !== 'string' || !KEY.test(body.key)) return bad('Ongeldige klant');
  const key = body.key;
  const db = await createSupabaseServerClient();
  const now = new Date().toISOString();

  /* Only the columns named in `patch` change; a first decision about a customer creates the row. */
  const saveState = async (patch: Record<string, unknown>) => {
    const { error } = await db
      .from('inbox_contact_state')
      .upsert({ contact_key: key, ...patch, updated_by: user.id, updated_at: now }, { onConflict: 'contact_key' });
    if (error) console.error('[gesprekken] state write failed:', error.message);
    return !error;
  };

  switch (body.action) {
    case 'assign': {
      const target = body.userId === 'me' ? user.id : body.userId;
      if (target !== null && (typeof target !== 'string' || !UUID.test(target))) return bad('Ongeldige toewijzing');
      if (!(await saveState({ assigned_to: target }))) return bad('Opslaan mislukt', 500);
      break;
    }
    case 'snooze': {
      const until = typeof body.until === 'string' ? Date.parse(body.until) : Number.NaN;
      if (Number.isNaN(until) || until <= Date.now() || until > Date.now() + MAX_SNOOZE_DAYS * 86_400_000) {
        return bad('Kies een moment in de toekomst, binnen 60 dagen.');
      }
      if (!(await saveState({ snoozed_until: new Date(until).toISOString(), snoozed_at: now }))) return bad('Opslaan mislukt', 500);
      break;
    }
    case 'unsnooze': {
      if (!(await saveState({ snoozed_until: null, snoozed_at: null }))) return bad('Opslaan mislukt', 500);
      break;
    }
    case 'done': {
      /*
       * Handled: stamp the customer and close their open threads, so the old
       * screen and the webhooks (a new message reopens a closed thread) agree.
       */
      const threadIds = uuids(body.threadIds ?? []);
      if (!threadIds) return bad('Ongeldige gesprekken');
      if (!(await saveState({ done_at: now, snoozed_until: null, snoozed_at: null }))) return bad('Opslaan mislukt', 500);
      if (threadIds.length) {
        const { error } = await db.from('inbox_threads').update({ status: 'closed', unread: 0, updated_at: now }).in('id', threadIds);
        if (error) {
          console.error('[gesprekken] closing threads failed:', error.message);
          return bad('Opslaan mislukt', 500);
        }
      }
      break;
    }
    case 'reopen': {
      const threadIds = uuids(body.threadIds ?? []);
      if (!threadIds) return bad('Ongeldige gesprekken');
      if (!(await saveState({ done_at: null }))) return bad('Opslaan mislukt', 500);
      if (threadIds.length) {
        const { error } = await db.from('inbox_threads').update({ status: 'open', updated_at: now }).in('id', threadIds);
        if (error) {
          console.error('[gesprekken] reopening threads failed:', error.message);
          return bad('Opslaan mislukt', 500);
        }
      }
      break;
    }
    case 'note': {
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) return bad('Lege notitie');
      if (text.length > MAX_NOTE) return bad(`Notitie is te lang (max ${MAX_NOTE} tekens)`);
      /* With a lead the note belongs to the lead, where the leads screen shows it too. */
      if (body.leadId !== undefined && body.leadId !== null) {
        if (typeof body.leadId !== 'string' || !UUID.test(body.leadId)) return bad('Ongeldig lead-id');
        const { data, error } = await db
          .from('lead_notes')
          .insert({ lead_id: body.leadId, body: text, created_by: user.id, author_email: user.email })
          .select('id')
          .maybeSingle();
        if (error || !data) {
          if (error) console.error('[gesprekken] lead note failed:', error.message);
          return bad(error ? 'Opslaan mislukt' : 'Lead niet gevonden', error ? 500 : 404);
        }
      } else {
        const { error } = await db.from('inbox_notes').insert({ contact_key: key, body: text, created_by: user.id, author_email: user.email });
        if (error) {
          console.error('[gesprekken] note failed:', error.message);
          return bad('Opslaan mislukt', 500);
        }
      }
      break;
    }
    case 'task': {
      /* The next step on a lead: the one open follow-up the Opvolging screen already lists (0123). */
      if (typeof body.leadId !== 'string' || !UUID.test(body.leadId)) return bad('Ongeldig lead-id');
      const description = typeof body.description === 'string' ? body.description.trim() : '';
      if (!description) return bad('Beschrijf de volgende stap');
      if (description.length > MAX_TASK) return bad(`Volgende stap is te lang (max ${MAX_TASK} tekens)`);
      const due = typeof body.dueAt === 'string' ? Date.parse(body.dueAt) : Number.NaN;
      if (Number.isNaN(due)) return bad('Ongeldig moment');
      const dueAt = new Date(due).toISOString();
      const open = await db.from('crm_tasks').select('id').eq('lead_id', body.leadId).eq('task_type', 'lead_followup').is('completed_at', null).maybeSingle();
      if (open.error) {
        console.error('[gesprekken] task read failed:', open.error.message);
        return bad('Opslaan mislukt', 500);
      }
      const write = open.data
        ? await db.from('crm_tasks').update({ description, due_at: dueAt, assigned_to: user.id }).eq('id', open.data.id)
        : await db.from('crm_tasks').insert({ lead_id: body.leadId, task_type: 'lead_followup', description, due_at: dueAt, assigned_to: user.id });
      if (write.error) {
        console.error('[gesprekken] task write failed:', write.error.message);
        return bad('Opslaan mislukt', 500);
      }
      break;
    }
    case 'task_done': {
      if (typeof body.taskId !== 'string' || !UUID.test(body.taskId)) return bad('Ongeldige taak');
      const { error } = await db.from('crm_tasks').update({ completed_at: now }).eq('id', body.taskId).eq('task_type', 'lead_followup').is('completed_at', null);
      if (error) {
        console.error('[gesprekken] task done failed:', error.message);
        return bad('Opslaan mislukt', 500);
      }
      break;
    }
    default:
      return bad('Onbekende actie');
  }
  return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
}
