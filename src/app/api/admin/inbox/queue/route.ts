import { NextResponse } from 'next/server';
import { INBOX_V2 } from '@/config/install';
import { requireOfficeUserApi } from '@/lib/crmSession';
import { InboxMigrationMissing, loadQueue } from '@/lib/inbox/queueData';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * Gesprekken v2: the queue, re-read by the open screen every few seconds.
 * Session client, so RLS decides what the caller sees.
 */
export async function GET() {
  if (!INBOX_V2) return NextResponse.json({ error: 'Niet beschikbaar' }, { status: 404 });
  const { response } = await requireOfficeUserApi();
  if (response) return response;
  try {
    const payload = await loadQueue(await createSupabaseServerClient());
    return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (e instanceof InboxMigrationMissing) return NextResponse.json({ error: e.message }, { status: 503 });
    console.error('[gesprekken] queue failed:', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Laden mislukt' }, { status: 500 });
  }
}
