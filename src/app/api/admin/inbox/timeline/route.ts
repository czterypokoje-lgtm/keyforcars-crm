import { NextResponse } from 'next/server';
import { INBOX_V2 } from '@/config/install';
import { requireOfficeUserApi } from '@/lib/crmSession';
import { loadTimeline } from '@/lib/inbox/queueData';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[pect]:.{1,318}$/;
const MAX_IDS = 40;

const list = (value: string | null) => (value ? value.split(',').filter(Boolean) : []);

/**
 * Gesprekken v2: everything said with one customer, all channels in one
 * timeline. The ids come from the queue the caller already holds; RLS on each
 * table is what stops anyone else from reading them.
 */
export async function GET(request: Request) {
  if (!INBOX_V2) return NextResponse.json({ error: 'Niet beschikbaar' }, { status: 404 });
  const { response } = await requireOfficeUserApi();
  if (response) return response;

  const params = new URL(request.url).searchParams;
  const threadIds = list(params.get('threads'));
  const callIds = list(params.get('calls'));
  const keys = params.getAll('key');
  const leadId = params.get('lead');
  if (
    threadIds.length > MAX_IDS || callIds.length > MAX_IDS || keys.length > MAX_IDS ||
    ![...threadIds, ...callIds].every((id) => UUID.test(id)) ||
    !keys.every((k) => KEY.test(k)) ||
    (leadId !== null && !UUID.test(leadId))
  ) {
    return NextResponse.json({ error: 'Ongeldige aanvraag' }, { status: 400 });
  }

  try {
    const items = await loadTimeline(await createSupabaseServerClient(), { threadIds, callIds, keys, leadId });
    return NextResponse.json({ items }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[gesprekken] timeline failed:', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Laden mislukt' }, { status: 500 });
  }
}
