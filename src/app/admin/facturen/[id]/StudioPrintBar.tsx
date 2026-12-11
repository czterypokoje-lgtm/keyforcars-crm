'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ArrowLeft, BellRing, Mail, Pencil, Printer, Trash2, Undo2 } from 'lucide-react';

import { reminderLabel } from '@/lib/invoiceReminder';

import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { usePreviewLanguage } from '@/app/admin/PreviewLanguage';

import styles from './invoice.module.css';

type Status = 'concept' | 'verzonden' | 'betaald';

const STATUS_LABEL: Record<Status, string> = {
  concept: 'Concept',
  verzonden: 'Verzonden',
  betaald: 'Betaald',
};

/**
 * The Studio version of the controls above the sheet — same back link, status
 * PATCH, edit link, print and concept-only delete as PrintButton.tsx.
 *
 * It keeps `styles.bar`: that class is what the print stylesheet hides, and
 * the sheet below it is printed untouched. The row carries its own `bg-card`
 * surface because the sheet page is deliberately light whatever the CRM theme
 * is, and token-coloured buttons need a matching ground to stay readable.
 */
export default function StudioPrintBar({ invoiceId, status, clientEmail, canCredit = false, credited = false, nextReminder = null, overdue = false }: {
  invoiceId: string;
  status: Status;
  clientEmail?: string | null;
  /** Office, and this invoice is issued and not yet credited. */
  canCredit?: boolean;
  /** A creditfactuur already reverses this one: nothing about it changes any more. */
  credited?: boolean;
  /** Which reminder step is next (1-3), or null when none may be sent. */
  nextReminder?: number | null;
  /** Past the due date: a reminder on an invoice that is not needs the office to confirm. */
  overdue?: boolean;
}) {
  const router = useRouter();
  const { t } = usePreviewLanguage();
  const [current, setCurrent] = useState<Status>(status);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [mailing, setMailing] = useState(false);
  const [mailed, setMailed] = useState('');
  const [crediting, setCrediting] = useState(false);

  /* Reverse an issued factuur with a second document; the server refuses a second one. */
  async function makeCredit() {
    if (!confirm('Een creditfactuur maken voor deze factuur? Dit boekt het hele bedrag terug.')) return;
    setCrediting(true); setError('');
    const response = await fetch(`/api/admin/invoices/${invoiceId}/credit`, { method: 'POST' }).catch(() => null);
    const body = await response?.json().catch(() => null);
    if (!response || !response.ok) { setError(body?.error ?? 'Creditfactuur maken mislukt.'); setCrediting(false); return; }
    router.push(`/admin/facturen/${body.id}`);
    router.refresh();
  }

  /* The PDF goes out from the CRM through Resend; a concept becomes "verzonden". */
  async function sendByMail() {
    setMailing(true); setError(''); setMailed('');
    const response = await fetch(`/api/admin/invoices/${invoiceId}/send`, { method: 'POST' }).catch(() => null);
    const body = await response?.json().catch(() => null);
    if (!response || !response.ok) { setError(body?.error ?? 'Versturen mislukt.'); setMailing(false); return; }
    setMailed(`Verstuurd naar ${body?.to ?? clientEmail ?? ''}`);
    if (current === 'concept') setCurrent('verzonden');
    setMailing(false);
    router.refresh();
  }

  /* Betalingsherinnering: stap 1/2/3 bepaalt de server zelf uit wat er al uit is.
     Nog niet vervallen? Dan vraagt de knop om een expliciet "toch sturen". */
  async function remind() {
    const label = reminderLabel(nextReminder ?? 1);
    const ask = overdue
      ? `${label} sturen naar ${clientEmail}?`
      : `Deze factuur is nog niet vervallen. ${label} toch sturen naar ${clientEmail}?`;
    if (!confirm(ask)) return;
    setMailing(true); setError(''); setMailed('');
    const response = await fetch(`/api/admin/invoices/${invoiceId}/remind`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: !overdue }),
    }).catch(() => null);
    const body = await response?.json().catch(() => null);
    if (!response || !response.ok) { setError(body?.error ?? 'Herinnering versturen mislukt.'); setMailing(false); return; }
    setMailed(`${body?.subject ?? label} verstuurd naar ${body?.to ?? clientEmail ?? ''}`);
    setMailing(false);
    router.refresh();
  }

  /* Only a concept can go: a sent or paid factuur carries a number from a
     gap-free sequence and is reversed with a creditfactuur, not removed. */
  async function remove() {
    if (!confirm('Deze conceptfactuur definitief verwijderen?')) return;
    setDeleting(true);
    setError('');

    const response = await fetch(`/api/admin/invoices/${invoiceId}`, { method: 'DELETE' }).catch(() => null);

    if (!response || !response.ok) {
      const body = await response?.json().catch(() => null);
      setError(body?.error ?? 'Verwijderen mislukt.');
      setDeleting(false);
      return;
    }

    router.push('/admin/facturen');
    router.refresh();
  }

  async function changeStatus(next: Status) {
    if (next === current) return;
    setSaving(true);
    setError('');

    const response = await fetch(`/api/admin/invoices/${invoiceId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: next }),
    }).catch(() => null);

    if (!response || !response.ok) {
      const body = await response?.json().catch(() => null);
      setError(body?.error ?? 'Opslaan mislukt.');
      setSaving(false);
      return;
    }

    setCurrent(next);
    setSaving(false);
    router.refresh();
  }

  return (
    <div className={`${styles.bar} kfc-neutral print:hidden`}>
      <div className="bg-card text-card-foreground ring-foreground/10 flex w-full flex-wrap items-center justify-between gap-2 rounded-xl p-2 ring-1">
        <Button variant="ghost" size="sm" asChild>
          <Link href="/admin/facturen"><ArrowLeft data-icon="inline-start" />{t('Facturen')}</Link>
        </Button>

        <div className="flex flex-wrap items-center gap-2">
          {error && <span className="text-destructive text-xs">{error}</span>}
          {mailed && <span className="text-muted-foreground text-xs">{mailed}</span>}
          {credited ? (
            /* Gecrediteerd: de status staat vast, de creditfactuur doet het werk. */
            <span className="text-muted-foreground text-xs">{t('Gecrediteerd')}</span>
          ) : (
            <Select value={current} disabled={saving} onValueChange={(value) => void changeStatus(value as Status)}>
              <SelectTrigger size="sm" className="w-36" aria-label="Status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {(Object.keys(STATUS_LABEL) as Status[]).map((option) => (
                    <SelectItem key={option} value={option}>{t(STATUS_LABEL[option])}</SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          )}
          <Button variant="outline" size="sm" asChild>
            <Link href={`/admin/facturen/${invoiceId}/bewerken`}><Pencil data-icon="inline-start" />{t('Bewerken')}</Link>
          </Button>
          <Button size="sm" onClick={() => window.print()}>
            <Printer data-icon="inline-start" />Afdrukken / Opslaan als PDF
          </Button>
          <Button size="sm" variant="outline" disabled={mailing || !clientEmail} title={clientEmail ? `Stuur de pdf naar ${clientEmail}` : 'Geen e-mailadres op de factuur'} onClick={() => void sendByMail()}>
            <Mail data-icon="inline-start" />{mailing ? 'Versturen…' : 'E-mail sturen'}
          </Button>
          {nextReminder != null && (
            <Button size="sm" variant="outline" disabled={mailing || !clientEmail} title={clientEmail ? `Stuur ${reminderLabel(nextReminder)} naar ${clientEmail}` : 'Geen e-mailadres op de factuur'} onClick={() => void remind()}>
              <BellRing data-icon="inline-start" />{t(reminderLabel(nextReminder))}
            </Button>
          )}
          {canCredit && (
            <Button variant="outline" size="sm" disabled={crediting} title="Draai deze factuur terug met een creditfactuur" onClick={() => void makeCredit()}>
              <Undo2 data-icon="inline-start" />{t(crediting ? 'Creditfactuur maken…' : 'Creditfactuur maken')}
            </Button>
          )}
          {current === 'concept' && (
            <Button
              variant="outline"
              size="sm"
              className="text-destructive hover:text-destructive"
              disabled={deleting}
              title="Alleen een concept kan worden verwijderd"
              onClick={() => void remove()}
            >
              <Trash2 data-icon="inline-start" />{t(deleting ? 'Verwijderen…' : 'Verwijderen')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
