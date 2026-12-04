import { QRCodeSVG } from 'qrcode.react';
import type { StockArticle, StockBin } from '@/lib/keyforcarsStock';
import type { ProductProfileData } from '@/lib/productProfiles';
import { labelLink, modelRows } from './ShelfLabelRows';
import { LabelBarcode } from './StockLabel';
import { binLabel } from '@/lib/kfcBinAddress';
import styles from './keyforcars.module.css';
import { usePreviewLanguage } from '../PreviewLanguage';

/** `rows`: how many model lines fit; make headings count as a line. */
export const LABEL_SIZES = {
  '62x100': { name: '62 × 100 mm (Brother)', page: '62mm 100mm', rows: 6 },
  '100x50': { name: '100 × 50 mm (termisch)', page: '100mm 50mm', rows: 9 },
  // The 100 x 50 label four to a page (Brother 102 mm roll), with a cut line between them.
  '100x50-4': { name: '100 × 50 mm, 4 onder elkaar (Brother 102 mm rol)', page: '100mm 200mm', rows: 9 },
  'a4-70x37': { name: 'A4-vel 70 × 37 mm (24 per vel)', page: 'A4', rows: 7 },
} as const;
export type LabelSize = keyof typeof LABEL_SIZES;

export { modelRows, plausibleFit, type ModelRow } from './ShelfLabelRows';

/**
 * The label that goes on the shelf or drawer. What decides a pick comes
 * first and largest: product number, key blade, then the models with years.
 * Chip, frequency and buttons follow in one line; photo to compare with the
 * part; barcode + QR carry the product number for the scanner.
 */
export default function ShelfLabel({ article, bin, code, number, profile, size }: {
  article: StockArticle;
  bin?: StockBin;
  code: string;
  /** The shop's own drawer number (a learned barcode, e.g. 3921962874003): printed instead of our code. */
  number?: string | null;
  profile: ProductProfileData | null;
  size: LabelSize;
}) {
  const { english, t } = usePreviewLanguage();
  const facts = profile?.facts;
  const housing = facts?.kind === 'Behuizing';
  // Always printed, with "—" when unknown, so nobody mistakes a gap for "no chip".
  const specs: [string, string][] = [
    [housing ? 'Chip (past)' : 'Chip', facts?.chips.length ? facts.chips.slice(0, 2).join(' / ') : '—'],
    ['Frequentie', facts?.frequency.length ? facts.frequency.slice(0, 2).join(' / ') : '—'],
    ['Knoppen', facts?.buttons ? facts.buttons.replace(/\s*(?:buttons?|knoppen|knops)\s*/i, '') : '—'],
  ];
  // Derived models (a blade fits where its key fits) take one row for the "via" line.
  const via = profile?.via?.length ? `via ${profile.via.slice(0, 3).join(', ')}${profile.via.length > 3 ? ' …' : ''}` : '';
  const models = profile ? modelRows(profile.fits, LABEL_SIZES[size].rows - (via ? 1 : 0)) : { lines: [], more: 0 };
  const image = profile?.image || article.image;
  const location = binLabel(bin?.shelf, bin?.box, ' · ');

  // Every part is a direct child so each size can place it on its own grid.
  return (
    <article className={styles.shelfLabel} data-size={size === '100x50-4' ? '100x50' : size}>
      {image ? <img className={styles.shelfPhoto} src={image} alt="" referrerPolicy="no-referrer" loading="eager" decoding="sync" /> : <span className={styles.shelfPhoto} />}
      <header className={styles.shelfTitle}>
        <strong className={styles.shelfSku}>{article.sku || article.id}</strong>
        <span className={styles.shelfName}>{(english ? profile?.name : profile?.nameNl) || article.name}</span>
      </header>

      <div className={styles.shelfBlade}>
        <span>{t(housing ? 'Sleutelbaard (past op)' : 'Sleutelbaard')}</span>
        <strong>{facts?.blade.length ? facts.blade.slice(0, 2).join(' / ') : '—'}</strong>
      </div>
      <dl className={styles.shelfFacts}>
        {specs.map(([name, value]) => <div key={name}><dt>{t(name)}</dt><dd>{value}</dd></div>)}
      </dl>

      <ul className={styles.shelfModels}>
        {via && <li className={styles.shelfMore}>{via}</li>}
        {models.lines.map((row, index) => row.make
          ? <li key={index} className={styles.shelfMake}>{row.make}</li>
          : <li key={index}><span>{row.model}</span><b>{row.years}</b></li>)}
        {!models.lines.length && <li><span>{t('Modellen: scan QR')}</span></li>}
        {models.more > 0 && <li className={styles.shelfMore}>+{models.more} {t('meer · scan QR')}</li>}
      </ul>

      <footer className={styles.shelfCodes}>
        <LabelBarcode number={number} code={code} className={styles.shelfBarcode} />
        <span className={styles.shelfMeta}>{number || code}{location ? ` · ${location}` : ''}</span>
      </footer>
      {/* A link, so a phone camera opens the article in the CRM; the stock scanner reads the code from it. */}
      <QRCodeSVG className={styles.shelfQr} value={labelLink(article.sources ?? [], profile?.links ?? [],
        `${process.env.NEXT_PUBLIC_SITE_URL || (typeof window === 'undefined' ? '' : window.location.origin)}/admin/voorraad/artikel/${encodeURIComponent(code)}`)} size={64} marginSize={2} level="L" />
    </article>
  );
}
