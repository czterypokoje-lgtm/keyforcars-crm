'use client';

import { useState } from 'react';
import Link from 'next/link';
import { CalendarPlus, ExternalLink, Mail, MessageCircle, Phone, Plus, Wrench, X } from 'lucide-react';
import type { Contact } from '@/lib/inbox/queue';
import { euro, moveTo, parseAmount, STAGES, stageLabel, stageOf, type Stage } from '@/lib/leadPipeline';
import type { Staff } from '@/lib/inbox/queueData';
import { waLink } from '@/lib/whatsapp';
import { usePreviewLanguage } from '../../PreviewLanguage';
import { sourceLabel } from '../../leads/_components/labels';
import { Avatar, Car, ChannelTag, cx, Menu, Plate, whenLabel } from './ui';
import styles from './inbox.module.css';

const JOB_STATUS: Record<string, string> = { gepland: 'Gepland', onderweg: 'Onderweg', bezig: 'Bezig', afgerond: 'Afgerond', geannuleerd: 'Geannuleerd' };
const OPEN_STAGES = STAGES.filter((s) => s.id !== 'verloren');

interface Props {
  contact: Contact;
  now: number;
  me: string;
  staff: Staff[];
  canPlan: boolean;
  onClose: () => void;
  onAssign: (c: Contact, userId: string | null) => void;
  /** Resolves to an error text, or null when saved. */
  onStatus: (c: Contact, status: 'new' | 'qualified' | 'contacted' | 'rejected' | 'sold', salePrice?: number) => Promise<string | null>;
  onTask: (c: Contact, description: string, dueAt: string) => Promise<string | null>;
  onTaskDone: (c: Contact) => void;
  onToast: (text: string) => void;
}

/** Local wall time for <input type="datetime-local">, from an instant. */
const toLocalInput = (ms: number) => {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function ContextPanel({ contact: c, now, me, staff, canPlan, onClose, onAssign, onStatus, onTask, onTaskDone, onToast }: Props) {
  const { t } = usePreviewLanguage();
  const [selling, setSelling] = useState(false);
  const [amount, setAmount] = useState('');
  const [editing, setEditing] = useState(false);
  const [taskText, setTaskText] = useState('');
  const [taskDue, setTaskDue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const lead = c.lead;
  const stage = lead ? stageOf(lead.status, Boolean(c.job)) : null;
  const stageIndex = stage ? OPEN_STAGES.findIndex((s) => s.id === stage) : -1;
  const owner = c.assignedTo ? (c.assignedTo === me ? t('Jij') : staff.find((s) => s.id === c.assignedTo)?.name ?? t('Collega')) : t('Niemand');
  const wa = c.phone ? waLink(c.phone, '') : null;
  const leadHref = `/admin/leads/lijst?q=${encodeURIComponent(c.phone ?? c.email ?? lead?.name ?? '')}&dagen=all`;

  const pickStage = async (to: Stage) => {
    if (!lead || !stage || busy) return;
    setError(null);
    const move = moveTo(stage, to, Boolean(c.job), canPlan);
    if (move.kind === 'none') return;
    if (move.kind === 'refuse') return onToast(t(move.why));
    if (move.kind === 'plan') return onToast(t('Plan een klus in om deze lead op Ingepland te zetten.'));
    if (move.kind === 'sold') {
      setAmount(lead.quotedPrice ? String(lead.quotedPrice).replace('.', ',') : '');
      setSelling(true);
      return;
    }
    setBusy(true);
    const failed = await onStatus(c, move.status);
    setBusy(false);
    if (failed) setError(failed);
  };

  const sell = async () => {
    const price = parseAmount(amount);
    if (price === null) return setError(t('Vul het bedrag in dat de klant betaalt, bijvoorbeeld 289 of 289,50.'));
    setBusy(true);
    const failed = await onStatus(c, 'sold', price);
    setBusy(false);
    if (failed) return setError(failed);
    setSelling(false);
    setError(null);
  };

  const startTask = () => {
    setTaskText(c.task?.description ?? '');
    setTaskDue(toLocalInput(c.task ? Date.parse(c.task.dueAt) : Date.now() + 3_600_000));
    setEditing(true);
    setError(null);
  };
  const saveTask = async () => {
    const due = Date.parse(taskDue);
    if (!taskText.trim()) return setError(t('Beschrijf de volgende stap.'));
    if (Number.isNaN(due)) return setError(t('Kies een moment.'));
    setBusy(true);
    const failed = await onTask(c, taskText.trim(), new Date(due).toISOString());
    setBusy(false);
    if (failed) return setError(failed);
    setEditing(false);
    setError(null);
  };

  return (
    <aside className={styles.ctx} aria-label={t('Klantgegevens')}>
      <div className={styles.ctxh}>
        <Avatar name={c.name} />
        <div style={{ minWidth: 0 }}>
          <b>{c.name}</b>
          <span>{[c.phone, c.email].filter(Boolean).join(' · ') || t('Geen contactgegevens')}</span>
        </div>
        <button type="button" className={cx(styles.iconbtn, styles.x)} aria-label={t('Sluiten')} onClick={onClose}>
          <X size={18} />
        </button>
      </div>
      <div className={styles.stgb}>
        {c.phone && <a className={styles.pill} href={`tel:${c.phone}`}><Phone size={13} /> {t('Bel')}</a>}
        {wa && <a className={styles.pill} href={wa} target="_blank" rel="noopener noreferrer"><MessageCircle size={13} /> WhatsApp</a>}
        {c.email && <a className={styles.pill} href={`mailto:${c.email}`}><Mail size={13} /> {t('E-mail')}</a>}
      </div>

      <div className={styles.blk}>
        <h3>{t('Lead')}</h3>
        {!lead ? (
          <>
            <span className={styles.hint}>{t('Er is geen lead bij dit nummer of adres. Een lead ontstaat via het formulier, de assistent of het leadsscherm.')}</span>
            <Link className={styles.wide} href={leadHref}><ExternalLink size={14} /> {t('Zoek in leads')}</Link>
          </>
        ) : (
          <>
            {stage && stage !== 'verloren' ? (
              <>
                <div className={styles.stages} style={{ ['--steps' as string]: OPEN_STAGES.length }}>
                  {OPEN_STAGES.map((s, i) => (
                    <button key={s.id} type="button" className={cx(styles.stg, i <= stageIndex && styles.done)} aria-label={`${t('Zet op')} ${t(s.label)}`} aria-current={s.id === stage ? 'step' : undefined} title={t(s.label)} disabled={busy} onClick={() => void pickStage(s.id)} />
                  ))}
                </div>
                <div className={styles.stgl}>
                  <b>{t(stageLabel(stage))}</b>
                  <span>{stage === 'verkocht' && lead.salePrice ? euro(lead.salePrice) : `${stageIndex + 1} / ${OPEN_STAGES.length}`}</span>
                </div>
              </>
            ) : (
              <div className={styles.stgl}>
                <b>{stage === 'verloren' ? t('Verloren') : t('Geen verkooplead')}</b>
                <span>{lead.status}</span>
              </div>
            )}
            {stage && stage !== 'verkocht' && !selling && (
              <div className={styles.stgb}>
                {stage !== 'verloren' && OPEN_STAGES.filter((s) => s.id !== stage && s.id !== 'ingepland').map((s) => (
                  <button key={s.id} type="button" className={styles.sbtn} disabled={busy} onClick={() => void pickStage(s.id)}>{t(s.label)}</button>
                ))}
                {stage === 'verloren' ? (
                  <button type="button" className={styles.sbtn} disabled={busy} onClick={() => void pickStage('offerte')}>{t('Weer oppakken')}</button>
                ) : (
                  <button type="button" className={styles.sbtn} disabled={busy} onClick={() => void pickStage('verloren')}>{t('Verloren')}</button>
                )}
              </div>
            )}
            {selling && (
              <div className={styles.fieldcol}>
                <label htmlFor="v2-sale">{t('Verkocht voor (incl. btw, in euro)')}</label>
                <div className={styles.inline}>
                  <input id="v2-sale" inputMode="decimal" autoFocus value={amount} placeholder="289,00" style={{ width: 110 }} onChange={(e) => setAmount(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void sell(); if (e.key === 'Escape') setSelling(false); }} />
                  <button type="button" className={cx(styles.sbtn, styles.pri)} disabled={busy} onClick={() => void sell()}>{t('Opslaan')}</button>
                  <button type="button" className={styles.sbtn} onClick={() => { setSelling(false); setError(null); }}>{t('Annuleer')}</button>
                </div>
                <span className={styles.hint}>{t('Dit bedrag gaat als conversiewaarde naar Google Ads.')}</span>
              </div>
            )}
            <dl style={{ display: 'grid', gap: 6, margin: 0 }}>
              {lead.car && <div className={styles.f}><dt>{t('Auto')}</dt><dd className={styles.v}><Car brand={lead.brand} label={lead.car} /></dd></div>}
              {lead.kenteken && <div className={styles.f}><dt>{t('Kenteken')}</dt><dd className={styles.v}><Plate value={lead.kenteken} /></dd></div>}
              {lead.service && <div className={styles.f}><dt>{t('Dienst')}</dt><dd className={styles.v}>{lead.service}</dd></div>}
              {lead.postcode && <div className={styles.f}><dt>{t('Postcode')}</dt><dd className={styles.v}>{lead.postcode}</dd></div>}
              {lead.quotedPrice ? <div className={styles.f}><dt>{t('Offerte')}</dt><dd className={styles.v}>{euro(lead.quotedPrice)}</dd></div> : null}
            </dl>
            <Link className={styles.link} href={leadHref}>{t('Open lead')}</Link>
          </>
        )}
      </div>

      {lead && (
        <div className={styles.blk}>
          <h3>{t('Volgende stap')}</h3>
          {c.task && !editing && (
            <label className={cx(styles.task, Date.parse(c.task.dueAt) <= now && styles.due)}>
              <input type="checkbox" onChange={() => onTaskDone(c)} aria-label={t('Volgende stap afvinken')} />
              <span>
                {c.task.description}
                <small>{whenLabel(c.task.dueAt, now)}{Date.parse(c.task.dueAt) <= now ? ` · ${t('te laat')}` : ''}</small>
              </span>
            </label>
          )}
          {editing ? (
            <div className={styles.fieldcol}>
              <label htmlFor="v2-task">{t('Wat moet er gebeuren?')}</label>
              <input id="v2-task" className={styles.field} autoFocus maxLength={300} value={taskText} placeholder={t('Bijv. prijs bevestigen en terugbellen')} onChange={(e) => setTaskText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void saveTask(); if (e.key === 'Escape') setEditing(false); }} />
              <label htmlFor="v2-due">{t('Wanneer?')}</label>
              <input id="v2-due" className={styles.field} type="datetime-local" value={taskDue} onChange={(e) => setTaskDue(e.target.value)} />
              <div className={styles.inline}>
                <button type="button" className={cx(styles.sbtn, styles.pri)} disabled={busy} onClick={() => void saveTask()}>{t('Opslaan')}</button>
                <button type="button" className={styles.sbtn} onClick={() => { setEditing(false); setError(null); }}>{t('Annuleer')}</button>
              </div>
            </div>
          ) : (
            <button type="button" className={styles.wide} onClick={startTask}>
              <Plus size={14} /> {c.task ? t('Wijzig volgende stap') : t('Volgende stap plannen')}
            </button>
          )}
        </div>
      )}

      {error && <span className={styles.err} role="alert">{error}</span>}

      {canPlan && (
        <div className={styles.blk}>
          <h3>{t('Klus')}</h3>
          {c.job ? (
            <Link className={styles.task} href={`/admin/jobs/${c.job.id}`}>
              <Wrench size={15} style={{ marginTop: 2 }} />
              <span>
                {[c.job.date ? new Date(`${c.job.date}T12:00:00`).toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short' }) : null, c.job.slot].filter(Boolean).join(' · ') || t('Nog geen datum')}
                <small>{[c.job.service, c.job.city, c.job.status ? t(JOB_STATUS[c.job.status] ?? c.job.status) : null].filter(Boolean).join(' · ')}</small>
              </span>
            </Link>
          ) : (
            <Link className={styles.wide} href={lead ? `/admin/jobs/nieuw?lead=${encodeURIComponent(lead.id)}` : '/admin/jobs/nieuw'}>
              <CalendarPlus size={14} /> {t('Klus inplannen')}
            </Link>
          )}
        </div>
      )}

      <div className={styles.blk}>
        <h3>{t('Gesprek')}</h3>
        <div className={styles.f}>
          <span className={styles.k}>{t('Eigenaar')}</span>
          <Menu
            align="start"
            label={t('Toewijzen')}
            trigger={<button type="button" className={styles.link}>{owner}</button>}
            items={[
              { label: t('Aan mij'), onSelect: () => onAssign(c, me), disabled: c.assignedTo === me },
              ...staff.filter((s) => s.id !== me).map((s) => ({ label: s.name, hint: s.email, onSelect: () => onAssign(c, s.id), disabled: c.assignedTo === s.id })),
              'sep' as const,
              { label: t('Niemand'), onSelect: () => onAssign(c, null), disabled: !c.assignedTo },
            ]}
          />
        </div>
        <div className={styles.f}>
          <span className={styles.k}>{t('Kanalen')}</span>
          <span className={styles.stgb}>
            {c.channels.map((ch) => (
              <ChannelTag key={ch} channel={ch} />
            ))}
          </span>
        </div>
        {lead && (
          <div className={styles.f}>
            <span className={styles.k}>{t('Bron')}</span>
            <span className={styles.v}>
              {t(sourceLabel(lead.source))}
              {lead.viaAds ? ` · ${t('via Google Ads')}` : ''}
            </span>
          </div>
        )}
      </div>
    </aside>
  );
}
