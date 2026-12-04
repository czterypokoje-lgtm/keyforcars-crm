import { PreviewText } from '@/app/admin/PreviewLanguage';
import { notFound } from 'next/navigation';
import { BRAND, IS_KEYFORCARS } from '@/config/install';
import { CRM_PREVIEW } from '@/lib/supabase/env';
import { requireWarehouseUser } from '@/lib/crmSession';
import AddressAssign from './AddressAssign';

export const dynamic = 'force-dynamic';
export const metadata = { title: `Adressen toewijzen | ${BRAND.name}` };

/**
 * Drawer addresses in bulk (migration 0153): which article lies in which
 * drawer of the key cabinets, A-07-3 = cabinet A, row 7 from the top, column 3
 * from the left. KeyForCars only; open to the roles that count stock.
 */
export default async function AddressesPage() {
  if (!IS_KEYFORCARS || CRM_PREVIEW) notFound();
  await requireWarehouseUser('/admin/voorraad/adressen');
  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight"><PreviewText>{"Adressen toewijzen"}</PreviewText></h1>
        <p className="text-muted-foreground text-sm"><PreviewText>{"Geef elk artikel het adres van zijn lade: kast, rij van boven, kolom van links (A-07-3). Voorraad die ergens anders geteld is, verhuist mee."}</PreviewText></p>
      </div>
      <AddressAssign />
    </>
  );
}
