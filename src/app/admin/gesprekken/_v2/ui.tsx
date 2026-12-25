'use client';

import type { ReactNode } from 'react';
import { DropdownMenu } from 'radix-ui';
import { Bot, FileText, Globe, Mail, MessageCircle, MessageSquare, Phone, type LucideIcon } from 'lucide-react';
import type { Channel } from '@/lib/inbox/queue';
import { formatWait, waitLevel } from '@/lib/inbox/queue';
import { getBrandLogo } from '@/lib/brandLogos';
import styles from './inbox.module.css';

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');

export const CHANNELS: Record<Channel, { label: string; Icon: LucideIcon; tone: string; tag: string }> = {
  whatsapp: { label: 'WhatsApp', Icon: MessageCircle, tone: styles['ch-wa'], tag: styles['cht-wa'] },
  email: { label: 'E-mail', Icon: Mail, tone: styles['ch-mail'], tag: styles['cht-mail'] },
  phone: { label: 'Telefoon', Icon: Phone, tone: styles['ch-tel'], tag: styles['cht-tel'] },
  form: { label: 'Formulier', Icon: FileText, tone: styles['ch-form'], tag: styles['cht-form'] },
  webchat: { label: 'Website chatbot', Icon: Bot, tone: styles['ch-form'], tag: styles['cht-form'] },
  wabot: { label: 'WhatsApp chatbot', Icon: Bot, tone: styles['ch-wa'], tag: styles['cht-wa'] },
  sms: { label: 'SMS', Icon: MessageSquare, tone: styles['ch-tel'], tag: styles['cht-tel'] },
  other: { label: 'Overig', Icon: Globe, tone: styles['ch-tel'], tag: styles['cht-tel'] },
};

/** The channel by name and colour: where this conversation or message came from. */
export function ChannelTag({ channel }: { channel: Channel }) {
  const ch = CHANNELS[channel];
  return (
    <span className={cx(styles.cht, ch.tag)}>
      <ch.Icon size={11} strokeWidth={2.4} />
      {ch.label}
    </span>
  );
}

export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  /* A bare number: its last two digits tell two strangers apart better than "+3". */
  if (/^\d+$/.test(words.join(''))) return words.join('').slice(-2);
  return ((words[0][0] ?? '') + (words.length > 1 ? words[words.length - 1][0] ?? '' : '')).toUpperCase();
}

export function Avatar({ name, channel }: { name: string; channel?: Channel }) {
  const ch = channel ? CHANNELS[channel] : null;
  return (
    <span className={styles.av} aria-hidden="true">
      {initials(name)}
      {ch && (
        <span className={cx(styles.chb, ch.tone)}>
          <ch.Icon size={10} strokeWidth={2.5} />
        </span>
      )}
    </span>
  );
}

export function WaitPill({ minutes, label }: { minutes: number; label: string }) {
  const level = waitLevel(minutes);
  return (
    <span className={cx(styles.wait, level !== 'ok' && styles[level])} title={label}>
      <span className={styles.sr}>{label} </span>
      {formatWait(minutes)}
    </span>
  );
}

/** Which car this is about: the maker's logo when we have one, then make, model and year. */
export function Car({ brand, label, plate }: { brand: string | null; label: string | null; plate?: string | null }) {
  const logo = getBrandLogo(brand);
  if (!label && !plate) return null;
  return (
    <span className={styles.car}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {logo && <img src={logo} alt="" loading="lazy" />}
      {plate && <Plate value={plate} />}
      {label && <span>{label}</span>}
    </span>
  );
}

/** A Dutch licence plate, drawn as one so it is recognised before it is read. */
export function Plate({ value }: { value: string }) {
  return (
    <span className={styles.plate}>
      <i />
      <b>{value.toUpperCase()}</b>
    </span>
  );
}

export interface MenuItem {
  label: string;
  hint?: string;
  onSelect: () => void;
  disabled?: boolean;
}

/**
 * A menu on a button. Radix does the focus, arrow keys and Escape; the content
 * is portalled to <body>, outside the screen's own box, so it carries the
 * tokens class itself.
 */
export function Menu({ trigger, items, label, align = 'end' }: { trigger: ReactNode; items: (MenuItem | 'sep' | { heading: string })[]; label?: string; align?: 'start' | 'end' }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={cx(styles.tokens, styles.menu)} align={align} sideOffset={6} collisionPadding={8} aria-label={label}>
          {items.map((item, i) =>
            item === 'sep' ? (
              <DropdownMenu.Separator key={i} className={styles.menusep} />
            ) : 'heading' in item ? (
              <DropdownMenu.Label key={i} className={styles.menulabel}>{item.heading}</DropdownMenu.Label>
            ) : (
              <DropdownMenu.Item key={i} disabled={item.disabled} onSelect={item.onSelect}>
                {item.label}
                {item.hint && <small>{item.hint}</small>}
              </DropdownMenu.Item>
            )
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const AMS = 'Europe/Amsterdam';
export const clock = (iso: string) => new Date(iso).toLocaleTimeString('nl-NL', { timeZone: AMS, hour: '2-digit', minute: '2-digit' });
const dayKey = (t: number | string) => new Date(t).toLocaleDateString('nl-NL', { timeZone: AMS });

/** "Vandaag", "Gisteren", or a date: the separators in a timeline. */
export function dayLabel(iso: string, now: number): string {
  const key = dayKey(iso);
  if (key === dayKey(now)) return 'Vandaag';
  if (key === dayKey(now - 86_400_000)) return 'Gisteren';
  return new Date(iso).toLocaleDateString('nl-NL', { timeZone: AMS, weekday: 'short', day: 'numeric', month: 'short' });
}

/** A moment for a list row: the time today, the weekday this week, else the date. */
export function shortWhen(iso: string, now: number): string {
  const age = now - Date.parse(iso);
  if (dayKey(iso) === dayKey(now)) return clock(iso);
  if (age < 6 * 86_400_000) return new Date(iso).toLocaleDateString('nl-NL', { timeZone: AMS, weekday: 'short' });
  return new Date(iso).toLocaleDateString('nl-NL', { timeZone: AMS, day: 'numeric', month: 'short' });
}

/** A moment still to come or just passed: "vandaag 14:00", "morgen 09:00", "ma 28 dec 09:00". */
export function whenLabel(iso: string, now: number): string {
  const key = dayKey(iso);
  const time = clock(iso);
  if (key === dayKey(now)) return `vandaag ${time}`;
  if (key === dayKey(now + 86_400_000)) return `morgen ${time}`;
  if (key === dayKey(now - 86_400_000)) return `gisteren ${time}`;
  return `${new Date(iso).toLocaleDateString('nl-NL', { timeZone: AMS, weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
}

export function duration(secs: number | null): string | null {
  if (!secs) return null;
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
}
