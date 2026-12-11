'use server';
import { notFound, redirect } from 'next/navigation';
import { IS_KEYFORCARS } from '@/config/install';
import { requireOfficeUser } from '@/lib/crmSession';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { processEvent } from '@/lib/kfcWooEvents';

/**
 * Try one stored webhook event again, now.
 *
 * Safe to press: handling one delivery is safe to repeat and safe out of order
 * (an order only overwrites an older copy, a customer only follows a newer
 * sighting — see src/lib/kfcWooEvents.ts), and processEvent writes the outcome
 * on the row itself. It is the only way to move an event that has used up its
 * eight automatic attempts, because kfc_woo_event_claim skips those.
 */
export async function retryWooEvent(fields: FormData) {
  if (!IS_KEYFORCARS) notFound();
  await requireOfficeUser('/admin/webshop-sync');
  const id = Number(fields.get('event'));
  if (!Number.isInteger(id) || id <= 0) redirect('/admin/webshop-sync?retry=unknown');
  const { data, error } = await createSupabaseAdminClient()
    .from('kfc_woo_events').select('id, shop, topic, payload').eq('id', id).maybeSingle();
  if (error || !data) redirect('/admin/webshop-sync?retry=unknown');
  const outcome = await processEvent({ id, shop: String(data.shop), topic: String(data.topic ?? ''), payload: data.payload });
  redirect(`/admin/webshop-sync?retry=${outcome.status}`);
}
