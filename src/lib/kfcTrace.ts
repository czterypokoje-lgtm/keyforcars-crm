import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

/*
 * Server loader for kfc_trace_article (migration 0167): the owner's question
 * "who did we buy this from, when, at what price, and who did we sell it to,
 * from which bin, when" in one call. Used by the article 360° page's
 * "Herkomst" tab and, later, a chatbot tool — both office-only, like every
 * other cost/price data on that page (seesPrices in src/lib/crmSession.ts).
 * This function itself does not check the role: callers must gate the call,
 * not just the display, so the numbers never reach a warehouse session.
 */

const db = () => createSupabaseAdminClient();

export interface TraceRow {
  out_move_id: number | null;
  out_date: string | null;
  /** 'webshop' | 'kassa' | 'factuur' | 'overig' | 'werkplaats' */
  out_type: string | null;
  out_customer: string | null;
  out_document: string | null;
  out_bin: string | null;
  out_revenue_cents: number | null;
  in_move_id: number | null;
  in_date: string | null;
  /** 'inkoop' | 'telling' | 'retour' | 'assemblage' */
  in_type: string | null;
  in_supplier: string | null;
  in_po_id: string | null;
  in_purchase_invoice: string | null;
  in_unit_cost_cents: number | null;
  quantity: number;
  /** 'herkomst onbekend' when no inbound lot covers this quantity. */
  note: string | null;
}

/** FIFO trace of one article's receipts against its sales/issues. p_from/p_to (ISO dates) window the output by the outbound event's date. */
export async function traceArticle(code: string, from?: string | null, to?: string | null): Promise<TraceRow[]> {
  const { data, error } = await db()
    .rpc('kfc_trace_article', { p_article: code, p_from: from ?? null, p_to: to ?? null }, { get: true });
  if (error) throw new Error(`Herkomst laden mislukt: ${error.message}`);
  return (data ?? []) as TraceRow[];
}
