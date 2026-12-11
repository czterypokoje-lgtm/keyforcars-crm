import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { formatCell, type Cell, type ColumnType } from '@/lib/kfcReportColumns';
import { AGGS, DATASETS, FILTER_OPS, GRAINS, channelLabel, datasetMeta, fieldMeta } from '@/lib/reportBuilder/catalog';
import { encodeSpec, validateSpec } from '@/lib/reportBuilder/spec';
import { runReportQuery } from '@/lib/reportBuilder/query';
import type { AssistantTool, ToolOutcome } from './types';

/*
 * report_query: the Teamassistent's window onto every number the office
 * report builder (/admin/rapporten/bouwer) can show — sales, purchases,
 * stock movements and value, costs and open items, by any dimension. It
 * runs the exact same spec through the exact same kfc_report_query (0166)
 * the builder uses, via src/lib/reportBuilder/{spec,query}.ts, so a figure
 * the model quotes and a figure the builder shows can never quietly differ.
 *
 * Office only (roles below): the fact views carry cost, margin and open
 * balances, so this is never sent to a warehouse user — the second lock
 * (stripMoney in agent.ts) would hide the numbers anyway, but there is no
 * reason to let a warehouse question reach this tool at all.
 *
 * "optional saved (name)": when the model (really: the person asking) wants
 * this exact report kept, pass `saved`; it is stored in kfc_saved_reports
 * (0166) under this user, so it shows up in the builder's own list next time.
 *
 * Not implemented: a `sort` input. kfc_report_query's own default order
 * (biggest measure first, or newest first for a detail pull) already
 * answers "top N" and "most recent" the way every chat question actually
 * asks it; a second explicit sort parameter would need its own RPC change
 * for a case that has not come up. Add it if a real question needs it.
 */

const db = () => createSupabaseAdminClient();
const field = (input: unknown, key: string) => (input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined);
const str = (value: unknown, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

const allDimKeys = [...new Set(DATASETS.flatMap((d) => d.fields.filter((f) => f.kind === 'dim').map((f) => f.key)))];
const allMeasureKeys = [...new Set(DATASETS.flatMap((d) => d.fields.filter((f) => f.kind === 'measure').map((f) => f.key)))];
const allFieldKeys = [...new Set([...allDimKeys, ...allMeasureKeys])];

/** formatCell already knows money/int/pct/date from the column's own type; 'channel' is the one raw code worth translating. */
function cellText(key: string, type: ColumnType, value: Cell | undefined): string {
  if (key === 'channel' && typeof value === 'string') return channelLabel(value);
  return formatCell(value, type, false);
}

const report_query: AssistantTool = {
  name: 'report_query',
  description: 'Beantwoord een analysevraag met echte cijfers: verkoop, inkoop, voorraadmutaties, voorraadwaarde, kosten of openstaande posten, gegroepeerd of per regel. Gebruik dit voor "hoeveel", "welke", "per klant/maand/categorie" en vergelijkingen over geld of aantallen; gebruik staff_report voor de vaste overzichten en workshop_calendar voor de werkplaatsagenda.',
  roles: ['office'],
  input_schema: {
    type: 'object',
    properties: {
      dataset: { type: 'string', enum: DATASETS.map((d) => d.id), description: 'sales = verkoop, purchases = inkoop, moves = voorraadmutaties, stock = huidige voorraad, costs = kosten, open_items = openstaande debiteuren/crediteuren' },
      group_by: { type: 'array', items: { type: 'string', enum: allDimKeys }, description: 'Waarop groeperen; leeg = losse regels (bijv. om facturen/documenten op te zoeken)' },
      grain: { type: 'string', enum: GRAINS.map((g) => g.id), description: 'Alleen als "day" (de datumkolom) in group_by staat' },
      measures: {
        type: 'array',
        items: { type: 'object', properties: {
          field: { type: 'string', enum: allMeasureKeys },
          agg: { type: 'string', enum: AGGS.map((a) => a.id) },
          label: { type: 'string' },
        }, required: ['agg'] },
      },
      filters: {
        type: 'array',
        items: { type: 'object', properties: {
          field: { type: 'string', enum: allFieldKeys },
          op: { type: 'string', enum: FILTER_OPS.map((o) => o.id) },
          value: { description: 'Tekst, getal of (bij "in"/"between") een lijst' },
        }, required: ['field', 'op'] },
      },
      fields: { type: 'array', items: { type: 'string', enum: allFieldKeys }, description: 'Alleen bij lege group_by: welke kolommen voor de losse regels (bijv. ["day","article","document"] om facturen te vinden)' },
      from: { type: 'string', description: 'Eerste dag, YYYY-MM-DD' },
      to: { type: 'string', description: 'Laatste dag, YYYY-MM-DD, meegerekend' },
      limit: { type: 'number', description: 'Hoogstens 50' },
      saved: { type: 'string', description: 'Alleen invullen als de gebruiker dit rapport wil bewaren: de naam ervoor' },
    },
    required: ['dataset'],
  },
  async run(input, ctx): Promise<ToolOutcome> {
    const dataset = datasetMeta(str(field(input, 'dataset')));
    if (!dataset) return { text: `Onbekende dataset. Kies uit: ${DATASETS.map((d) => d.id).join(', ')}.` };

    const rawLimit = Number(field(input, 'limit'));
    const validated = validateSpec({
      dataset: dataset.id,
      group_by: field(input, 'group_by'),
      grain: field(input, 'grain'),
      measures: field(input, 'measures'),
      filters: field(input, 'filters'),
      fields: field(input, 'fields'),
      from: str(field(input, 'from'), 10) || undefined,
      to: str(field(input, 'to'), 10) || undefined,
      limit: Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 50) : 20,
    });
    if ('errors' in validated) return { text: `Dit rapport kan niet: ${validated.errors.join(' ')}` };
    const spec = validated.spec;

    let result;
    try {
      result = await runReportQuery(spec);
    } catch (error) {
      console.error('[staff-assistant] report_query failed:', error instanceof Error ? error.message : error);
      return { text: 'Dit rapport is nu niet te laden.' };
    }

    const { data } = result;
    if (data.rows.length === 0) return { text: 'Geen regels voor deze selectie.', href: `/admin/rapporten/bouwer?s=${encodeSpec(spec)}` };

    const lines = data.rows.slice(0, 20).map((row) => {
      const parts = data.columns.map((c) => `${fieldLabel(c.key, dataset.id)}: ${cellText(c.key, c.type, row[c.key])}`);
      return `- ${parts.join(' · ')}`;
    });

    const savedName = str(field(input, 'saved'), 160);
    let savedNote: string | false = false;
    if (savedName) {
      const { error } = await db().from('kfc_saved_reports').insert({ name: savedName, spec, owner: ctx.user.id, shared: false, pinned: false });
      savedNote = error ? false : `Opgeslagen als “${savedName}” in de rapportbouwer.`;
    }

    return {
      text: [
        `${data.rows.length}${result.truncated ? '+' : ''} regel(s) uit ${dataset.nl}:`,
        ...lines,
        result.truncated && 'Er zijn meer regels dan hierboven staan; verfijn de filters voor het volledige beeld.',
        savedNote,
      ].filter(Boolean).join('\n'),
      href: `/admin/rapporten/bouwer?s=${encodeSpec(spec)}`,
    };
  },
};

/** The Dutch label a field has in its dataset (same label the builder shows), so a chat line reads like the screen. */
function fieldLabel(key: string, datasetId: string): string {
  const f = fieldMeta(datasetId, key);
  return f ? f.nl : key;
}

export const reportTools: AssistantTool[] = [report_query];
