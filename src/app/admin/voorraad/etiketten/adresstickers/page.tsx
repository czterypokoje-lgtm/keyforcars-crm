import { notFound } from 'next/navigation';
import { BRAND, IS_KEYFORCARS } from '@/config/install';
import { requireWarehouseUser } from '@/lib/crmSession';
import AddressStickers from '../AddressStickers';

export const dynamic = 'force-dynamic';
export const metadata = { title: `Adresstickers | ${BRAND.name}` };

/** /admin/voorraad/etiketten/adresstickers: address stickers (A-07-3) for the drawers of one cabinet. KeyForCars only. */
export default async function AddressStickersPage() {
  if (!IS_KEYFORCARS) notFound();
  await requireWarehouseUser('/admin/voorraad/etiketten/adresstickers');
  return <AddressStickers />;
}
