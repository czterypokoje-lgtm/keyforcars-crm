import { requireOfficeUserApi } from '@/lib/crmSession';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { validateSpec } from '@/lib/reportBuilder/spec';

export const dynamic = 'force-dynamic';

/*
 * Saved report specs (kfc_saved_reports, 0166) for the report builder
 * (/admin/rapporten/bouwer). Office only. kfc_saved_reports itself is
 * service_role-only like every table in this codebase — the ownership rule
 * (yours, or shared) lives here, as kfc_assistant_proposals (0162) already
 * does for the Teamassistent's proposals.
 *
 * GET            every report this user owns, plus every shared one.
 * POST           create (no id) or rename/replace (id, owned by this user).
 * DELETE ?id=…   owned by this user only.
 */

const db = () => createSupabaseAdminClient();
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET() {
  const { user, response } = await requireOfficeUserApi();
  if (response) return response;
  const { data, error } = await db().from('kfc_saved_reports')
    .select('id, name, spec, owner, shared, pinned, created_at, updated_at')
    .or(`owner.eq.${user.id},shared.eq.true`)
    .order('pinned', { ascending: false }).order('created_at', { ascending: false });
  if (error) return reply({ error: `Opgeslagen rapporten laden mislukt: ${error.message}` }, 500);
  return reply({ reports: (data ?? []).map((row) => ({ ...row, mine: row.owner === user.id })) });
}

export async function POST(request: Request) {
  const { user, response } = await requireOfficeUserApi();
  if (response) return response;
  let body: { id?: unknown; name?: unknown; spec?: unknown; shared?: unknown; pinned?: unknown };
  try { body = await request.json(); } catch { return reply({ error: 'Ongeldig verzoek' }, 400); }

  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 160) : '';
  if (!name) return reply({ error: 'Geef het rapport een naam.' }, 400);
  const validated = validateSpec(body.spec);
  if ('errors' in validated) return reply({ error: validated.errors.join(' ') }, 400);
  const shared = body.shared === true;
  const pinned = body.pinned === true;

  if (typeof body.id === 'string') {
    const { data: existing } = await db().from('kfc_saved_reports').select('owner').eq('id', body.id).maybeSingle();
    if (!existing) return reply({ error: 'Dit rapport bestaat niet (meer).' }, 404);
    if (existing.owner !== user.id) return reply({ error: 'Alleen de maker kan dit rapport wijzigen.' }, 403);
    const { data, error } = await db().from('kfc_saved_reports')
      .update({ name, spec: validated.spec, shared, pinned }).eq('id', body.id).select('id').single();
    if (error) return reply({ error: `Opslaan mislukt: ${error.message}` }, 500);
    return reply({ id: data.id });
  }

  const { data, error } = await db().from('kfc_saved_reports')
    .insert({ name, spec: validated.spec, owner: user.id, shared, pinned }).select('id').single();
  if (error) return reply({ error: `Opslaan mislukt: ${error.message}` }, 500);
  return reply({ id: data.id });
}

export async function DELETE(request: Request) {
  const { user, response } = await requireOfficeUserApi();
  if (response) return response;
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!id) return reply({ error: 'Geen rapport opgegeven.' }, 400);
  const { data: existing } = await db().from('kfc_saved_reports').select('owner').eq('id', id).maybeSingle();
  if (!existing) return reply({ ok: true }); // already gone
  if (existing.owner !== user.id) return reply({ error: 'Alleen de maker kan dit rapport verwijderen.' }, 403);
  const { error } = await db().from('kfc_saved_reports').delete().eq('id', id);
  if (error) return reply({ error: `Verwijderen mislukt: ${error.message}` }, 500);
  return reply({ ok: true });
}
