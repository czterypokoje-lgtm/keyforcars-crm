'use client';

import { useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cabinetAddresses } from '@/lib/kfcBinAddress';
import { usePreviewLanguage } from '../../PreviewLanguage';
import '../stockPrint.css';

const PER_LABEL = 8; // 4 × 2 on one 100 × 50 mm label: stickers of 25 × 25 mm
const noSubscribe = () => () => {};
type Sticker = { text: string; caption?: string };

/**
 * Plain address stickers for one drawer cabinet: A-01-1 … A-22-6, text only,
 * eight to a 100 × 50 mm thermal label with cut lines, so they can be cut
 * apart and stuck on the drawers. Optionally a strip of row numbers and one of
 * column numbers for the sides of the cabinet. Printed like the article labels:
 * a sheet straight under <body> (stockPrint.css hides the rest).
 */
export default function AddressStickers() {
  const { english } = usePreviewLanguage();
  const L = (nl: string, en: string) => (english ? en : nl);
  const mounted = useSyncExternalStore(noSubscribe, () => true, () => false);
  const [cabinet, setCabinet] = useState('A');
  const [rows, setRows] = useState('22');
  const [columns, setColumns] = useState('6');
  const [strips, setStrips] = useState(true);

  const addresses = cabinetAddresses(cabinet, Number(rows), Number(columns));
  const groups: Sticker[][] = addresses.length ? [
    addresses.map((text) => ({ text })),
    ...(strips ? [
      Array.from({ length: Number(rows) }, (_, index) => ({ text: String(index + 1).padStart(2, '0'), caption: L('rij', 'row') })),
      Array.from({ length: Number(columns) }, (_, index) => ({ text: String(index + 1), caption: L('kolom', 'column') })),
    ] : []),
  ] : [];
  // Every group starts on a new label, so the strips are not cut out of the last address label.
  const labels = groups.flatMap((group) => Array.from({ length: Math.ceil(group.length / PER_LABEL) }, (_, index) => group.slice(index * PER_LABEL, (index + 1) * PER_LABEL)));

  const label = (stickers: Sticker[], index: number) => (
    <article key={index} style={{ width: '100mm', height: '50mm', boxSizing: 'border-box', overflow: 'hidden', breakAfter: 'page', breakInside: 'avoid',
      display: 'grid', gridTemplateColumns: 'repeat(4, 25mm)', gridTemplateRows: 'repeat(2, 25mm)', fontFamily: 'system-ui, sans-serif', color: '#000', background: '#fff' }}>
      {stickers.map((sticker, position) => (
        <div key={position} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
          borderRight: position % 4 < 3 ? '0.2mm dashed #999' : undefined, borderBottom: position < 4 ? '0.2mm dashed #999' : undefined }}>
          <strong style={{ fontSize: sticker.caption ? '11mm' : sticker.text.length > 6 ? '5mm' : '6.2mm', fontWeight: 800, lineHeight: 1, letterSpacing: '-0.01em', whiteSpace: 'nowrap' }}>{sticker.text}</strong>
          {sticker.caption && <span style={{ fontSize: '2.6mm', lineHeight: 1.4 }}>{sticker.caption}</span>}
        </div>
      ))}
    </article>
  );

  const field = 'border-input bg-background h-9 w-24 rounded-md border px-2 text-sm';
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 print:hidden">
      <div>
        <h1 className="text-2xl font-medium tracking-tight">{L('Adresstickers printen', 'Print address stickers')}</h1>
        <p className="text-muted-foreground text-sm">{L('Eén sticker per lade: kast, rij van boven, kolom van links. Acht stickers op een etiket van 100 × 50 mm; knip ze los op de stippellijn.',
          'One sticker per drawer: cabinet, row from the top, column from the left. Eight stickers on a 100 × 50 mm label; cut along the dashed lines.')}</p>
      </div>
      <div className="bg-card flex flex-wrap items-end gap-3 rounded-xl border p-3">
        <label className="grid gap-1 text-xs font-medium">{L('Kast', 'Cabinet')}
          <input className={field} value={cabinet} maxLength={8} onChange={(e) => setCabinet(e.target.value.toUpperCase())} /></label>
        <label className="grid gap-1 text-xs font-medium">{L('Rijen', 'Rows')}
          <input className={field} type="number" min={1} max={99} value={rows} onChange={(e) => setRows(e.target.value)} /></label>
        <label className="grid gap-1 text-xs font-medium">{L('Kolommen', 'Columns')}
          <input className={field} type="number" min={1} max={99} value={columns} onChange={(e) => setColumns(e.target.value)} /></label>
        <label className="flex h-9 items-center gap-2 text-sm">
          <input type="checkbox" checked={strips} onChange={(e) => setStrips(e.target.checked)} />{L('Ook rij- en kolomnummers', 'Row and column numbers too')}</label>
        <Button type="button" onClick={() => window.print()} disabled={!labels.length}><Printer aria-hidden="true" />
          {L(`${labels.length} etiketten printen`, `Print ${labels.length} labels`)}</Button>
      </div>
      {!addresses.length && <p role="alert" className="text-destructive text-sm">{L('Vul een kast (letters of cijfers), rijen en kolommen in.', 'Enter a cabinet (letters or digits), rows and columns.')}</p>}
      {labels.length > 0 && (
        <section aria-label={L('Voorbeeld', 'Preview')} className="grid gap-2">
          <p className="text-muted-foreground text-xs">{L(`Voorbeeld, ware grootte · ${addresses.length} lades: ${addresses[0]} – ${addresses[addresses.length - 1]}`,
            `Preview, real size · ${addresses.length} drawers: ${addresses[0]} – ${addresses[addresses.length - 1]}`)}</p>
          <div className="flex flex-col items-start gap-2 overflow-x-auto rounded-xl border bg-white p-3">{labels.slice(0, 2).map(label)}</div>
        </section>
      )}
      {mounted && createPortal(
        <div data-stock-print="" className="hidden print:block">
          <style>{'@media print { @page { size: 100mm 50mm; margin: 0; } }'}</style>
          {labels.map(label)}
        </div>,
        document.body,
      )}
    </div>
  );
}
