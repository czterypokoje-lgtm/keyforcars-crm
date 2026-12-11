'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { ArrowUp, MessageCircle, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardFooter, CardHeader } from '@/components/ui/card';
import { usePreviewLanguage } from './PreviewLanguage';
import { staffChatContext } from './staffChatContext';

type Proposal = { id: string; kind: string; title: string; summary: string; danger: boolean; href?: string };
type Message = { side: 'staff' | 'bot'; text: string; href?: string; lang: 'en' | 'nl'; proposals?: Proposal[]; sources?: string[] };
// A proposal leaves the thread as soon as it runs or is cancelled, so a second click cannot happen.
type ProposalState = 'running' | 'gone';

const proposalsOf = (value: unknown): Proposal[] | undefined => {
  const list = (Array.isArray(value) ? value : []).filter((item): item is Proposal =>
    !!item && typeof item.id === 'string' && typeof item.title === 'string' && typeof item.summary === 'string');
  return list.length > 0 ? list : undefined;
};
const stringsOf = (value: unknown) => {
  const list = (Array.isArray(value) ? value : []).filter((item): item is string => typeof item === 'string' && item.length > 0);
  return list.length > 0 ? list : undefined;
};
const openInCrm = (href?: string) => href?.startsWith('/admin/') ? href : undefined;

// Light formatting only: line breaks, "- " bullets and **bold**. No markdown library.
function Formatted({ text }: { text: string }) {
  const lines = text.split('\n').map((line) => line.trimEnd()).filter((line, index, all) => line !== '' || (index > 0 && all[index - 1] !== ''));
  return <div className="grid gap-1">
    {lines.map((line, index) => {
      const bullet = /^\s*[-*]\s+/.test(line);
      return <p key={index} className={bullet ? 'flex gap-1.5 ps-1' : ''}>
        {bullet && <span aria-hidden="true">•</span>}
        <span>{bold(bullet ? line.replace(/^\s*[-*]\s+/, '') : line)}</span>
      </p>;
    })}
  </div>;
}
const bold = (line: string): ReactNode[] =>
  line.split(/\*\*(.+?)\*\*/g).map((part, index) => index % 2 === 1 ? <strong key={index}>{part}</strong> : part);

export function StaffChat({ office }: { office: boolean }) {
  const { english } = usePreviewLanguage();
  const l = (en: string, nl: string) => english ? en : nl;
  const pathname = usePathname() ?? '';
  const params = useSearchParams();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [proposalStates, setProposalStates] = useState<Record<string, ProposalState>>({});
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const history = useRef<HTMLDivElement>(null);

  useEffect(() => { if (open) input.current?.focus(); }, [open]);
  useEffect(() => {
    if (history.current) history.current.scrollTop = history.current.scrollHeight;
  }, [messages, busy]);

  function close() { setOpen(false); toggle.current?.focus(); }
  function reset() { setMessages([]); setProposalStates({}); setDraft(''); input.current?.focus(); }
  function grow(area: HTMLTextAreaElement | null) {
    if (!area) return;
    area.style.height = 'auto';
    area.style.height = `${Math.min(area.scrollHeight, 96)}px`; // ~4 lines
  }

  async function send(message: string) {
    if (!message.trim() || busy) return;
    const lang = english ? 'en' : 'nl';
    setDraft('');
    grow(input.current);
    setMessages((items) => [...items, { side: 'staff', text: message.trim(), lang }]);
    setBusy(true);
    let answer: Message;
    try {
      const response = await fetch('/api/admin/kfc-staff-chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message, language: lang, context: staffChatContext(pathname, params.toString()),
          // Only turns from the current panel language, so an EN/NL switch starts a clean context.
          history: messages.filter((item) => item.lang === lang).slice(-10)
            .map(({ side, text }) => ({ role: side === 'staff' ? 'user' : 'assistant', content: text.slice(0, 500) })),
        }),
      });
      if (!response.ok) throw Error('Staff assistant unavailable');
      const body = await response.json();
      answer = {
        side: 'bot', lang, text: typeof body?.text === 'string' ? body.text : '',
        href: typeof body?.href === 'string' ? body.href : undefined,
        proposals: proposalsOf(body?.proposals), sources: stringsOf(body?.sources),
      };
    } catch {
      answer = { side: 'bot', lang, text: l('Could not reach the assistant. Try again.', 'De assistent is niet bereikbaar. Probeer opnieuw.') };
    } finally { setBusy(false); }
    setMessages((items) => [...items, answer]);
  }

  async function confirm(proposal: Proposal) {
    if (proposalStates[proposal.id]) return;
    const lang = english ? 'en' : 'nl';
    setProposalStates((states) => ({ ...states, [proposal.id]: 'running' }));
    let result: Message;
    try {
      const response = await fetch('/api/admin/kfc-staff-chat/confirm', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: proposal.id }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || body?.ok === false) throw Error(typeof body?.text === 'string' ? body.text : '');
      result = { side: 'bot', lang, text: typeof body?.text === 'string' ? body.text : proposal.title, href: typeof body?.href === 'string' ? body.href : undefined };
    } catch (error) {
      const reported = error instanceof Error ? error.message : '';
      result = { side: 'bot', lang, text: reported || l('The action failed. Try again.', 'De actie is niet gelukt. Probeer opnieuw.') };
    }
    setProposalStates((states) => ({ ...states, [proposal.id]: 'gone' }));
    setMessages((items) => [...items, result]);
  }

  const context = staffChatContext(pathname, params.toString());
  const starters = [
    ...(context.recordType === 'order' ? [l('What is the status of this order?', 'Wat is de status van deze bestelling?')] : []),
    ...(context.recordType === 'article' ? [l('Where is this item and how many are there?', 'Waar ligt dit artikel en hoeveel is er?')] : []),
    ...(context.recordType === 'purchasing' ? [l('Which discrepancies are open?', 'Welke afwijkingen staan open?')] : []),
    l('Order #79214', 'Bestelling #79214'),
    l('Stock for SKU ALRC02', 'Voorraad voor SKU ALRC02'),
    // "Draft a support email" is a fixed template, not writing: shown as what it is.
    ...(office ? [l('Summarize the latest conversation', 'Vat het laatste gesprek samen'), l('Support email template', 'Standaardmail voor een klantvraag')] : []),
  ];

  return <div className="fixed right-4 bottom-4 z-50 sm:right-6 sm:bottom-6">
    {open && <section className="absolute right-0 bottom-16 flex h-[min(570px,calc(100dvh-100px))] w-[min(390px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-2xl"
      aria-label={l('Staff Assistant', 'Teamassistent')} onKeyDown={(event) => { if (event.key === 'Escape') close(); }}>
      <header className="flex items-center justify-between gap-1 border-b px-3 py-2">
        <h2 className="truncate font-semibold">{l('Staff Assistant', 'Teamassistent')}</h2>
        <div className="flex shrink-0 items-center gap-1">
          {messages.length > 0 && <Button type="button" variant="ghost" size="sm" onClick={reset}>{l('New chat', 'Nieuw gesprek')}</Button>}
          <Button type="button" variant="ghost" size="icon" onClick={close} aria-label={l('Close chat', 'Chat sluiten')}><X className="size-4" /></Button>
        </div>
      </header>
      <div ref={history} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3" role="log" aria-live="polite">
        {messages.length === 0 && <div className="grid gap-2">
          <p className="text-sm">{l('I look things up in the CRM — orders, stock, customers and conversations — and I always ask for your confirmation before doing anything.',
            'Ik zoek dingen op in het CRM — bestellingen, voorraad, klanten en gesprekken — en vraag altijd eerst jouw bevestiging voordat ik iets doe.')}</p>
          {starters.map((message) => <Button key={message} type="button" variant="outline" className="h-auto w-fit max-w-full whitespace-normal text-left" onClick={() => void send(message)}>{message}</Button>)}
        </div>}
        {messages.map((message, index) => <div key={index} className="flex flex-col gap-2">
          <div className={'max-w-[90%] rounded-xl p-3 text-sm ' + (message.side === 'staff' ? 'self-end bg-primary text-primary-foreground whitespace-pre-wrap' : 'self-start bg-muted')}>
            {message.side === 'staff' ? message.text : <Formatted text={message.text} />}
            {openInCrm(message.href) && <Link className="mt-2 block underline" href={openInCrm(message.href)!}>{l('Open in CRM', 'Open in CRM')}</Link>}
            {message.sources && <div className="mt-2 flex flex-wrap gap-1">
              {message.sources.map((source) => <Badge key={source} variant="outline" className="max-w-full truncate">{l('Source: ', 'Bron: ')}{source}</Badge>)}
            </div>}
          </div>
          {message.proposals?.filter((proposal) => proposalStates[proposal.id] !== 'gone').map((proposal) => <Card key={proposal.id} size="sm"
            className={proposal.danger ? 'ring-destructive/40 bg-destructive/5' : ''}>
            <CardHeader className="gap-1">
              <p className="font-medium">{proposal.title}</p>
              <p className="text-muted-foreground">{proposal.summary}</p>
              {openInCrm(proposal.href) && <Link className="underline" href={openInCrm(proposal.href)!}>{l('Open in CRM', 'Open in CRM')}</Link>}
            </CardHeader>
            <CardFooter className="flex-wrap gap-2 pb-3">
              <Button type="button" size="sm" variant={proposal.danger ? 'destructive' : 'default'} disabled={!!proposalStates[proposal.id]}
                onClick={() => void confirm(proposal)}>{proposalStates[proposal.id] === 'running' ? l('One moment…', 'Even kijken…') : l('Run', 'Uitvoeren')}</Button>
              <Button type="button" size="sm" variant="ghost" disabled={!!proposalStates[proposal.id]}
                onClick={() => setProposalStates((states) => ({ ...states, [proposal.id]: 'gone' }))}>{l('Cancel', 'Annuleren')}</Button>
            </CardFooter>
          </Card>)}
        </div>)}
        {busy && <p className="text-muted-foreground text-sm">{l('One moment…', 'Even kijken…')}</p>}
      </div>
      <form className="flex items-end gap-2 border-t p-3" onSubmit={(event: FormEvent) => { event.preventDefault(); void send(draft); }}>
        <textarea ref={input} rows={1} className="min-w-0 flex-1 resize-none rounded-md border bg-background px-3 py-2 text-sm" maxLength={600} value={draft}
          onChange={(event) => { setDraft(event.target.value); grow(event.target); }}
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(draft); } }}
          placeholder={l('Write a message…', 'Schrijf een bericht…')} aria-label={l('Message', 'Bericht')} />
        <Button type="submit" size="icon" disabled={busy || !draft.trim()} aria-label={l('Send message', 'Bericht versturen')}><ArrowUp className="size-4" /></Button>
      </form>
    </section>}
    <Button ref={toggle} type="button" size="icon" className="size-12 rounded-full shadow-lg" aria-expanded={open}
      aria-label={open ? l('Close staff assistant', 'Teamassistent sluiten') : l('Open staff assistant', 'Teamassistent openen')}
      onClick={() => open ? close() : setOpen(true)}>{open ? <X className="size-5" /> : <MessageCircle className="size-5" />}</Button>
  </div>;
}
