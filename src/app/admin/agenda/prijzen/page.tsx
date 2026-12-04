import { requireOfficeUser } from '@/lib/crmSession';
import { priceListView, type PriceListView } from '@/lib/workshopPrices';
import PriceList from './PriceList';

export const dynamic = 'force-dynamic';

/*
 * Werkplaats price list. Office roles only: this is what the phone and
 * WhatsApp assistants may quote, and prices are not shown to the warehouse.
 */
export default async function WorkshopPricesPage() {
  await requireOfficeUser('/admin/agenda/prijzen');
  let view: PriceListView | null = null;
  try {
    view = await priceListView();
  } catch (error) {
    console.error('[workshop prices]', error);
  }
  return <PriceList initial={view} />;
}
