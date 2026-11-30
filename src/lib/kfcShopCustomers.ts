import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

/*
 * Webshop customers (migration 0149): the buyers of the WooCommerce shops, one
 * row per e-mail address, built from the orders (kfc_link_order_customer).
 * Read-only here. These are not the ledger accounts of kfcReceivables.ts
 * (kfc_customers, B2B): a webshop buyer has no balance and no credit terms.
 */

export interface ShopCustomer {
  id: string;
  email: string | null; phone: string | null; name: string | null; company: string | null;
  street: string | null; postcode: string | null; city: string | null; country: string | null;
  first_seen_at: string; last_seen_at: string;
  /** Paid orders (not pending, on hold, failed, cancelled or binned). */
  orders: number;
  /** Paid orders minus refunds, VAT included. */
  spent_incl_cents: number;
  first_order_at: string | null; last_order_at: string | null;
  shops: string[];
}

export interface ShopCustomerOrder {
  id: string; shop: string; number: string; status: string; fulfilment: string; created_at: string; total_incl_cents: number;
}

const COLUMNS = 'id, email, phone, name, company, street, postcode, city, country, first_seen_at, last_seen_at, orders, spent_incl_cents, first_order_at, last_order_at, shops';
const SEARCHED = ['name', 'email', 'phone', 'company', 'city', 'postcode'] as const;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

/** What the search box may contain: PostgREST filter syntax is taken out. */
export const cleanSearch = (value: string | null | undefined) => (value ?? '').replace(/[,()%*\\"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

/**
 * Most recently seen first. `available` is false when the view cannot be read
 * (migration 0149 not applied), so the screen can say so instead of failing.
 */
export async function listShopCustomers(query?: string, limit = 200): Promise<{ rows: ShopCustomer[]; total: number; available: boolean }> {
  const search = cleanSearch(query);
  let request = createSupabaseAdminClient().from('kfc_shop_customer_overview')
    .select(COLUMNS, { count: 'exact' }).order('last_seen_at', { ascending: false }).limit(limit);
  // Quoted, so a dot or colon in the search text (an e-mail address) is not read as filter syntax.
  if (search) request = request.or(SEARCHED.map((column) => `${column}.ilike."%${search}%"`).join(','));
  const { data, error, count } = await request;
  if (error) return { rows: [], total: 0, available: false };
  return { rows: (data ?? []) as unknown as ShopCustomer[], total: count ?? data?.length ?? 0, available: true };
}

export async function getShopCustomer(id: string): Promise<{ customer: ShopCustomer; orders: ShopCustomerOrder[]; accounts: string[] } | null> {
  if (!UUID.test(id)) return null;
  const db = createSupabaseAdminClient();
  const [customer, orders, accounts] = await Promise.all([
    db.from('kfc_shop_customer_overview').select(COLUMNS).eq('id', id).maybeSingle(),
    db.from('kfc_shop_orders').select('id, shop, number, status, fulfilment, created_at, total_incl_cents')
      .eq('shop_customer_id', id).order('created_at', { ascending: false }).limit(200),
    db.from('kfc_shop_customer_accounts').select('shop').eq('customer_id', id).order('shop'),
  ]);
  if (customer.error || !customer.data) return null;
  return {
    customer: customer.data as unknown as ShopCustomer,
    orders: (orders.data ?? []) as ShopCustomerOrder[],
    accounts: [...new Set((accounts.data ?? []).map((row) => row.shop as string))],
  };
}

/** The buyer of one order, for the link on the order screen. Null when unknown or before 0149. */
export async function shopCustomerOfOrder(orderId: string): Promise<{ id: string; name: string | null; email: string | null; orders: number } | null> {
  if (!UUID.test(orderId)) return null;
  const db = createSupabaseAdminClient();
  const order = await db.from('kfc_shop_orders').select('shop_customer_id').eq('id', orderId).maybeSingle();
  const id = order.error ? null : (order.data?.shop_customer_id as string | null | undefined);
  if (!id) return null;
  const customer = await db.from('kfc_shop_customer_overview').select('id, name, email, orders').eq('id', id).maybeSingle();
  return customer.error || !customer.data ? null : (customer.data as { id: string; name: string | null; email: string | null; orders: number });
}
