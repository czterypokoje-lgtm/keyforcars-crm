'use client';

import { useCallback, useEffect, useState } from 'react';
import { ClipboardCheck } from 'lucide-react';
import { binLabel } from '@/lib/kfcBinAddress';
import { usePreviewLanguage } from '../PreviewLanguage';
import styles from './keyforcars.module.css';

/**
 * "Te tellen na ontvangst": the drawers that got goods today and still have to
 * be counted once (migration 0159). One tap opens the continuous count on that
 * drawer; the count itself takes the row off the list, so nothing is ticked
 * off here by hand.
 *
 * Shape of a row as /api/admin/stock/pending-counts returns it (the server type
 * lives in kfcPendingCounts.ts, which is server-only).
 */
interface Row {
  id: string;
  shelf: string;
  box: string;
  article_code: string | null;
  article_name: string | null;
  receipts: number;
  last_receipt_at: string;
}

const api = '/api/admin/stock/pending-counts';

/** "2 u", "35 min", "3 d" since the last receipt. */
function since(iso: string): [number, string] {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (minutes < 60) return [minutes, 'min'];
  if (minutes < 60 * 24) return [Math.round(minutes / 60), 'u'];
  return [Math.round(minutes / (60 * 24)), 'd'];
}

export default function PendingCounts({ reload, canSkip, onCount }: {
  /** Bumped after a count is saved, so the counted drawer disappears. */
  reload: number;
  /** The office may take a drawer off the list without counting it, with a reason. */
  canSkip: boolean;
  onCount: (shelf: string, box: string) => void;
}) {
  const { t } = usePreviewLanguage();
  const [rows, setRows] = useState<Row[]>();
  const [broken, setBroken] = useState(false);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');

  const load = useCallback((signal?: AbortSignal) => fetch(api, { signal })
    .then(async (response) => {
      if (response.ok) {
        const body = await response.json() as { rows?: Row[] };
        setRows(body.rows ?? []);
        setBroken(false);
      } else {
        // 500: the table is missing, say so. 401/403/404: not for this person or
        // not this install -- then there is nothing to show at all.
        setRows(response.status >= 500 ? [] : undefined);
        setBroken(response.status >= 500);
      }
    })
    .catch(() => undefined), []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, reload]);

  async function skip(row: Row) {
    const note = window.prompt(`${t('Waarom wordt bak')} ${binLabel(row.shelf, row.box)} ${t('niet geteld?')}`)?.trim();
    if (!note || note.length < 3) return;
    setBusy(row.id);
    setProblem('');
    try {
      const response = await fetch(api, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id, action: 'skip', note }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        setProblem(body.error || 'Opslaan is mislukt.');
      }
    } catch {
      setProblem('Opslaan is mislukt.');
    } finally {
      setBusy('');
      await load();
    }
  }

  if (!rows) return null;

  return (
    <section id="te-tellen-na-ontvangst" className={styles.panel} aria-label={t('Te tellen na ontvangst')}>
      <h2><ClipboardCheck size={16} aria-hidden="true" /> {t('Te tellen na ontvangst')} ({rows.length})</h2>
      {broken
        ? <p className={styles.muted}>{t('Te tellen na ontvangst werkt nog niet. Voer supabase/migrations/0159_kfc_pending_counts.sql uit.')}</p>
        : !rows.length && <p className={styles.muted}>{t('Niets te tellen.')}</p>}
      {problem && <p className={styles.notice} role="alert">{t(problem)}</p>}
      <ul className={styles.list}>
        {rows.map((row) => {
          const [value, unit] = since(row.last_receipt_at);
          return <li key={row.id}>
            <span className={styles.article}>
              <strong>{binLabel(row.shelf, row.box)}</strong>
              <small>
                {row.article_name || row.article_code || t('onbekend artikel')}
                {row.receipts > 1 ? ` · ${row.receipts}× ${t('ontvangen')}` : ''}
                {' · '}{t('ontvangen')} {value} {t(unit)} {t('geleden')}
              </small>
            </span>
            <button type="button" className={styles.primary} onClick={() => onCount(row.shelf, row.box)}>{t('Tellen')}</button>
            {canSkip && <button type="button" className={styles.secondary} disabled={busy === row.id} onClick={() => void skip(row)}>{t('Overslaan')}</button>}
          </li>;
        })}
      </ul>
    </section>
  );
}
