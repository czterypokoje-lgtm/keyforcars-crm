'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { PreviewText } from '@/app/admin/PreviewLanguage';
import { Button } from '@/components/ui/button';

/** "Factuur maken": one concept verkoopfactuur from this webshop order, and straight into it. */
export function InvoiceFromOrder({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function create() {
    setBusy(true);
    setError('');
    const response = await fetch('/api/admin/invoices/from-order', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ order_id: orderId }),
    }).catch(() => null);
    const data = (await response?.json().catch(() => null)) as { id?: string; error?: string } | null;
    if (response?.ok && data?.id) {
      router.push(`/admin/facturen/${data.id}`);
      return;
    }
    setBusy(false);
    setError(data?.error ?? 'Factuur maken mislukt.');
    // A 409 names the invoice that already exists; the page shows it after a refresh.
    if (response?.status === 409) router.refresh();
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button size="sm" disabled={busy} onClick={() => void create()}>
        <PreviewText>{busy ? 'Factuur maken…' : 'Factuur maken'}</PreviewText>
      </Button>
      {error && <span className="text-destructive text-xs">{error}</span>}
    </div>
  );
}
