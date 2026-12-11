'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { BarChart } from '@/app/admin/_ui/charts';
import { usePreviewLanguage } from '@/app/admin/PreviewLanguage';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  AGGS, DATASETS, FILTER_OPS, GRAINS, TEMPLATES, channelLabel, datasetMeta, fieldMeta,
  type Agg, type DatasetId, type FilterOp, type ReportField,
} from '@/lib/reportBuilder/catalog';
import { encodeSpec, pivot, validateSpec, type FilterSpec, type MeasureSpec, type ReportSpec } from '@/lib/reportBuilder/spec';
import { formatCell, type ReportColumn, type ReportData, type ReportRow } from '@/lib/kfcReportColumns';

/*
 * The report builder: pick a dataset, the rows and columns to group by, the
 * measures to total, filters and a date range — or start from one of the
 * ten built-in templates. The spec lives in the URL (?s=) so a link is a
 * saved view even before it is explicitly saved; kfc_saved_reports (0166) is
 * for the views worth naming and sharing with the rest of the office.
 *
 * Every number comes from one place: api/admin/rapporten/query, which runs
 * the same spec through kfc_report_query (0166) that the chatbot's
 * report_query tool uses — a figure here and a figure the Teamassistent
 * quotes can never quietly disagree.
 */

type View = 'table' | 'pivot' | 'chart';
interface SavedReport { id: string; name: string; spec: ReportSpec; shared: boolean; pinned: boolean; mine: boolean }

const fieldClass = 'border-input bg-background h-9 rounded-md border px-2 text-sm';
const emptyMeasure = (): MeasureSpec => ({ field: null, agg: 'count' });
const emptyFilter = (field: string): FilterSpec => ({ field, op: 'eq', value: '' });

function Picker({ label, value, onChange, options }: {
  label: string; value: string; onChange: (value: string) => void; options: { id: string; label: string }[];
}) {
  return (
    <label className="grid gap-1 text-xs font-medium">
      {label}
      <select className={fieldClass} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
    </label>
  );
}

export default function ReportBuilder({ initialSpec }: { initialSpec: ReportSpec }) {
  const { english } = usePreviewLanguage();
  const router = useRouter();
  const pathname = usePathname();
  const L = (nl: string, en: string) => (english ? en : nl);

  const [spec, setSpec] = useState<ReportSpec>(initialSpec);
  const [result, setResult] = useState<{ data: ReportData; truncated: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>('table');
  const [pivotCol, setPivotCol] = useState<string>('');
  const [saved, setSaved] = useState<SavedReport[]>([]);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saveShared, setSaveShared] = useState(false);
  const [drill, setDrill] = useState<{ title: string; rows: ReportRow[]; columns: ReportColumn[] } | null>(null);
  const fetchId = useRef(0);

  const dataset = datasetMeta(spec.dataset)!;
  const dims = dataset.fields.filter((f) => f.kind === 'dim');
  const measureFields = dataset.fields.filter((f) => f.kind === 'measure');
  const detail = spec.group_by.length === 0 && spec.measures.length === 0;

  const applySpec = useCallback((next: ReportSpec) => {
    const validated = validateSpec(next);
    if ('errors' in validated) { setError(validated.errors.join(' ')); return; }
    setSpec(validated.spec);
  }, []);

  // The spec is the URL: every change replaces it, so a bookmark or a shared link reopens the same report.
  useEffect(() => {
    router.replace(`${pathname}?s=${encodeSpec(spec)}`, { scroll: false });
  }, [spec, pathname, router]);

  const runQuery = useCallback((current: ReportSpec) => {
    const id = ++fetchId.current;
    Promise.resolve().then(() => { setLoading(true); setError(null); });
    fetch(`/api/admin/rapporten/query?s=${encodeSpec(current)}&format=json`)
      .then((res) => res.json())
      .then((body) => {
        if (fetchId.current !== id) return;
        if (body.error) { setError(body.error); setResult(null); return; }
        setResult({ data: { columns: body.columns, rows: body.rows, summary: body.summary, notes: body.notes }, truncated: body.truncated });
      })
      .catch(() => { if (fetchId.current === id) setError(L('Rapport laden mislukt.', 'Failed to load the report.')); })
      .finally(() => { if (fetchId.current === id) setLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { runQuery(spec); }, [spec, runQuery]);

  useEffect(() => {
    fetch('/api/admin/rapporten/opgeslagen').then((r) => r.json()).then((body) => setSaved(body.reports ?? [])).catch(() => {});
  }, []);

  const setDataset = (id: string) => {
    const next = datasetMeta(id);
    if (!next) return;
    applySpec({ dataset: next.id as DatasetId, group_by: [], measures: [], filters: [], limit: 1000 });
    setView('table');
  };

  const toggleGroup = (key: string) => {
    const group_by = spec.group_by.includes(key) ? spec.group_by.filter((k) => k !== key) : [...spec.group_by, key];
    applySpec({ ...spec, group_by });
  };

  const setMeasure = (index: number, patch: Partial<MeasureSpec>) => {
    const measures = spec.measures.map((m, i) => (i === index ? { ...m, ...patch } : m));
    applySpec({ ...spec, measures });
  };
  const addMeasure = () => applySpec({ ...spec, measures: [...spec.measures, emptyMeasure()] });
  const removeMeasure = (index: number) => applySpec({ ...spec, measures: spec.measures.filter((_, i) => i !== index) });

  const setFilter = (index: number, patch: Partial<FilterSpec>) => {
    const filters = spec.filters.map((f, i) => (i === index ? { ...f, ...patch } : f));
    applySpec({ ...spec, filters });
  };
  const addFilter = () => applySpec({ ...spec, filters: [...spec.filters, emptyFilter(dims[0]?.key ?? '')] });
  const removeFilter = (index: number) => applySpec({ ...spec, filters: spec.filters.filter((_, i) => i !== index) });

  const loadTemplate = (id: string) => {
    const template = TEMPLATES.find((t) => t.id === id);
    if (template) applySpec({ ...template.spec, filters: template.spec.filters ?? [], limit: 1000 });
  };
  const loadSaved = (report: SavedReport) => applySpec(report.spec);

  const saveAs = async () => {
    if (!saveName.trim()) return;
    const res = await fetch('/api/admin/rapporten/opgeslagen', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: saveName.trim(), spec, shared: saveShared }),
    });
    if (res.ok) {
      setSaveOpen(false); setSaveName(''); setSaveShared(false);
      fetch('/api/admin/rapporten/opgeslagen').then((r) => r.json()).then((body) => setSaved(body.reports ?? [])).catch(() => {});
    }
  };
  const deleteSaved = async (id: string) => {
    await fetch(`/api/admin/rapporten/opgeslagen?id=${id}`, { method: 'DELETE' });
    setSaved((rows) => rows.filter((r) => r.id !== id));
  };

  const exportHref = (format: 'csv' | 'xlsx') => `/api/admin/rapporten/query?s=${encodeSpec(spec)}&format=${format}${english ? '&lang=en' : ''}`;

  const openDrill = async (row: ReportRow) => {
    const filters: FilterSpec[] = [
      ...spec.filters,
      ...spec.group_by.map((key) => ({ field: key, op: 'eq' as FilterOp, value: row[key] })),
    ];
    const drillSpec: ReportSpec = { dataset: spec.dataset, group_by: [], measures: [], filters, from: spec.from, to: spec.to, limit: 500 };
    const validated = validateSpec(drillSpec);
    if ('errors' in validated) return;
    const res = await fetch(`/api/admin/rapporten/query?s=${encodeSpec(validated.spec)}&format=json`);
    const body = await res.json();
    if (body.error) return;
    setDrill({ title: spec.group_by.map((key) => String(row[key] ?? '—')).join(' · ') || L('Detail', 'Detail'), rows: body.rows, columns: body.columns });
  };

  const money = (c: ReportColumn) => c.money;
  // 'channel' carries the raw kfc_sales_lines value (webshop/kassa/factuur/werkplaats/overig); every other column formats as usual.
  const cellText = (c: ReportColumn, value: ReportRow[string]) => (c.key === 'channel' && typeof value === 'string' ? channelLabel(value, english) : formatCell(value, c.type, english));
  const columns = result?.data.columns ?? [];
  const rows = result?.data.rows ?? [];
  // Capped at 5000 rows (kfc_report_query, 0166): a plain reduce on every render is plenty fast, no memo needed.
  const totals = Object.fromEntries(
    columns.filter((c) => c.type === 'int' || c.type === 'money').map((c) => [c.key, rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0)]),
  );

  const groupDimColumns = columns.filter((c) => spec.group_by.includes(c.key));
  const canPivot = !detail && spec.group_by.length >= 2 && spec.measures.length >= 1;
  const canChart = !detail && spec.group_by.length >= 1 && spec.measures.length >= 1;
  const measureColumns = columns.filter((c) => !groupDimColumns.includes(c));

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>{L('Opbouw', 'Build')}</CardTitle>
          <CardDescription>{L('Kies een dataset, waarop je groepeert en wat je optelt.', 'Pick a dataset, what to group by and what to total.')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap items-end gap-3">
            <Picker label={L('Sjabloon', 'Template')} value="" onChange={loadTemplate}
              options={[{ id: '', label: L('— kies een sjabloon —', '— pick a template —') }, ...TEMPLATES.map((t) => ({ id: t.id, label: english ? t.en : t.nl }))]} />
            <Picker label={L('Dataset', 'Dataset')} value={spec.dataset} onChange={setDataset}
              options={DATASETS.map((d) => ({ id: d.id, label: english ? d.en : d.nl }))} />
            {dataset.dateField && (
              <>
                <label className="grid gap-1 text-xs font-medium">{L('Vanaf', 'From')}
                  <input className={fieldClass} type="date" value={spec.from ?? ''} onChange={(e) => applySpec({ ...spec, from: e.target.value || undefined })} /></label>
                <label className="grid gap-1 text-xs font-medium">{L('Tot en met', 'Up to')}
                  <input className={fieldClass} type="date" value={spec.to ?? ''} onChange={(e) => applySpec({ ...spec, to: e.target.value || undefined })} /></label>
                {spec.group_by.includes(dataset.dateField) && (
                  <Picker label={L('Periode', 'Grain')} value={spec.grain ?? 'day'} onChange={(g) => applySpec({ ...spec, grain: g as ReportSpec['grain'] })}
                    options={GRAINS.map((g) => ({ id: g.id, label: english ? g.en : g.nl }))} />
                )}
              </>
            )}
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <p className="mb-1.5 text-xs font-medium">{L('Groeperen op', 'Group by')}</p>
              <div className="flex flex-wrap gap-1.5">
                {dims.map((d) => (
                  <button key={d.key} type="button" onClick={() => toggleGroup(d.key)}
                    className={`rounded-md border px-2.5 py-1 text-xs ${spec.group_by.includes(d.key) ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-accent'}`}>
                    {english ? d.en : d.nl}
                  </button>
                ))}
              </div>
              {spec.group_by.length === 0 && <p className="text-muted-foreground mt-1.5 text-xs">{L('Niets gekozen: je ziet de losse regels.', 'Nothing chosen: you see the raw rows.')}</p>}
            </div>
            <div>
              <p className="mb-1.5 flex items-center justify-between text-xs font-medium">
                {L('Metingen', 'Measures')}
                <Button type="button" size="sm" variant="ghost" className="h-6 px-2" onClick={addMeasure}>+ {L('toevoegen', 'add')}</Button>
              </p>
              <div className="flex flex-col gap-1.5">
                {spec.measures.map((m, i) => (
                  <div key={i} className="flex items-center gap-1.5">
                    <select className={`${fieldClass} flex-1`} value={m.field ?? ''} onChange={(e) => setMeasure(i, { field: e.target.value || null })}>
                      <option value="">{L('(aantal regels)', '(row count)')}</option>
                      {measureFields.map((f) => <option key={f.key} value={f.key}>{english ? f.en : f.nl}</option>)}
                    </select>
                    <select className={fieldClass} value={m.agg} onChange={(e) => setMeasure(i, { agg: e.target.value as Agg })}>
                      {AGGS.map((a) => <option key={a.id} value={a.id}>{english ? a.en : a.nl}</option>)}
                    </select>
                    <Button type="button" size="sm" variant="ghost" className="h-9 px-2" onClick={() => removeMeasure(i)}>×</Button>
                  </div>
                ))}
                {spec.measures.length === 0 && <p className="text-muted-foreground text-xs">{L('Geen metingen: je ziet de losse regels.', 'No measures: you see the raw rows.')}</p>}
              </div>
            </div>
          </div>

          <div>
            <p className="mb-1.5 flex items-center justify-between text-xs font-medium">
              {L('Filters', 'Filters')}
              <Button type="button" size="sm" variant="ghost" className="h-6 px-2" onClick={addFilter}>+ {L('toevoegen', 'add')}</Button>
            </p>
            <div className="flex flex-col gap-1.5">
              {spec.filters.map((f, i) => {
                const field: ReportField | undefined = fieldMeta(spec.dataset, f.field);
                return (
                  <div key={i} className="flex flex-wrap items-center gap-1.5">
                    <select className={fieldClass} value={f.field} onChange={(e) => setFilter(i, { field: e.target.value })}>
                      {dataset.fields.map((ff) => <option key={ff.key} value={ff.key}>{english ? ff.en : ff.nl}</option>)}
                    </select>
                    <select className={fieldClass} value={f.op} onChange={(e) => setFilter(i, { op: e.target.value as FilterOp })}>
                      {FILTER_OPS.map((o) => <option key={o.id} value={o.id}>{english ? o.en : o.nl}</option>)}
                    </select>
                    {f.op !== 'is_null' && (
                      f.op === 'in' || f.op === 'between' ? (
                        <Input className="h-9 w-56" placeholder={f.op === 'in' ? L('waarde, waarde, …', 'value, value, …') : L('van, tot', 'from, to')}
                          defaultValue={Array.isArray(f.value) ? f.value.join(', ') : String(f.value ?? '')}
                          onBlur={(e) => setFilter(i, { value: e.target.value.split(',').map((v) => v.trim()).filter(Boolean) })} />
                      ) : (
                        <Input className="h-9 w-48" type={field?.type === 'date' ? 'date' : field?.type === 'int' || field?.type === 'money' ? 'number' : 'text'}
                          defaultValue={String(f.value ?? '')} onBlur={(e) => setFilter(i, { value: e.target.value })} />
                      )
                    )}
                    <Button type="button" size="sm" variant="ghost" className="h-9 px-2" onClick={() => removeFilter(i)}>×</Button>
                  </div>
                );
              })}
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant={view === 'table' ? 'default' : 'outline'} size="sm" onClick={() => setView('table')}>{L('Tabel', 'Table')}</Button>
          {canPivot && <Button type="button" variant={view === 'pivot' ? 'default' : 'outline'} size="sm" onClick={() => setView('pivot')}>{L('Draaitabel', 'Pivot')}</Button>}
          {canChart && <Button type="button" variant={view === 'chart' ? 'default' : 'outline'} size="sm" onClick={() => setView('chart')}>{L('Grafiek', 'Chart')}</Button>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setSaveOpen(true)}>{L('Opslaan als…', 'Save as…')}</Button>
          <Button asChild variant="outline" size="sm"><a href={exportHref('csv')} download>CSV</a></Button>
          <Button asChild variant="outline" size="sm"><a href={exportHref('xlsx')} download>Excel</a></Button>
        </div>
      </div>

      {saved.length > 0 && (
        <div className="flex flex-wrap gap-1.5 print:hidden">
          {saved.map((r) => (
            <span key={r.id} className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs">
              <button type="button" className="hover:underline" onClick={() => loadSaved(r)}>{r.name}</button>
              {r.shared && <Badge variant="outline">{L('gedeeld', 'shared')}</Badge>}
              {r.mine && <button type="button" aria-label={L('Verwijderen', 'Delete')} className="text-muted-foreground hover:text-destructive" onClick={() => deleteSaved(r.id)}>×</button>}
            </span>
          ))}
        </div>
      )}

      {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:bg-red-950 dark:text-red-100">{error}</div>}

      {!error && (
        <Card>
          <CardHeader>
            <CardTitle>{english ? dataset.en : dataset.nl}</CardTitle>
            <CardDescription>{loading ? L('Laden…', 'Loading…') : L(`${rows.length} rijen`, `${rows.length} rows`)}</CardDescription>
          </CardHeader>
          <CardContent>
            {view === 'table' && (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader><TableRow>{columns.map((c) => <TableHead key={c.key} className={money(c) || c.type === 'int' ? 'text-right tabular-nums' : ''}>{english ? c.en : c.nl}</TableHead>)}</TableRow></TableHeader>
                  <TableBody>
                    {rows.length === 0 && <TableRow><TableCell colSpan={columns.length || 1} className="text-muted-foreground py-10 text-center">{L('Niets in deze selectie.', 'Nothing in this selection.')}</TableCell></TableRow>}
                    {rows.map((row, i) => (
                      <TableRow key={i} className={!detail ? 'cursor-pointer' : undefined} onClick={!detail ? () => openDrill(row) : undefined}>
                        {columns.map((c) => <TableCell key={c.key} className={money(c) || c.type === 'int' ? 'text-right tabular-nums' : ''}>{cellText(c, row[c.key])}</TableCell>)}
                      </TableRow>
                    ))}
                  </TableBody>
                  {rows.length > 1 && Object.keys(totals).length > 0 && (
                    <TableFooter><TableRow>{columns.map((c, i) => (
                      <TableCell key={c.key} className={`font-semibold ${money(c) || c.type === 'int' ? 'text-right tabular-nums' : ''}`}>
                        {c.key in totals ? formatCell(totals[c.key], c.type, english) : i === 0 ? L('Totaal', 'Total') : ''}
                      </TableCell>
                    ))}</TableRow></TableFooter>
                  )}
                </Table>
                {!detail && <p className="text-muted-foreground mt-2 text-xs">{L('Klik op een rij voor de onderliggende regels.', 'Click a row for the underlying rows.')}</p>}
              </div>
            )}

            {view === 'pivot' && canPivot && (() => {
              const colField = pivotCol && spec.group_by.includes(pivotCol) ? pivotCol : spec.group_by[spec.group_by.length - 1];
              const rowFields = spec.group_by.filter((f) => f !== colField);
              const measureKey = measureColumns[0]?.key;
              if (!measureKey) return null;
              const table = pivot(rows, rowFields, colField, measureKey);
              const measureType = measureColumns[0].type;
              return (
                <div className="flex flex-col gap-3">
                  <Picker label={L('Kolommen', 'Columns')} value={colField} onChange={setPivotCol}
                    options={spec.group_by.map((key) => { const f = fieldMeta(spec.dataset, key); return { id: key, label: f ? (english ? f.en : f.nl) : key }; })} />
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader><TableRow>
                        {rowFields.map((f) => <TableHead key={f}>{fieldMeta(spec.dataset, f) ? (english ? fieldMeta(spec.dataset, f)!.en : fieldMeta(spec.dataset, f)!.nl) : f}</TableHead>)}
                        {table.colKeys.map((c) => <TableHead key={c} className="text-right tabular-nums">{c || '—'}</TableHead>)}
                        <TableHead className="text-right tabular-nums">{L('Totaal', 'Total')}</TableHead>
                      </TableRow></TableHeader>
                      <TableBody>
                        {table.rowKeys.map((rowKey, i) => (
                          <TableRow key={rowKey}>
                            {table.rowLabels[i].map((label, j) => <TableCell key={j}>{label || '—'}</TableCell>)}
                            {table.colKeys.map((c) => <TableCell key={c} className="text-right tabular-nums">{formatCell(table.cell(rowKey, c), measureType, english)}</TableCell>)}
                            <TableCell className="text-right tabular-nums font-semibold">{formatCell(table.rowTotal(rowKey), measureType, english)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                      <TableFooter><TableRow>
                        {rowFields.map((f, i) => <TableCell key={f} className="font-semibold">{i === 0 ? L('Totaal', 'Total') : ''}</TableCell>)}
                        {table.colKeys.map((c) => <TableCell key={c} className="text-right tabular-nums font-semibold">{formatCell(table.colTotal(c), measureType, english)}</TableCell>)}
                        <TableCell className="text-right tabular-nums font-semibold">{formatCell(table.grandTotal, measureType, english)}</TableCell>
                      </TableRow></TableFooter>
                    </Table>
                  </div>
                </div>
              );
            })()}

            {view === 'chart' && canChart && (() => {
              const labelKey = groupDimColumns[0]?.key;
              const valueColumn = measureColumns[0];
              if (!labelKey || !valueColumn) return null;
              const bars = rows.slice(0, 30).map((row) => ({
                label: labelKey === 'channel' ? channelLabel(String(row[labelKey] ?? ''), english) : String(row[labelKey] ?? '—'),
                value: Number(row[valueColumn.key]) || 0,
              }));
              const format = (v: number) => formatCell(v, valueColumn.type, english);
              return <BarChart bars={bars} reportStyle format={format} />;
            })()}
          </CardContent>
        </Card>
      )}

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>{L('Rapport opslaan', 'Save report')}</DialogTitle></DialogHeader>
          <div className="flex flex-col gap-3">
            <label className="grid gap-1 text-xs font-medium">{L('Naam', 'Name')}
              <Input value={saveName} onChange={(e) => setSaveName(e.target.value)} autoFocus /></label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={saveShared} onChange={(e) => setSaveShared(e.target.checked)} />
              {L('Delen met de rest van het kantoor', 'Share with the rest of the office')}
            </label>
            <Button type="button" onClick={saveAs} disabled={!saveName.trim()}>{L('Opslaan', 'Save')}</Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!drill} onOpenChange={(open) => { if (!open) setDrill(null); }}>
        <DialogContent className="max-w-3xl">
          <DialogHeader><DialogTitle>{drill?.title}</DialogTitle></DialogHeader>
          <div className="max-h-[60vh] overflow-auto">
            <Table>
              <TableHeader><TableRow>{drill?.columns.map((c) => <TableHead key={c.key}>{english ? c.en : c.nl}</TableHead>)}</TableRow></TableHeader>
              <TableBody>
                {drill?.rows.map((row, i) => <TableRow key={i}>{drill.columns.map((c) => <TableCell key={c.key}>{cellText(c, row[c.key])}</TableCell>)}</TableRow>)}
                {drill && drill.rows.length === 0 && <TableRow><TableCell colSpan={drill.columns.length || 1} className="text-muted-foreground py-6 text-center">{L('Geen regels gevonden.', 'No rows found.')}</TableCell></TableRow>}
              </TableBody>
            </Table>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
