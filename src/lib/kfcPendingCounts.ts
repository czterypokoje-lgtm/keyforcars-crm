import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

/*
 * "Te tellen na ontvangst": the drawers that received goods today and still
 * have to be counted once (migration 0159).
 *
 * The list is written by triggers, never from here: a receipt opens the row, a
 * count closes it. This module only reads it and -- for the office -- takes a
 * row off the list without a count, with a reason.
 */

export interface PendingCount {
  id: string;
  shelf: string;
  box: string;
  article_code: string | null;
  article_name: string | null;
  /** Receipts into this drawer since the row opened. */
  receipts: number;
  last_receipt_at: string;
  age_hours: number;
  due_on: string;
}

/** Open rows, oldest first: that is the order the warehouse walks them in. */
export async function openPendingCounts(limit = 50): Promise<PendingCount[]> {
  const { data, error } = await createSupabaseAdminClient()
    .from('kfc_pending_counts_open')
    .select('id, shelf, box, article_code, article_name, receipts, last_receipt_at, age_hours, due_on')
    .order('created_at')
    .limit(limit);
  if (error) throw new Error(error.message);
  return (data ?? []) as PendingCount[];
}

/**
 * Off the list without counting (office only). Returns false when the row is
 * already gone -- counted by someone else in the meantime, or skipped twice.
 */
export async function skipPendingCount(id: string, note: string, userId: string): Promise<boolean> {
  const { data, error } = await createSupabaseAdminClient()
    .from('kfc_pending_counts')
    .update({ done_at: new Date().toISOString(), done_by: userId, note })
    .eq('id', id)
    .is('done_at', null)
    .select('id');
  if (error) throw new Error(error.message);
  return (data ?? []).length > 0;
}
