'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Bot, MessageCircle, Phone, Send, Sparkles, StickyNote, Timer } from 'lucide-react';
import type { Contact, ContactThread } from '@/lib/inbox/queue';
import { formatWait, whatsappWindowMinutes } from '@/lib/inbox/queue';
import { waLink } from '@/lib/whatsapp';
import { usePreviewLanguage } from '../../PreviewLanguage';
import { REPLY_TEMPLATES, fillTemplate, openPlaceholders } from '../_components/templates';
import { CHANNELS, cx, Menu } from './ui';
import styles from './inbox.module.css';

export type AiMode = ContactThread['aiMode'];
export interface Draft {
  reply: string;
  needsHuman: boolean;
  reason: string;
}

const MODE_SHORT: Record<AiMode, string> = { off: 'uit', draft: 'concept', auto: 'antwoordt zelf' };
const MAX_BODY = 4000;

/** The thread a reply goes to by default: where the customer wrote last, if it can be answered. */
export function defaultThread(c: Contact): ContactThread | null {
  const answerable = c.threads.filter((t) => t.canReply);
  if (!answerable.length) return null;
  return [...answerable].sort((a, b) => Date.parse(b.lastInboundAt ?? b.lastMessageAt) - Date.parse(a.lastInboundAt ?? a.lastMessageAt))[0];
}

interface Props {
  contact: Contact;
  now: number;
  /** Why the assistant wants a person to read its open draft, per thread id. */
  draftReasons: Record<string, string>;
  mode: 'reply' | 'note';
  onMode: (m: 'reply' | 'note') => void;
  onSend: (threadId: string, text: string) => Promise<string | null>;
  onNote: (text: string) => Promise<string | null>;
  onDraft: (threadId: string) => Promise<Draft | string>;
  onAiMode: (threadId: string, mode: AiMode) => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}

export function Composer({ contact: c, now, draftReasons, mode, onMode, onSend, onNote, onDraft, onAiMode, inputRef }: Props) {
  const { t } = usePreviewLanguage();
  const [threadId, setThreadId] = useState<string | null>(() => defaultThread(c)?.id ?? null);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<null | 'send' | 'draft'>(null);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Draft | null>(null);
  const [pick, setPick] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  const answerable = c.threads.filter((x) => x.canReply);
  const thread = answerable.find((x) => x.id === threadId) ?? defaultThread(c);
  const value = mode === 'note' ? note : text;
  const setValue = mode === 'note' ? setNote : setText;

  /* Grow with the text up to the CSS max-height, so a long reply is read without scrolling a two-line box. */
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [value, mode, inputRef]);

  const windowLeft = thread?.canReply === 'whatsapp' ? whatsappWindowMinutes(thread.lastInboundAt, now) : null;
  const shut = windowLeft === 0;
  const draft = fresh ?? (thread?.draft ? { reply: thread.draft, needsHuman: Boolean(draftReasons[thread.id]), reason: draftReasons[thread.id] ?? '' } : null);

  /* "/" at the start of an empty reply opens the ready replies; what follows filters them. */
  const slash = mode === 'reply' && text.startsWith('/') && !text.includes('\n') ? text.slice(1).toLowerCase() : null;
  const snippets = useMemo(
    () => (slash === null ? [] : REPLY_TEMPLATES.filter((s) => !slash || s.label.toLowerCase().includes(slash) || s.text.toLowerCase().includes(slash)).slice(0, 8)),
    [slash]
  );
  const applySnippet = (id: string) => {
    const tpl = REPLY_TEMPLATES.find((s) => s.id === id);
    if (!tpl) return;
    setText(fillTemplate(tpl.text, { name: c.lead?.name ?? (c.name === c.phone || c.name === c.email ? null : c.name), car: c.lead?.car ?? null, date: c.job?.date ?? null, slot: c.job?.slot ?? null }));
    setError(null);
    setPick(0);
    inputRef.current?.focus();
  };

  const submit = async () => {
    if (busy) return;
    const body = value.trim();
    if (!body) return;
    if (body.length > MAX_BODY) return setError(t(`Bericht is te lang (max ${MAX_BODY} tekens)`));
    if (mode === 'note') {
      setBusy('send');
      const failed = await onNote(body);
      setBusy(null);
      if (failed) return setError(failed);
      setNote('');
      setError(null);
      return;
    }
    if (!thread || shut) return;
    /* A template's [prijs] or [link] is for a person to fill in; nothing leaves with one still in it. */
    const open = openPlaceholders(body);
    if (open.length) return setError(`${t('Vul eerst in')}: ${open.join(', ')}`);
    setBusy('send');
    const failed = await onSend(thread.id, body);
    setBusy(null);
    if (failed) return setError(failed);
    setText('');
    setFresh(null);
    setError(null);
  };

  const makeDraft = async () => {
    if (!thread || busy) return;
    setBusy('draft');
    setError(null);
    const result = await onDraft(thread.id);
    setBusy(null);
    if (typeof result === 'string') return setError(result);
    if (!result.reply) return setError(result.reason || t('De assistent stelt geen antwoord voor.'));
    setFresh(result);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (snippets.length && slash !== null) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : snippets.length - 1)) % snippets.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        applySnippet(snippets[Math.min(pick, snippets.length - 1)].id);
        return;
      }
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submit();
    } else if (e.key === 'Escape') {
      e.currentTarget.blur();
    }
  };

  const wa = c.phone ? waLink(c.phone, text.startsWith('/') ? '' : text) : null;
  const via = thread ? CHANNELS[thread.channel === 'form' ? 'email' : thread.channel] : null;

  return (
    <div className={styles.composer} data-mode={mode}>
      <div className={styles.ctabs}>
        <button type="button" className={styles.ctab} aria-pressed={mode === 'reply'} onClick={() => onMode('reply')}>
          {t('Antwoord')}
        </button>
        <button type="button" className={styles.ctab} aria-pressed={mode === 'note'} onClick={() => onMode('note')}>
          <StickyNote size={13} />
          {t('Interne notitie')}
        </button>
        {mode === 'reply' && thread && (
          <Menu
            label={t('Assistent')}
            trigger={
              <button type="button" className={cx(styles.pill, styles.ai, styles.aipill)}>
                <Bot size={14} />
                <span className={styles.lbl}>{t('Assistent')}:</span> {t(MODE_SHORT[thread.aiMode])}
              </button>
            }
            items={[
              { label: t('Uit'), hint: t('De assistent schrijft niets in dit gesprek.'), onSelect: () => onAiMode(thread.id, 'off') },
              { label: t('Concept'), hint: t('Stelt een antwoord voor; jij leest na en verstuurt.'), onSelect: () => onAiMode(thread.id, 'draft') },
              { label: t('Antwoordt zelf'), hint: t('Verstuurt zelf, tot een collega het overneemt.'), onSelect: () => onAiMode(thread.id, 'auto') },
            ]}
          />
        )}
      </div>

      {mode === 'reply' && !thread && (
        <div className={styles.shutbox}>
          {t('Dit gesprek kan hier niet beantwoord worden: er is geen WhatsApp-gesprek of e-mailadres van deze klant.')}
          <div className={styles.dacts}>
            {c.phone && <a className={styles.sbtn} href={`tel:${c.phone}`}><Phone size={13} /> {t('Bel')} {c.phone}</a>}
            {wa && <a className={styles.sbtn} href={wa} target="_blank" rel="noopener noreferrer"><MessageCircle size={13} /> {t('Open WhatsApp')}</a>}
          </div>
        </div>
      )}

      {mode === 'reply' && thread && shut && (
        <div className={styles.shutbox}>
          {t('WhatsApp laat een vrij antwoord toe tot 24 uur na het laatste bericht van de klant. Dat venster is dicht.')}
          <div className={styles.dacts}>
            {c.phone && <a className={styles.sbtn} href={`tel:${c.phone}`}><Phone size={13} /> {t('Bel de klant')}</a>}
            {wa && <a className={styles.sbtn} href={wa} target="_blank" rel="noopener noreferrer"><MessageCircle size={13} /> {t('Open in WhatsApp')}</a>}
            {answerable.filter((x) => x.id !== thread.id).map((x) => (
              <button key={x.id} type="button" className={styles.sbtn} onClick={() => setThreadId(x.id)}>
                {t('Antwoord per')} {CHANNELS[x.canReply === 'email' ? 'email' : 'whatsapp'].label}
              </button>
            ))}
          </div>
        </div>
      )}

      {mode === 'reply' && thread && !shut && draft && draft.reply !== text && (
        <div className={styles.draft}>
          <small><Sparkles size={13} /> {t('Concept van de assistent')}</small>
          <p>{draft.reply}</p>
          {draft.reason && <span className={styles.why}>{draft.needsHuman ? `${t('Lees na')}: ` : ''}{draft.reason}</span>}
          <div className={styles.dacts}>
            <button type="button" className={cx(styles.sbtn, styles.pri)} onClick={() => { setText(draft.reply); setError(null); inputRef.current?.focus(); }}>
              {t('Gebruik concept')}
            </button>
            <button type="button" className={styles.sbtn} disabled={busy === 'draft'} onClick={makeDraft}>
              {busy === 'draft' ? t('Bezig…') : t('Nieuw concept')}
            </button>
          </div>
        </div>
      )}

      {snippets.length > 0 && (
        <div className={styles.snippets} role="listbox" aria-label={t('Sjablonen')}>
          {snippets.map((s, i) => (
            <button key={s.id} type="button" role="option" aria-selected={i === Math.min(pick, snippets.length - 1)} onMouseDown={(e) => e.preventDefault()} onClick={() => applySnippet(s.id)}>
              {s.label}
              <small>{s.text}</small>
            </button>
          ))}
        </div>
      )}

      {(mode === 'note' || (thread && !shut)) && (
        <div className={styles.box} ref={box}>
          <textarea
            ref={inputRef}
            rows={2}
            value={value}
            maxLength={MAX_BODY + 200}
            aria-label={mode === 'note' ? t('Interne notitie') : t('Antwoord aan de klant')}
            placeholder={mode === 'note' ? t('Alleen voor collega’s. De klant ziet dit niet.') : `${t('Antwoord via')} ${via?.label ?? ''}. ${t('Typ / voor een sjabloon.')}`}
            onChange={(e) => { setValue(e.target.value); setError(null); setPick(0); }}
            onKeyDown={onKeyDown}
          />
          <div className={styles.cbar}>
            {mode === 'reply' && answerable.length > 1 && thread && (
              <Menu
                align="start"
                label={t('Kanaal')}
                trigger={
                  <button type="button" className={styles.pill}>
                    {via && <via.Icon size={13} />}
                    {via?.label}
                  </button>
                }
                items={answerable.map((x) => ({
                  label: `${x.id === thread.id ? '● ' : ''}${CHANNELS[x.canReply === 'email' ? 'email' : 'whatsapp'].label}`,
                  hint: x.subject ?? (x.channel === 'form' ? t('Antwoord op het formulier, per e-mail') : undefined),
                  onSelect: () => setThreadId(x.id),
                }))}
              />
            )}
            {mode === 'reply' && thread && (
              <>
                <Menu
                  align="start"
                  label={t('Sjablonen')}
                  trigger={<button type="button" className={styles.pill}>/ <span className={styles.lbl}>{t('Sjabloon')}</span></button>}
                  items={REPLY_TEMPLATES.map((s) => ({ label: s.label, onSelect: () => applySnippet(s.id) }))}
                />
                {!draft && (
                  <button type="button" className={cx(styles.pill, styles.ai)} disabled={busy === 'draft'} onClick={makeDraft}>
                    <Sparkles size={13} />
                    <span className={styles.lbl}>{busy === 'draft' ? t('Bezig…') : t('Concept')}</span>
                  </button>
                )}
              </>
            )}
            <button type="button" className={styles.send} disabled={!value.trim() || busy === 'send' || snippets.length > 0} onClick={() => void submit()}>
              {mode === 'note' ? <StickyNote size={14} /> : <Send size={14} />}
              {busy === 'send' ? t('Bezig…') : mode === 'note' ? t('Notitie opslaan') : t('Verstuur')}
            </button>
          </div>
        </div>
      )}

      <div className={styles.cfoot}>
        {error && <span className={styles.cerr} role="alert">{error}</span>}
        {mode === 'reply' && windowLeft !== null && windowLeft > 0 && (
          <span className={cx(styles.win, windowLeft < 120 && styles.shut)}>
            <Timer size={12} />
            {t('WhatsApp-venster')}: {t('nog')} {formatWait(windowLeft)}
          </span>
        )}
      </div>
    </div>
  );
}
