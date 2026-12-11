import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { amsterdamStart } from '@/lib/kfcStaffFilters';
import { costCents, type AssistantRole } from './types';

/*
 * One row per answered question (kfc_assistant_log, 0162), and the daily
 * budget that reads it back.
 *
 * What is NOT written here: the tool results and the model's answer. A question
 * is kept because a complaint about a wrong answer cannot be looked into
 * without it; an answer would copy customer names, addresses and amounts into
 * a second place that nobody prunes.
 *
 * A failed write never fails the answer: logging is bookkeeping, not the job.
 */

export const DEFAULT_DAILY_BUDGET_CENTS = 1500;

export interface AssistantUsage {
  input: number;
  output: number;
  cacheRead?: number;
}

export interface AssistantLogRow {
  userId: string;
  role: AssistantRole;
  language: 'nl' | 'en';
  question: string;
  toolsUsed: string[];
  usage: AssistantUsage;
  durationMs: number;
  error?: string | null;
}

export async function writeAssistantLog(row: AssistantLogRow): Promise<void> {
  const { error } = await createSupabaseAdminClient().from('kfc_assistant_log').insert({
    user_id: row.userId,
    role: row.role,
    language: row.language,
    question: row.question.slice(0, 600),
    tools_used: row.toolsUsed,
    input_tokens: row.usage.input,
    output_tokens: row.usage.output,
    cache_read_tokens: row.usage.cacheRead ?? 0,
    cost_cents: costCents(row.usage),
    duration_ms: Math.round(row.durationMs),
    error: row.error ?? null,
  });
  if (error) console.error('[staff-assistant] log write failed:', error.message);
}

export const dailyBudgetCents = (): number => {
  const configured = Number(process.env.KFC_ASSISTANT_DAILY_BUDGET_CENTS);
  return Number.isFinite(configured) && configured > 0 ? Math.round(configured) : DEFAULT_DAILY_BUDGET_CENTS;
};

/**
 * Is today's spend already over the budget? A read that fails answers `false`:
 * a database hiccup must not silently turn the assistant into the old parser
 * for the rest of the day.
 */
export async function overDailyBudget(): Promise<boolean> {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam' }).format(new Date());
  const { data, error } = await createSupabaseAdminClient().from('kfc_assistant_log')
    .select('cost_cents').gte('created_at', amsterdamStart(today).toISOString()).limit(5000);
  if (error || !data) return false;
  return data.reduce((sum, row) => sum + Number(row.cost_cents), 0) >= dailyBudgetCents();
}
