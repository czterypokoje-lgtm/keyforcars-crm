import 'server-only';
import { cache } from 'react';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { OFFICE_ROLES, WAREHOUSE_ROLES, type CrmUser } from '@/lib/crmSession';

/*
 * "Vandaag te doen": the role-aware task box on the KFC landing dashboard
 * (overzicht/KfcDashboard.tsx) and the count badges on Inkoop and Voorraad
 * in the nav (KfcShell.tsx / AdminNav.tsx). Warehouse roles (magazijn, inpak)
 * see receiving and counting work; office (owner, kantoor) sees what needs a
 * decision or a booking. Hiding a zero row, and the whole box when there is
 * nothing to do, is the caller's job.
 *
 * One loader, wrapped in React's cache(): the dashboard box and the nav
 * badges read it in the same request, so this runs its queries once, not
 * twice. Every count is defensive -- a table not migrated yet on this
 * database reads as zero, the same rule kfcPendingCounts.ts and
 * PendingCounts.tsx use, so a missing migration never breaks the homepage.
 */

export interface TodoItem { label: string; count: number; href: string }

const db = () => createSupabaseAdminClient();

/** A head-only count query; any failure (table missing, RLS, ...) reads as zero. */
async function countRows(query: PromiseLike<{ count: number | null; error: unknown }>): Promise<number> {
  try {
    const { count, error } = await query;
    return error ? 0 : count ?? 0;
  } catch {
    return 0;
  }
}

/** Ordered purchase order lines still short of what was ordered -- the warehouse's open receipts. */
async function openReceiptLines(): Promise<number> {
  try {
    const { data, error } = await db().from('kfc_purchase_order_lines')
      .select('quantity, received, kfc_purchase_orders!inner(status)').eq('kfc_purchase_orders.status', 'ordered').limit(2000);
    if (error) return 0;
    return (data ?? []).filter((line) => (line.received ?? 0) < line.quantity).length;
  } catch {
    return 0;
  }
}

/** The role-aware "Vandaag te doen" rows (no zero rows removed here -- see each caller). */
export const kfcTodo = cache(async (user: CrmUser): Promise<TodoItem[]> => {
  const office = !!user.role && OFFICE_ROLES.includes(user.role);
  const warehouse = !office && !!user.role && WAREHOUSE_ROLES.includes(user.role);
  if (!office && !warehouse) return [];

  // Defensive as a whole, not just per query: a preview deployment with no Supabase
  // credentials at all throws building the client itself, before any query runs.
  try {
    if (warehouse) {
      const [receive, counts] = await Promise.all([
        openReceiptLines(),
        countRows(db().from('kfc_pending_counts').select('id', { count: 'exact', head: true }).is('done_at', null)),
      ]);
      return [
        { label: 'Te ontvangen', count: receive, href: '/admin/inkoop' },
        { label: 'Te tellen na ontvangst', count: counts, href: '/admin/voorraad#te-tellen-na-ontvangst' },
      ];
    }

    const [deviations, drafts, open] = await Promise.all([
      countRows(db().from('kfc_receipt_deviations').select('id', { count: 'exact', head: true }).eq('status', 'open')),
      countRows(db().from('kfc_purchase_invoices').select('id', { count: 'exact', head: true }).eq('status', 'draft')),
      countRows(db().from('kfc_received_not_invoiced').select('po_line_id', { count: 'exact', head: true })),
    ]);
    return [
      { label: 'Afwijkingen bij ontvangst', count: deviations, href: '/admin/inkoop#afwijkingen' },
      { label: 'Concept-inkoopfacturen', count: drafts, href: '/admin/inkoop/facturen' },
      { label: 'Ontvangen, nog niet gefactureerd', count: open, href: '/admin/inkoop/facturen' },
    ];
  } catch {
    return [];
  }
});

/** Nav badge counts for Inkoop and Voorraad (KfcShell.tsx), from the same cached rows as the todo box above. */
export async function kfcNavBadges(user: CrmUser): Promise<{ inkoop: number; voorraad: number }> {
  const items = await kfcTodo(user);
  const sum = (prefix: string) => items.filter((item) => item.href.startsWith(prefix)).reduce((total, item) => total + item.count, 0);
  return { inkoop: sum('/admin/inkoop'), voorraad: sum('/admin/voorraad') };
}
