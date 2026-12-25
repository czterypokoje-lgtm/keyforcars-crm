import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { installServes } from '@/config/install';
import { toE164NL } from '@/lib/phone';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { buildQueue, type CallRow, type Contact, type JobRow, type LeadRow, type StateRow, type TaskRow, type ThreadRow } from './queue';

/*
 * Gesprekken v2: the reads behind the screen.
 *
 * Every query here runs on the caller's own session client, so the RLS
 * policies (0105, 0180, 0003, 0047, 0049) decide what exists. The one
 * exception is the staff list, for the reason given at listOfficeStaff.
 */

const THREAD_LIMIT = 300;
const CALL_LIMIT = 300;

export interface QueuePayload {
  contacts: Contact[];
  /** The server's clock when the queue was built, in milliseconds. */
  now: number;
}

export interface Staff {
  id: string;
  email: string;
  name: string;
}

/** Thrown when the database has no inbox_queue(): the flag is on but migration 0180 is not applied. */
export class InboxMigrationMissing extends Error {
  constructor() {
    super('Migratie 0180_inbox_v2.sql is nog niet uitgevoerd op deze database.');
    this.name = 'InboxMigrationMissing';
  }
}

const LEAD_COLS = 'id, name, phone_e164, email, brand, model, year, kenteken, service, postcode, status, sale_price, quoted_price, created_at, source, gclid, wbraid, gbraid';
const JOB_COLS = 'id, lead_id, customer_phone, scheduled_date, slot_start, status, service_type, city';

type RawJob = Omit<JobRow, 'phone'> & { customer_phone: string | null };

export async function loadQueue(db: SupabaseClient): Promise<QueuePayload> {
  const [queue, conversations, stateResult] = await Promise.all([
    db.rpc('inbox_queue', { p_limit: THREAD_LIMIT }),
    db
      .from('agent_conversations')
      .select('id, channel, phone, outcome, duration_secs, summary, created_at')
      // Another brand's agent or a session nobody spoke in: not our inbox (0108).
      .not('channel', 'in', '(extern,leeg)')
      .order('created_at', { ascending: false })
      .limit(CALL_LIMIT),
    db.from('inbox_contact_state').select('contact_key, assigned_to, snoozed_until, snoozed_at, done_at, updated_at').order('updated_at', { ascending: false }).limit(2000),
  ]);

  if (queue.error) {
    /* PGRST202: PostgREST knows no such function. 42883: Postgres does not. 42P01: the state table is missing. */
    if (['PGRST202', '42883', '42P01'].includes(queue.error.code ?? '')) throw new InboxMigrationMissing();
    throw new Error(`inbox queue: ${queue.error.message}`);
  }
  if (stateResult.error) {
    if (['PGRST205', '42P01'].includes(stateResult.error.code ?? '')) throw new InboxMigrationMissing();
    throw new Error(`inbox state: ${stateResult.error.message}`);
  }
  /* agent_conversations failing is not fatal: the inbox still works without the call transcripts. */
  if (conversations.error) console.error('[gesprekken] calls read failed:', conversations.error.message);

  const threads = (queue.data ?? []) as ThreadRow[];
  const calls: CallRow[] = (conversations.data ?? []).map((row) => ({
    id: String(row.id),
    channel: String(row.channel ?? 'unknown'),
    phone: toE164NL(row.phone),
    outcome: row.outcome ?? null,
    summary: row.summary ?? null,
    first_user: null,
    duration_secs: row.duration_secs ?? null,
    created_at: row.created_at,
  }));

  const phones = [...new Set([...threads.map((t) => t.phone), ...calls.map((c) => c.phone)].filter((v): v is string => Boolean(v)))];
  const mails = [...new Set(threads.map((t) => t.email?.trim().toLowerCase()).filter((v): v is string => Boolean(v)))];
  const linkedIds = [...new Set(threads.map((t) => t.lead_id).filter((v): v is string => Boolean(v)))];

  const leadQueries = [
    phones.length ? db.from('leads').select(LEAD_COLS).in('phone_e164', phones).order('created_at', { ascending: false }).limit(1000) : null,
    mails.length ? db.from('leads').select(LEAD_COLS).in('email', mails).order('created_at', { ascending: false }).limit(1000) : null,
    linkedIds.length ? db.from('leads').select(LEAD_COLS).in('id', linkedIds) : null,
  ].filter((q): q is NonNullable<typeof q> => q !== null);
  const leadResults = await Promise.all(leadQueries);
  const leadMap = new Map<string, LeadRow>();
  for (const result of leadResults) {
    if (result.error) console.error('[gesprekken] leads read failed:', result.error.message);
    for (const row of (result.data ?? []) as unknown as LeadRow[]) leadMap.set(String(row.id), { ...row, id: String(row.id) });
  }
  const leads = [...leadMap.values()];
  const leadIds = leads.map((l) => l.id);

  /* KeyForCars has no jobs screen and no technicians: nothing to plan, nothing to read. */
  const plansJobs = installServes('/admin/jobs');
  const [byLead, recent, taskResult] = await Promise.all([
    plansJobs && leadIds.length ? db.from('jobs').select(JOB_COLS).in('lead_id', leadIds).order('scheduled_date', { ascending: false }).limit(1000) : null,
    /*
     * jobs stores the number as it was typed and has no index on it, so the
     * match on phone happens here after normalising: the latest 300, like the
     * old screen.
     */
    plansJobs && phones.length ? db.from('jobs').select(JOB_COLS).order('scheduled_date', { ascending: false }).limit(300) : null,
    leadIds.length
      ? db.from('crm_tasks').select('id, lead_id, description, due_at').in('lead_id', leadIds).eq('task_type', 'lead_followup').is('completed_at', null)
      : null,
  ]);
  const jobMap = new Map<string, JobRow>();
  for (const result of [byLead, recent]) {
    if (result?.error) console.error('[gesprekken] jobs read failed:', result.error.message);
    for (const raw of (result?.data ?? []) as unknown as RawJob[]) {
      const { customer_phone, ...job } = raw;
      jobMap.set(String(job.id), { ...job, id: String(job.id), lead_id: job.lead_id ? String(job.lead_id) : null, phone: toE164NL(customer_phone) });
    }
  }
  if (taskResult?.error) console.error('[gesprekken] tasks read failed:', taskResult.error.message);

  const now = Date.now();
  const contacts = buildQueue({
    threads,
    calls,
    states: (stateResult.data ?? []) as StateRow[],
    leads,
    jobs: [...jobMap.values()],
    tasks: ((taskResult?.data ?? []) as TaskRow[]).map((t) => ({ ...t, id: String(t.id), lead_id: String(t.lead_id) })),
    now,
  });
  return { contacts, now };
}

export type TimelineItem =
  | {
      type: 'message';
      id: string;
      at: string;
      threadId: string;
      channel: 'whatsapp' | 'email' | 'form';
      direction: 'in' | 'out';
      author: string;
      body: string;
      status: string;
      error: string | null;
      /** Why the assistant wants a person to look, on its drafts. */
      reason: string | null;
    }
  | {
      type: 'call';
      id: string;
      at: string;
      channel: string;
      outcome: string | null;
      durationSecs: number | null;
      summary: string | null;
      turns: { role: 'agent' | 'user'; message: string }[];
    }
  | { type: 'note'; id: string; at: string; author: string | null; body: string };

export interface TimelineRequest {
  threadIds: string[];
  callIds: string[];
  keys: string[];
  leadId: string | null;
}

/** Everything said with one customer, every channel, oldest first. */
export async function loadTimeline(db: SupabaseClient, req: TimelineRequest): Promise<TimelineItem[]> {
  const [messages, threads, calls, notes, leadNotes] = await Promise.all([
    req.threadIds.length
      ? db.from('inbox_messages').select('id, thread_id, direction, author, body, status, error, meta, created_at').in('thread_id', req.threadIds).order('created_at', { ascending: true }).limit(1000)
      : null,
    req.threadIds.length ? db.from('inbox_threads').select('id, channel').in('id', req.threadIds) : null,
    req.callIds.length
      ? db.from('agent_conversations').select('id, channel, outcome, duration_secs, summary, transcript, created_at').in('id', req.callIds).limit(100)
      : null,
    req.keys.length ? db.from('inbox_notes').select('id, body, author_email, created_at').in('contact_key', req.keys).limit(300) : null,
    req.leadId ? db.from('lead_notes').select('id, body, author_email, created_at').eq('lead_id', req.leadId).limit(300) : null,
  ]);
  if (messages?.error) throw new Error(`inbox messages: ${messages.error.message}`);

  const channelOf = new Map((threads?.data ?? []).map((t) => [String(t.id), t.channel as 'whatsapp' | 'email' | 'form'] as const));
  const items: TimelineItem[] = [];
  for (const m of messages?.data ?? []) {
    const meta = (m.meta ?? null) as { reason?: unknown } | null;
    items.push({
      type: 'message',
      id: String(m.id),
      at: m.created_at,
      threadId: String(m.thread_id),
      channel: channelOf.get(String(m.thread_id)) ?? 'email',
      direction: m.direction,
      author: m.author,
      body: m.body,
      status: m.status,
      error: m.error ?? null,
      reason: typeof meta?.reason === 'string' ? meta.reason : null,
    });
  }
  for (const c of calls?.data ?? []) {
    items.push({
      type: 'call',
      id: String(c.id),
      at: c.created_at,
      channel: String(c.channel ?? 'unknown'),
      outcome: c.outcome ?? null,
      durationSecs: c.duration_secs ?? null,
      summary: c.summary ?? null,
      turns: (Array.isArray(c.transcript) ? c.transcript : [])
        .map((t: { role?: string; message?: string | null }) => ({ role: t.role === 'agent' ? ('agent' as const) : ('user' as const), message: t.message ?? '' }))
        .filter((t: { message: string }) => t.message),
    });
  }
  for (const n of [...(notes?.data ?? []), ...(leadNotes?.data ?? [])]) {
    items.push({ type: 'note', id: String(n.id), at: n.created_at, author: n.author_email ?? null, body: n.body });
  }
  return items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const nameFromEmail = (email: string) => {
  const local = email.split('@')[0] ?? email;
  const first = local.split(/[._-]/)[0] || local;
  return first.charAt(0).toUpperCase() + first.slice(1);
};

/**
 * The people a conversation can be given to: owner and kantoor accounts.
 *
 * Listing auth users needs the service-role key; there is no session-scoped
 * way to read auth.users. Call it only after the office check, and return
 * nothing but id, e-mail and a display name (the same rule as
 * /api/admin/crm-users).
 */
export async function listOfficeStaff(): Promise<Staff[]> {
  try {
    const { data, error } = await createSupabaseAdminClient().auth.admin.listUsers({ perPage: 200 });
    if (error) throw error;
    return data.users
      .filter((u) => u.email && ['owner', 'kantoor'].includes(String(u.app_metadata?.role ?? '')))
      .map((u) => {
        const meta = (u.user_metadata ?? {}) as { full_name?: unknown; name?: unknown };
        const given = typeof meta.full_name === 'string' ? meta.full_name : typeof meta.name === 'string' ? meta.name : '';
        return { id: u.id, email: u.email!, name: given.trim() || nameFromEmail(u.email!) };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch (e) {
    console.error('[gesprekken] staff list failed:', e instanceof Error ? e.message : e);
    return [];
  }
}
