import { notFound } from 'next/navigation';
import { PreviewText } from '@/app/admin/PreviewLanguage';
import { BRAND, WAREHOUSE } from '@/config/install';
import { CRM_PREVIEW } from '@/lib/supabase/env';
import { requireOfficeUser } from '@/lib/crmSession';
import {
  billableOrderLines, chargeTargets, getPurchaseInvoice, invoiceStepperCounts, listPurchaseInvoices, orderExpenses, receivedNotInvoiced,
  type BillableOrderLine, type ChargeTarget, type InvoiceStepperCounts, type OrderExpense, type PurchaseInvoice, type PurchaseInvoiceDetail, type ReceivedNotInvoiced,
} from '@/lib/kfcPurchaseInvoices';
import { supplierOptions } from '@/lib/kfcSuppliers';
import PurchaseInvoices from './PurchaseInvoices';

export const dynamic = 'force-dynamic';
export const metadata = { title: `Inkoopfacturen | ${BRAND.name}` };

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

/**
 * Purchase invoices with lines (0149). Office only: it is all prices.
 *
 *   /admin/inkoop/facturen                         the list, and what was received but not billed yet
 *   ?leverancier=<id>[&po=<order>]                 a new invoice for that supplier (the order's lines prefilled)
 *   ?id=<invoice>                                  a draft to finish, or a booked invoice with its three-way match
 * The editor also gets the confirmed invoices a cost invoice can be spread over (0150), and the
 * non-stock expenses already booked on the orders involved (0128), to warn against double freight.
 */
export default async function PurchaseInvoicesPage({ searchParams }: { searchParams: Promise<{ id?: string; leverancier?: string; po?: string }> }) {
  if (!WAREHOUSE || CRM_PREVIEW) notFound();
  await requireOfficeUser('/admin/inkoop/facturen');
  const query = await searchParams;
  const id = query.id && uuid.test(query.id) ? query.id : null;
  const po = query.po && uuid.test(query.po) ? query.po : null;

  let error = '';
  let invoices: PurchaseInvoice[] = [];
  let open: ReceivedNotInvoiced[] = [];
  let suppliers: Awaited<ReturnType<typeof supplierOptions>> = [];
  let current: PurchaseInvoiceDetail | null = null;
  let supplier = query.leverancier && uuid.test(query.leverancier) ? query.leverancier : null;
  let orderLines: BillableOrderLine[] = [];
  let targets: ChargeTarget[] = [];
  let expenses: OrderExpense[] = [];
  let stepper: InvoiceStepperCounts | null = null;
  try {
    if (id) {
      current = await getPurchaseInvoice(id);
      if (!current) notFound();
      if (current.invoice.status === 'draft') supplier = current.invoice.supplier_id;
      if (current.invoice.status === 'confirmed') {
        const goods = current.lines.filter((line) => line.kind === 'goods');
        stepper = await invoiceStepperCounts(goods.map((line) => line.po_id ?? ''), goods.map((line) => line.po_line_id ?? ''));
      }
    }
    // The editor (a new invoice or a draft) needs the supplier's order lines; the list needs the overview.
    const editing = supplier !== null && (!current || current.invoice.status === 'draft');
    [suppliers, orderLines, targets, invoices, open] = await Promise.all([
      supplierOptions(),
      editing ? billableOrderLines(supplier!) : Promise.resolve([]),
      editing ? chargeTargets() : Promise.resolve([]),
      editing || current ? Promise.resolve([]) : listPurchaseInvoices(),
      editing || current ? Promise.resolve([]) : receivedNotInvoiced(),
    ]);
    if (editing) {
      const orders = [...orderLines.map((line) => line.po_id), ...targets.flatMap((target) => target.lines.map((line) => line.po_id ?? ''))];
      expenses = await orderExpenses(orders);
    }
  } catch (cause) {
    // notFound() throws on purpose; anything else is shown instead of a crash (e.g. migration 0149 not applied yet).
    if (cause && typeof cause === 'object' && 'digest' in cause) throw cause;
    error = cause instanceof Error ? cause.message : 'Inkoopfacturen konden niet geladen worden.';
  }

  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight"><PreviewText>{'Inkoopfacturen'}</PreviewText></h1>
        <p className="text-muted-foreground text-sm"><PreviewText>{'De factuur van de leverancier, regel voor regel naast de inkooporder. Boeken zet de crediteur en corrigeert de kostprijs van wat ontvangen is.'}</PreviewText></p>
      </div>
      {error
        ? <p className="text-destructive text-sm">{error}</p>
        : <PurchaseInvoices invoices={invoices} open={open} suppliers={suppliers} current={current} supplier={supplier} orderLines={orderLines} preselectOrder={po} targets={targets} expenses={expenses} stepper={stepper} />}
    </>
  );
}
