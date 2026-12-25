import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { installServes } from '@/config/install';
import { toE164NL } from '@/lib/phone';
import { conversationOf, isLiveJob, stageOf, type CardChannel, type Stage, type ThreadLite } from './leadPipeline';

/*
 * The pipeline board's reads, on the caller's session client (RLS: office).
 *
 * Open leads of the last OPEN_DAYS days, plus what was won or lost in the last
 * CLOSED_DAYS, so the board shows this month's work and not the whole history.
 */

export const OPEN_DAYS = 90;
export const CLOSED_DAYS = 30;
const DAY = 86_400_000;

export interface PipelineCard {
  id: string;
  name: string;
  phone: string | null;
  /** The make, for its logo. */
  brand: string | null;
  car: string | null;
  kenteken: string | null;
  service: string | null;
  stage: Stage;
  /** Sold: what was paid. Otherwise the quote, else the estimate. */
  value: number | null;
  ownerId: string | null;
  createdAt: string;
  hasJob: boolean;
  job: { id: string; date: string | null; slot: string | null } | null;
  task: { description: string; dueAt: string } | null;
  /** Where the lead came in: its conversation's channel, else what its source says. */
  channel: CardChannel | null;
  /** Since when this customer waits for an answer in Gesprekken, if they do. */
  waitingSince: string | null;
  /** There is a conversation with this customer to open. */
  hasConversation: boolean;
}

const COLS = 'id, name, phone_e164, email, brand, model, year, kenteken, service, status, source, sale_price, quoted_price, estimated_value, assigned_to, created_at, sold_at, updated_at';

interface Row {
  id: string;
  name: string | null;
  phone_e164: string | null;
  email: string | null;
  brand: string | null;
  model: string | null;
  year: string | number | null;
  kenteken: string | null;
  service: string | null;
  status: string | null;
  source: string | null;
  sale_price: number | null;
  quoted_price: number | null;
  estimated_value: number | null;
  assigned_to: string | null;
  created_at: string;
}

export async function loadPipeline(db: SupabaseClient): Promise<{ cards: PipelineCard[]; now: number }> {
  const now = Date.now();
  const openSince = new Date(now - OPEN_DAYS * DAY).toISOString();
  const closedSince = new Date(now - CLOSED_DAYS * DAY).toISOString();

  /*
   * Round one: everything that does not depend on which leads come back. The
   * conversation side is one call to inbox_queue() and the callers' numbers,
   * not the whole Gesprekken queue: that cost four more round trips.
   */
  const [open, sold, lost, threadResult, callResult] = await Promise.all([
    db.from('leads').select(COLS).in('status', ['new', 'qualified', 'contacted']).is('retracted_at', null).gte('created_at', openSince).order('created_at', { ascending: false }).limit(400),
    db.from('leads').select(COLS).eq('status', 'sold').is('retracted_at', null).gte('sold_at', closedSince).order('sold_at', { ascending: false }).limit(100),
    db.from('leads').select(COLS).eq('status', 'rejected').is('retracted_at', null).gte('updated_at', closedSince).order('updated_at', { ascending: false }).limit(100),
    /* Without migration 0160 this fails and the board simply shows no waits. */
    db.rpc('inbox_queue', { p_limit: 500 }),
    db.from('agent_conversations').select('phone').not('channel', 'in', '(extern,leeg)').order('created_at', { ascending: false }).limit(300),
  ]);
  const failed = open.error ?? sold.error ?? lost.error;
  if (failed) throw new Error(`pipeline leads: ${failed.message}`);
  const rows = [...(open.data ?? []), ...(sold.data ?? []), ...(lost.data ?? [])] as unknown as Row[];
  const ids = rows.map((r) => String(r.id));
  const threads = (threadResult.error ? [] : threadResult.data ?? []) as ThreadLite[];
  const callPhones = new Set((callResult.data ?? []).map((c) => toE164NL(c.phone)).filter((v): v is string => Boolean(v)));

  /* Round two: what hangs off those leads. */
  const plansJobs = installServes('/admin/jobs');
  const [jobs, tasks] = await Promise.all([
    plansJobs && ids.length ? db.from('jobs').select('id, lead_id, scheduled_date, slot_start, status').in('lead_id', ids).order('scheduled_date', { ascending: false }).limit(1000) : null,
    ids.length ? db.from('crm_tasks').select('lead_id, description, due_at').in('lead_id', ids).eq('task_type', 'lead_followup').is('completed_at', null).order('due_at', { ascending: true }) : null,
  ]);
  if (jobs?.error) console.error('[pipeline] jobs read failed:', jobs.error.message);
  if (tasks?.error) console.error('[pipeline] tasks read failed:', tasks.error.message);

  const jobByLead = new Map<string, { id: string; date: string | null; slot: string | null }>();
  for (const j of jobs?.data ?? []) {
    const leadId = String(j.lead_id);
    if (!isLiveJob(j.status) || jobByLead.has(leadId)) continue;
    jobByLead.set(leadId, { id: String(j.id), date: j.scheduled_date ?? null, slot: j.slot_start ? String(j.slot_start).slice(0, 5) : null });
  }
  const taskByLead = new Map<string, { description: string; dueAt: string }>();
  for (const task of tasks?.data ?? []) {
    const leadId = String(task.lead_id);
    if (!taskByLead.has(leadId)) taskByLead.set(leadId, { description: task.description, dueAt: task.due_at });
  }

  const cards: PipelineCard[] = [];
  for (const r of rows) {
    const id = String(r.id);
    const job = jobByLead.get(id) ?? null;
    const stage = stageOf(r.status, Boolean(job));
    if (!stage) continue;
    const talk = conversationOf({ id, phone_e164: r.phone_e164, email: r.email, source: r.source }, threads, callPhones, now);
    cards.push({
      id,
      name: r.name?.trim() || r.phone_e164 || 'Onbekend',
      phone: r.phone_e164,
      brand: r.brand,
      car: [r.brand, r.model, r.year].filter(Boolean).join(' ') || null,
      kenteken: r.kenteken,
      service: r.service,
      stage,
      value: (stage === 'verkocht' ? r.sale_price : null) ?? r.quoted_price ?? r.estimated_value ?? null,
      ownerId: r.assigned_to,
      createdAt: r.created_at,
      hasJob: Boolean(job),
      job,
      task: taskByLead.get(id) ?? null,
      channel: talk.channel,
      waitingSince: talk.waitingSince,
      hasConversation: talk.hasConversation,
    });
  }
  return { cards, now };
}
