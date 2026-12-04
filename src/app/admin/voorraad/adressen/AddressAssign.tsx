'use client';

import { PreviewText, usePreviewLanguage } from '@/app/admin/PreviewLanguage';
import { useState } from 'react';
import Link from 'next/link';
import { Printer, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import type { BinAssignRow } from '@/lib/kfcInventory';
import { fillDrawers, parseAssignLines } from '@/lib/kfcBinAddress';

const MAX_LINES = 500;

/**
 * Two ways to say which article lies in which drawer: a list of SKU;ADDRESS
 * lines (typed, or two columns pasted from Excel), or one cabinet read out in
 * drawer order, which fills that list. Nothing is saved before the preview.
 */
export default function AddressAssign() {
  const { t } = usePreviewLanguage();
  const [text, setText] = useState('');
  const [cabinet, setCabinet] = useState('A');
  const [columns, setColumns] = useState('6');
  const [startRow, setStartRow] = useState('1');
  const [startColumn, setStartColumn] = useState('1');
  const [skus, setSkus] = useState('');
  const [rows, setRows] = useState<BinAssignRow[] | null>(null);
  // One key per checked list: a double click or a retry after a lost connection books nothing twice.
  const [key, setKey] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const edit = (value: string) => { setText(value); setRows(null); setSaved(false); setError(''); };
  const filled = fillDrawers({ cabinet, columns: Number(columns), startRow: Number(startRow), startColumn: Number(startColumn), skus });
  const lines = parseAssignLines(text);
  const good = rows?.filter((row) => !row.problem).length ?? 0;

  async function send(save: boolean) {
    if (!lines.length) { setError('Vul minstens één regel in.'); return; }
    if (lines.length > MAX_LINES) { setError(`Maximaal ${MAX_LINES} regels per keer.`); return; }
    const next = save ? key : crypto.randomUUID();
    setBusy(true); setError('');
    const response = await fetch('/api/admin/voorraad/adressen', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lines: lines.map(({ sku, address }) => ({ sku, address })), ...(save ? { key: next } : {}) }),
    }).catch(() => null);
    const body = await response?.json().catch(() => null);
    setBusy(false);
    if (!response?.ok || !Array.isArray(body?.rows)) { setError(body?.error ?? (save ? 'Opslaan mislukt. Probeer het opnieuw: er wordt niets dubbel geboekt.' : 'Controleren mislukt.')); return; }
    setRows(body.rows as BinAssignRow[]);
    setKey(next);
    setSaved(save);
  }

  const number = (id: string, label: string, value: string, set: (value: string) => void, max: number) => (
    <div className="grid gap-1.5"><Label htmlFor={id}><PreviewText>{label}</PreviewText></Label>
      <Input id={id} type="number" min={1} max={max} step={1} value={value} onChange={(e) => set(e.target.value)} /></div>
  );

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle><PreviewText>{"Een kast invullen"}</PreviewText></CardTitle>
          <CardDescription><PreviewText>{"Lees de kast voor zoals je leest: van links naar rechts, van boven naar beneden. Eén SKU per regel; een lege regel of - is een lege lade."}</PreviewText></CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-4">
            <div className="grid gap-1.5"><Label htmlFor="aa-cabinet"><PreviewText>{"Kast"}</PreviewText></Label>
              <Input id="aa-cabinet" value={cabinet} maxLength={8} onChange={(e) => setCabinet(e.target.value.toUpperCase())} placeholder="A" /></div>
            {number('aa-columns', 'Kolommen', columns, setColumns, 99)}
            {number('aa-row', 'Begin bij rij', startRow, setStartRow, 999)}
            {number('aa-column', 'Begin bij kolom', startColumn, setStartColumn, 99)}
          </div>
          <div className="grid gap-1.5"><Label htmlFor="aa-skus"><PreviewText>{"SKU's in lade-volgorde"}</PreviewText></Label>
            <Textarea id="aa-skus" className="min-h-32 font-mono" value={skus} onChange={(e) => setSkus(e.target.value)} placeholder={'BMRC14\nKIRK24\n-\nALRC03'} spellCheck={false} /></div>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" disabled={!filled.length}
              onClick={() => { edit([text.trimEnd(), ...filled.map((line) => `${line.sku};${line.address}`)].filter(Boolean).join('\n')); setSkus(''); }}>
              <PreviewText>{"Adressen invullen"}</PreviewText>{filled.length ? ` (${filled[0].address} – ${filled[filled.length - 1].address})` : ''}
            </Button>
            {skus.trim() && !filled.length && <p className="text-destructive text-sm"><PreviewText>{"Controleer de kast, de kolommen en het begin."}</PreviewText></p>}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle><PreviewText>{"Lijst"}</PreviewText></CardTitle>
          <CardDescription><PreviewText>{"Eén lade per regel: SKU;ADRES, bijvoorbeeld BMRC14;A-07-3. Plakken uit Excel (twee kolommen) werkt ook. Twee artikelen mogen hetzelfde adres hebben."}</PreviewText></CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <Textarea className="min-h-40 font-mono" aria-label={t('Lijst')} value={text} onChange={(e) => edit(e.target.value)} placeholder={'BMRC14;A-07-3\nKIRK24;A-07-4'} spellCheck={false} />
          {error && <p role="alert" className="text-destructive text-sm"><PreviewText>{error}</PreviewText></p>}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant={rows && !saved ? 'outline' : 'default'} disabled={busy || !lines.length} onClick={() => send(false)}><PreviewText>{"Controleren"}</PreviewText> ({lines.length})</Button>
            {rows && !saved && <Button type="button" disabled={busy || !good} onClick={() => send(true)}><Save data-icon="inline-start" /> {good} {t(good === 1 ? 'adres opslaan' : 'adressen opslaan')}</Button>}
            <Button asChild variant="ghost" size="sm"><Link href="/admin/voorraad/etiketten/adresstickers"><Printer data-icon="inline-start" /> <PreviewText>{"Adresstickers printen"}</PreviewText></Link></Button>
          </div>

          {rows && (
            <div className="grid gap-2">
              <p className="text-sm" role="status" aria-live="polite">
                {saved
                  ? <>{rows.filter((row) => row.saved).length} {t('opgeslagen')}{rows.some((row) => row.problem) && <> · {rows.filter((row) => row.problem).length} {t('niet opgeslagen')}</>}</>
                  : <>{good} {t('klaar om op te slaan')}{good < rows.length && <> · {rows.length - good} {t('met een probleem (worden overgeslagen)')}</>}</>}
              </p>
              <Table>
                <TableHeader><TableRow>
                  <TableHead>SKU</TableHead><TableHead><PreviewText>{"Artikel"}</PreviewText></TableHead>
                  <TableHead><PreviewText>{"Huidig adres"}</PreviewText></TableHead><TableHead><PreviewText>{"Nieuw adres"}</PreviewText></TableHead>
                  <TableHead><PreviewText>{saved ? "Resultaat" : "Probleem"}</PreviewText></TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {rows.map((row, index) => (
                    <TableRow key={index}>
                      <TableCell className="font-medium">{row.sku || '—'}</TableCell>
                      <TableCell className="max-w-72 truncate">{row.name || <span className="text-muted-foreground">—</span>}</TableCell>
                      <TableCell className="whitespace-nowrap">{row.current.length
                        ? row.current.map((level) => `${level.address} (${level.quantity})`).join(', ')
                        : <span className="text-muted-foreground">—</span>}</TableCell>
                      <TableCell className="font-semibold whitespace-nowrap tabular-nums">{row.address || '—'}</TableCell>
                      <TableCell className="whitespace-normal">
                        {row.problem ? <span className="text-destructive">{t(row.problem)}</span>
                          : row.saved ? <span className="text-green-700">{t('Opgeslagen')}{row.moved ? ` · ${row.moved} ${t('st. verplaatst')}` : ''}</span>
                          : <span className="text-muted-foreground">{row.current.some((level) => level.quantity !== 0 && level.address !== row.address) ? t('Voorraad verhuist mee') : '—'}</span>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
