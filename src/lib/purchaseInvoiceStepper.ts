/**
 * Compact status stepper for a booked purchase invoice: Geboekt -> Ontvangen
 * -> Afwijkingen -> Na-telling. One click from the invoice to wherever each
 * step is actually handled (receiving stays blind for the warehouse; this is
 * office-only navigation, not a second way to see quantities).
 *
 * Pure state from counts the caller already read (kfcPurchaseInvoices.ts):
 * no database access here, so it is unit-testable on its own.
 */

export interface PurchaseInvoiceStepCounts {
  /** Goods lines on the invoice. */
  linesTotal: number;
  /** Of those, how many are fully received on their purchase order line. */
  linesReceived: number;
  /** Open deviations (0158) on this invoice's purchase orders. */
  deviationsOpen: number;
  /** Open post-receipt counts (0159) on drawers this invoice's receipts touched. */
  drawersOpen: number;
}

export interface PurchaseInvoiceStepHrefs {
  /** Where to receive (Inkoop, anchored on the order); null when there is nothing to link to. */
  receiving: string | null;
  deviations: string;
  counts: string;
}

export interface PurchaseInvoiceStep {
  key: 'booked' | 'received' | 'deviations' | 'counts';
  label: string;
  done: boolean;
  href: string | null;
}

export function purchaseInvoiceSteps(counts: PurchaseInvoiceStepCounts, hrefs: PurchaseInvoiceStepHrefs): PurchaseInvoiceStep[] {
  const { linesTotal, linesReceived, deviationsOpen, drawersOpen } = counts;
  const received = linesTotal === 0 || linesReceived >= linesTotal;
  return [
    { key: 'booked', label: 'Geboekt', done: true, href: null },
    { key: 'received', label: `Ontvangen (${linesReceived}/${linesTotal})`, done: received, href: received ? null : hrefs.receiving },
    {
      key: 'deviations', done: deviationsOpen === 0, href: deviationsOpen === 0 ? null : hrefs.deviations,
      label: deviationsOpen === 0 ? 'Geen afwijkingen' : `Afwijkingen (${deviationsOpen} open)`,
    },
    {
      key: 'counts', done: drawersOpen === 0, href: drawersOpen === 0 ? null : hrefs.counts,
      label: drawersOpen === 0 ? 'Na-telling klaar' : `Na-telling (${drawersOpen} open)`,
    },
  ];
}
