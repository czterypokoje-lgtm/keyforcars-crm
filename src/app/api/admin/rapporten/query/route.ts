import { requireOfficeUserApi } from '@/lib/crmSession';
import { file } from '@/lib/kfcReportFile';
import { datasetMeta } from '@/lib/reportBuilder/catalog';
import { runReportQuery } from '@/lib/reportBuilder/query';
import { decodeSpec, validateSpec } from '@/lib/reportBuilder/spec';

export const dynamic = 'force-dynamic';
/** xlsx (via kfcReportFile's file()) is a Node library; it cannot run on the edge runtime. */
export const runtime = 'nodejs';

/*
 * The report builder's own query route (/admin/rapporten/bouwer). Office
 * only — a report built here can reach every number on the business, so
 * there is no warehouse-stripped variant as the inventory reports have.
 *
 * GET ?s=<base64url spec>&format=json|csv|xlsx&lang=en
 *   s is exactly what src/lib/reportBuilder/spec.ts's encodeSpec produced
 *   (and what the builder page keeps in its own URL), re-validated here
 *   against the catalogue before it ever reaches kfc_report_query (0166).
 */

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request: Request) {
  const { response } = await requireOfficeUserApi();
  if (response) return response;
  const url = new URL(request.url);
  const search = url.searchParams;
  const s = search.get('s') ?? '';
  if (!s) return reply({ error: 'Geen rapportdefinitie opgegeven.' }, 400);
  const decoded = decodeSpec(s);
  if ('errors' in decoded) return reply({ error: decoded.errors.join(' ') }, 400);
  // decodeSpec already ran validateSpec; this second call is a no-op here, kept so a future
  // caller that posts a raw (non-encoded) spec on this same route cannot skip validation.
  const validated = validateSpec(decoded.spec);
  if ('errors' in validated) return reply({ error: validated.errors.join(' ') }, 400);

  const format = search.get('format') === 'xlsx' ? 'xlsx' : search.get('format') === 'csv' ? 'csv' : 'json';
  const english = search.get('lang') === 'en';
  try {
    const { data, truncated } = await runReportQuery(validated.spec);
    if (format === 'json') return reply({ ...data, truncated });
    const dataset = datasetMeta(validated.spec.dataset);
    return file(dataset?.id ?? 'rapport', data.columns, data.rows, format, english);
  } catch (error) {
    return reply({ error: error instanceof Error ? error.message : 'Rapport laden mislukt' }, 500);
  }
}
