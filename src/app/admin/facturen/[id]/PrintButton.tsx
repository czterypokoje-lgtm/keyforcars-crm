'use client';

import { PreviewText } from '@/app/admin/PreviewLanguage';
import { reminderLabel } from '@/lib/invoiceReminder';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import styles from './invoice.module.css';

type Status = 'concept' | 'verzonden' | 'betaald';

const STATUS_LABEL: Record<Status, string> = {
  concept: 'Concept',
  verzonden: 'Verzonden',
  betaald: 'Betaald',
};

/**
 * The on-screen controls above the sheet: back, status, print.
 *
 * Never rendered on paper — hidden in invoice.module.css's print rule, same
 * as the back link and the print button itself. A status select on the PDF a
 * customer gets would be an interactive element nobody could click.
 */
export default function PrintButton({
  invoiceId,
  status,
  canCredit = false,
  credited = false,
  nextReminder = null,
  overdue = false,
}: {
  invoiceId: string;
  status: Status;
  /** Office, and this invoice is issued and not yet credited. */
  canCredit?: boolean;
  /** A creditfactuur already reverses this one: nothing about it changes any more. */
  credited?: boolean;
  /** Which reminder step is next (1-3), or null when none may be sent. */
  nextReminder?: number | null;
  /** Past the due date; a reminder before that needs an explicit confirmation. */
  overdue?: boolean;
}) {
  const router = useRouter();
  const [current, setCurrent] = useState<Status>(status);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [crediting, setCrediting] = useState(false);
  const [reminding, setReminding] = useState(false);
  const [reminded, setReminded] = useState('');

  /* Betalingsherinnering; de server bepaalt de stap uit wat er al uit is. */
  async function remind() {
    const label = reminderLabel(nextReminder ?? 1);
    if (!confirm(overdue ? `${label} sturen?` : `Deze factuur is nog niet vervallen. ${label} toch sturen?`)) return;
    setReminding(true); setError(''); setReminded('');

    const response = await fetch(`/api/admin/invoices/${invoiceId}/remind`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: !overdue }),
    }).catch(() => null);
    const body = await response?.json().catch(() => null);
    if (!response || !response.ok) {
      setError(body?.error ?? 'Herinnering versturen mislukt.');
      setReminding(false);
      return;
    }

    setReminded(`${body?.subject ?? label} verstuurd naar ${body?.to ?? ''}`);
    setReminding(false);
    router.refresh();
  }

  /* Reverse an issued factuur with a second document; the server refuses a second one. */
  async function makeCredit() {
    if (!confirm('Een creditfactuur maken voor deze factuur? Dit boekt het hele bedrag terug.')) return;
    setCrediting(true);
    setError('');

    const response = await fetch(`/api/admin/invoices/${invoiceId}/credit`, { method: 'POST' }).catch(() => null);
    const body = await response?.json().catch(() => null);
    if (!response || !response.ok) {
      setError(body?.error ?? 'Creditfactuur maken mislukt.');
      setCrediting(false);
      return;
    }

    router.push(`/admin/facturen/${body.id}`);
    router.refresh();
  }

  /*
   * Only a concept without a number can go (since 0154 a concept is numbered
   * when it is issued). A sent or paid factuur carries a number from a
   * gap-free sequence, and a hole in that sequence is the first thing an
   * accountant asks about — those are reversed with a creditfactuur, not
   * removed. The server enforces this too; the button simply does not
   * pretend to offer something that will be refused.
   */
  async function remove() {
    if (!confirm('Deze conceptfactuur definitief verwijderen?')) return;
    setDeleting(true);
    setError('');

    const response = await fetch(`/api/admin/invoices/${invoiceId}`, {
      method: 'DELETE',
    }).catch(() => null);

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
    <div className={styles.bar}>
      <Link href="/admin/facturen" className={styles.back}>
        ← Facturen
      </Link>

      <div className={styles.barRight}>
        {error && <span className={styles.statusError}>{error}</span>}
        {reminded && <span className={styles.statusError} style={{ color: '#4b5563' }}>{reminded}</span>}
        {credited ? (
          /* Gecrediteerd: de status staat vast, de creditfactuur doet het werk. */
          <span className={`${styles.statusSelect} ${styles[`status_${current}`]}`}>
            <PreviewText>{'Gecrediteerd'}</PreviewText>
          </span>
        ) : (
          <select
            className={`${styles.statusSelect} ${styles[`status_${current}`]}`}
            value={current}
            disabled={saving}
            onChange={(e) => changeStatus(e.target.value as Status)}
          >
            {(Object.keys(STATUS_LABEL) as Status[]).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        )}
        <Link href={`/admin/facturen/${invoiceId}/bewerken`} className={styles.editBtn}>
          <PreviewText>{"Bewerken"}</PreviewText>
        </Link>
        <button type="button" className={styles.printBtn} onClick={() => window.print()}>
          Afdrukken / Opslaan als PDF
        </button>
        {nextReminder != null && (
          <button type="button" className={styles.editBtn} onClick={remind} disabled={reminding} title="Stuur een betalingsherinnering met de factuur erbij">
            <PreviewText>{reminding ? 'Versturen…' : reminderLabel(nextReminder)}</PreviewText>
          </button>
        )}
        {canCredit && (
          <button type="button" className={styles.editBtn} onClick={makeCredit} disabled={crediting}>
            <PreviewText>{crediting ? 'Creditfactuur maken…' : 'Creditfactuur maken'}</PreviewText>
          </button>
        )}
        {current === 'concept' && (
          <button
            type="button"
            className={styles.deleteBtn}
            onClick={remove}
            disabled={deleting}
            title="Alleen een concept kan worden verwijderd"
          >
            <PreviewText>{deleting ? 'Verwijderen…' : 'Verwijderen'}</PreviewText>
          </button>
        )}
      </div>
    </div>
  );
}
