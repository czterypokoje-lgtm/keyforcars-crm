import { WAREHOUSE } from '@/config/install';
import { CRM_PREVIEW } from '@/lib/supabase/env';
import { requireOfficeUserApi } from '@/lib/crmSession';
import { StockError, findArticlesByScan } from '@/lib/kfcInventory';
import { normaliseImage } from '@/lib/receiptScan';
import { aiReaderConfigured, matchScanLine, scanPurchaseInvoice, totalsCheck, type ScanRow } from '@/lib/purchaseInvoiceScan';

export const runtime = 'nodejs';
export const maxDuration = 120;

/**
 * Read a supplier invoice or pakbon for the Inkoopfacturen editor (0149/0150):
 * POST one file (jpg, png, webp, gif, heic, pdf), get the header, the lines and
 * per goods line what it matched in kfc_articles. Nothing is stored and nothing
 * is booked — the office still fills the editor and saves it by hand.
 *
 * Office only: everything here carries prices.
 */
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'application/pdf'];
const MAX_BYTES = 12 * 1024 * 1024;

export async function POST(request: Request) {
  if (!WAREHOUSE || CRM_PREVIEW) return reply({}, 404);
  const { response } = await requireOfficeUserApi();
  if (response) return response;
  if (!aiReaderConfigured()) return reply({ error: 'Automatisch inlezen staat uit (ANTHROPIC_API_KEY ontbreekt); vul de factuur zelf in.' }, 503);

  const form = await request.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File)) return reply({ error: 'Geen bestand ontvangen.' }, 400);
  if (!TYPES.includes(file.type)) return reply({ error: 'Stuur een foto (jpg, png, heic) of een pdf.' }, 415);
  if (file.size > MAX_BYTES) return reply({ error: 'Het bestand is groter dan 12 MB.' }, 413);

  let bytes: Uint8Array = new Uint8Array(await file.arrayBuffer());
  let mimeType = file.type;
  if (mimeType !== 'application/pdf') {
    try { ({ bytes, mimeType } = await normaliseImage(bytes, mimeType)); } catch (error) { console.warn('[purchase-invoice-scan] image conversion failed', error); }
  }

  const reading = await scanPurchaseInvoice(bytes, mimeType);
  if (!reading) return reply({ error: 'Het document kon niet worden gelezen; vul de factuur zelf in.' }, 422);

  try {
    const { lines, ...header } = reading;
    const rows: ScanRow[] = [];
    for (const line of lines) rows.push({ ...line, ...(await matchScanLine(line, findArticlesByScan)) });
    return reply({ header, rows, check: totalsCheck(reading) });
  } catch (error) {
    if (error instanceof StockError) return reply({ error: error.message }, error.status);
    throw error;
  }
}
