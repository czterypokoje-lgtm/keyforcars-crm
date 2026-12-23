import { requireWarehouseUserApi } from '@/lib/crmSession';
import { amsterdamToday } from '@/lib/amsterdamTime';
import { allProfiles } from '@/lib/productProfiles';
import { stockCatalog } from '@/lib/stockCatalog';
import { listExternalEventLines } from '@/lib/workshopAgenda';
import { workshopDemand, type DemandProduct } from '@/lib/workshopDemand';
import { workshopHistory } from '@/lib/workshopHistory';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/* The catalogue does not change while the server runs: read it once. */
let products: DemandProduct[] | undefined;
function demandProducts() {
  if (!products) {
    const articles = new Map<string, string[]>();
    for (const article of stockCatalog) {
      const sku = article.sku.trim().toUpperCase();
      if (sku) articles.set(sku, [...(articles.get(sku) ?? []), article.id]);
    }
    products = allProfiles().map((profile) => ({
      sku: profile.sku, name: profile.nameNl || profile.name, kind: profile.facts.kind, specs: profile.specs,
      fits: profile.fits, articles: articles.get(profile.sku.trim().toUpperCase()) ?? [],
    }));
  }
  return products;
}

/**
 * What the workshop calendar asks of the stock: per car model the key and
 * shell jobs of the last twelve months, with the products that fit
 * (src/lib/workshopDemand.ts). The order proposal lays it next to the count.
 * Counts and product codes only, no line of the calendar itself, so the
 * warehouse roles may read it.
 */
export async function GET() {
  const auth = await requireWarehouseUserApi();
  if (auth.response) return auth.response;
  try {
    const today = amsterdamToday();
    // A year back, plus two days so the edge of the window does not depend on the time zone.
    const since = new Date(Date.parse(`${today}T00:00:00Z`) - 367 * 86_400_000).toISOString();
    const lines = await listExternalEventLines(since);
    return json({ today, lines: lines.length, ...workshopDemand(workshopHistory(lines, today), demandProducts()) });
  } catch (error) {
    console.error('[workshop demand]', error);
    return json({ error: 'Werkplaatsagenda niet beschikbaar', code: 'service_error' }, 503);
  }
}
