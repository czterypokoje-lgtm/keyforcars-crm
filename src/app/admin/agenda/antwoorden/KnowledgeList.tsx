'use client';

import Link from 'next/link';
import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft, Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { TOPICS, type KnowledgeRow, type Topic } from '@/lib/agentKnowledge';
import type { KnowledgeView } from '@/lib/workshopKnowledge';
import { usePreviewLanguage } from '../../PreviewLanguage';
import { selectClass } from '../AppointmentDialogs';

/* NL/EN copy. Follows the panel's PreviewLanguage switch, like the calendar. */
const nl = {
  title: 'Antwoorden van de assistent', back: 'Agenda', add: 'Antwoord toevoegen', prices: 'Prijslijst',
  intro: 'Wat de telefoon- en WhatsApp-assistent aan een klant mogen vertellen. Alleen een antwoord met de status Bevestigd wordt gezegd. Staat een vraag hier zonder bevestigd antwoord, dan zegt de assistent dat een collega contact opneemt.',
  notReady: 'De tabel met antwoorden staat nog niet in de database (migratie 0086). Tot die tijd heeft de assistent geen antwoorden.',
  loadError: 'De antwoorden kunnen nu niet worden geladen.', retry: 'Opnieuw', loading: 'Laden…',
  empty: 'Nog geen antwoorden. Voeg het eerste toe.', nothingFound: 'Niets gevonden.',
  counts: (ok: number, open: number) => `${ok} bevestigd · ${open} te beoordelen`,
  search: 'Zoek in vragen en antwoorden', all: 'Alles', open: 'Te beoordelen', confirmedOnly: 'Bevestigd', showRetired: 'Toon vervallen',
  question: 'Vraag van de klant', answer: 'Antwoord', rule: 'Regel voor de assistent', status: 'Status', source: 'Bron', topic: 'Onderwerp',
  noAnswer: 'Nog geen antwoord', ruleShort: 'Regel',
  statuses: { confirmed: 'Bevestigd', proposed: 'Voorstel', unknown: 'Onbekend', retired: 'Vervallen' } as Record<string, string>,
  topics: {
    prices: 'Prijzen', arrival: 'Op locatie', payment: 'Betalen', warranty: 'Garantie', service_area: 'Werkgebied', hours: 'Openingstijden',
    documents: 'Meenemen', duration: 'Hoe lang duurt het', cancellation: 'Afspraak wijzigen', discount: 'Korting', shipping: 'Verzending',
    returns: 'Retour', order_status: 'Bestelstatus', key_types: 'Sleutels en wat wij doen', company: 'Bedrijf', other: 'Overig',
  } as Record<Topic, string>,
  confirm: 'Bevestigen', edit: 'Bewerken', retire: 'Laten vervallen',
  learnedTitle: 'Geleerd door de assistent',
  learnedIntro: 'Dit stelde de teamassistent voor tijdens een gesprek met een collega. Hij zegt er niets van tegen wie dan ook zolang het hier staat. Bevestig het, pas het aan, of laat het vervallen.',
  learnedEmpty: 'De assistent heeft nog niets voorgesteld.',
  learnedBy: 'Voorgesteld door', learnedEvidence: 'Uit het gesprek', adjust: 'Aanpassen',
  newTitle: 'Antwoord toevoegen', editTitle: 'Antwoord bewerken',
  formHint: 'Schrijf het antwoord zoals de assistent het moet zeggen. Een regel zegt hoe de assistent zich gedraagt, bijvoorbeeld: "noem nooit een aankomsttijd".',
  save: 'Opslaan', saving: 'Opslaan…', cancel: 'Annuleren',
  answerFirst: 'Vul eerst een antwoord of een regel in; een bevestigd antwoord moet iets zeggen.',
  errors: { invalid: 'Controleer', duplicate: 'Deze vraag bestaat al.', not_found: 'Dit antwoord bestaat niet meer.', generic: 'Opslaan is niet gelukt.' } as Record<string, string>,
  fields: { topic: 'onderwerp', question: 'vraag', answer: 'antwoord', rule: 'regel' } as Record<string, string>,
};
const en: typeof nl = {
  title: 'Assistant Answers', back: 'Calendar', add: 'Add Answer', prices: 'Price List',
  intro: 'What the phone and WhatsApp assistants may tell a customer. Only an answer with the status Confirmed is said. For a question listed here without a confirmed answer, the assistant says a colleague will get in touch.',
  notReady: 'The answers table is not in the database yet (migration 0086). Until then the assistant has no answers.',
  loadError: 'The answers cannot be loaded right now.', retry: 'Retry', loading: 'Loading…',
  empty: 'No answers yet. Add the first one.', nothingFound: 'Nothing found.',
  counts: (ok, open) => `${ok} confirmed · ${open} to review`,
  search: 'Search questions and answers', all: 'All', open: 'To review', confirmedOnly: 'Confirmed', showRetired: 'Show retired',
  question: 'Customer question', answer: 'Answer', rule: 'Rule for the assistant', status: 'Status', source: 'Source', topic: 'Topic',
  noAnswer: 'No answer yet', ruleShort: 'Rule',
  statuses: { confirmed: 'Confirmed', proposed: 'Proposal', unknown: 'Unknown', retired: 'Retired' },
  topics: {
    prices: 'Prices', arrival: 'On location', payment: 'Payment', warranty: 'Warranty', service_area: 'Service area', hours: 'Opening hours',
    documents: 'What to bring', duration: 'How long it takes', cancellation: 'Changing an appointment', discount: 'Discount', shipping: 'Shipping',
    returns: 'Returns', order_status: 'Order status', key_types: 'Keys and what we do', company: 'Company', other: 'Other',
  },
  confirm: 'Confirm', edit: 'Edit', retire: 'Retire',
  learnedTitle: 'Learned by the assistant',
  learnedIntro: 'The team assistant proposed this during a conversation with a colleague. It says none of this to anyone while it sits here. Confirm it, adjust it, or let it lapse.',
  learnedEmpty: 'The assistant has not proposed anything yet.',
  learnedBy: 'Proposed by', learnedEvidence: 'From the conversation', adjust: 'Adjust',
  newTitle: 'Add Answer', editTitle: 'Edit Answer',
  formHint: 'Write the answer the way the assistant should say it. A rule says how the assistant behaves, for example: "never name an arrival time".',
  save: 'Save', saving: 'Saving…', cancel: 'Cancel',
  answerFirst: 'Fill in an answer or a rule first; a confirmed answer must say something.',
  errors: { invalid: 'Check', duplicate: 'This question already exists.', not_found: 'This answer no longer exists.', generic: 'Saving failed.' },
  fields: { topic: 'topic', question: 'question', answer: 'answer', rule: 'rule' },
};

interface Form { key: string | null; topic: string; question: string; answer: string; rule: string; status: 'confirmed' | 'proposed' | 'unknown' }
type Filter = 'all' | 'open' | 'confirmed';

/** A proposal the team assistant wrote itself (tool `remember`, keys under `kfc.assistant.`). */
export interface LearnedRow {
  key: string; topic: string; question: string; answer: string | null; rule: string | null;
  source: string | null; evidence: string | null; proposed_at: string | null;
}

const formOf = (row: KnowledgeRow, status?: Form['status']): Form => ({
  key: row.key, topic: row.topic, question: row.question, answer: row.answer ?? '', rule: row.rule ?? '',
  status: status ?? (row.status === 'confirmed' ? 'confirmed' : row.status === 'unknown' ? 'unknown' : 'proposed'),
});
const isOpen = (row: KnowledgeRow) => row.status === 'proposed' || row.status === 'unknown';
/* Confirming is the usual decision, so the form opens on it; the office can still pick another status. */
const learnedForm = (row: LearnedRow): Form => ({
  key: row.key, topic: row.topic, question: row.question,
  answer: row.answer ?? '', rule: row.rule ?? '', status: 'confirmed',
});

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return <div className="grid gap-1.5"><Label htmlFor={htmlFor}>{label}</Label>{children}</div>;
}

export default function KnowledgeList({ initial, learned: initialLearned = [] }: { initial: KnowledgeView | null; learned?: LearnedRow[] }) {
  const { english } = usePreviewLanguage();
  const t = english ? en : nl;
  const [view, setView] = useState(initial);
  const [learned, setLearned] = useState(initialLearned);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [showRetired, setShowRetired] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const load = useCallback(() => {
    fetch('/api/admin/workshop/knowledge', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((next: KnowledgeView) => setView(next))
      .catch(() => setFailed(true));
  }, []);
  useEffect(() => { if (!initial) load(); }, [initial, load]);

  const all = useMemo(() => view?.rows ?? [], [view]);
  const confirmed = all.filter((r) => r.status === 'confirmed').length;
  const open = all.filter(isOpen).length;
  const groups = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const rows = all.filter((r) => (showRetired || r.status !== 'retired')
      && (filter === 'all' || (filter === 'open' ? isOpen(r) : r.status === 'confirmed'))
      && (!needle || `${r.question} ${r.answer ?? ''} ${r.rule ?? ''}`.toLowerCase().includes(needle)));
    return TOPICS.map((topic) => ({ topic, rows: rows.filter((r) => r.topic === topic) })).filter((g) => g.rows.length);
  }, [all, filter, search, showRetired]);

  async function send(body: Record<string, unknown>): Promise<boolean> {
    setBusy(true); setMessage('');
    try {
      const response = await fetch('/api/admin/workshop/knowledge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const code = typeof data?.code === 'string' ? data.code : 'generic';
        const fields = Array.isArray(data?.fields) ? (data.fields as string[]).map((f) => t.fields[f] ?? f).join(', ') : '';
        setMessage(code === 'invalid' && fields ? `${t.errors.invalid}: ${fields}.` : code !== 'invalid' && t.errors[code] ? t.errors[code] : t.errors.generic);
        return false;
      }
      setView(data as KnowledgeView);
      // Decided: it leaves "Learned by the assistant" and takes its place in the table below.
      if (typeof body.key === 'string' && body.status !== 'proposed') {
        setLearned((rows) => rows.filter((row) => row.key !== body.key));
      }
      return true;
    } catch {
      setMessage(t.errors.generic);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const show = (next: Form, hint = '') => { setMessage(hint); setForm(next); };
  // A question without an answer cannot be confirmed in one click: the form asks for the answer.
  const confirmRow = (row: KnowledgeRow) => {
    if (!row.answer && !row.rule) show(formOf(row, 'confirmed'), t.answerFirst);
    else void send({ ...formOf(row, 'confirmed') });
  };
  const retire = (row: KnowledgeRow) => void send({ ...formOf(row), status: 'retired' });

  if (!view) {
    return (
      <div className="grid gap-3 p-4">
        <h1 className="text-xl font-semibold">{t.title}</h1>
        {failed
          ? <p role="alert" className="text-sm">{t.loadError} <Button size="sm" variant="outline" className="ml-2" onClick={() => { setFailed(false); load(); }}>{t.retry}</Button></p>
          : <p className="text-muted-foreground text-sm">{t.loading}</p>}
      </div>
    );
  }

  return (
    <div className="grid gap-5 p-4" data-testid="workshop-answers">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <Link href="/admin/agenda" className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-sm">
            <ArrowLeft className="size-4" />{t.back}
          </Link>
          <h1 className="text-xl font-semibold">{t.title}</h1>
          <p className="text-muted-foreground max-w-3xl text-sm">{t.intro}</p>
        </div>
        <div className="flex gap-2">
          <Button asChild variant="outline"><Link href="/admin/agenda/prijzen">{t.prices}</Link></Button>
          <Button disabled={!view.ready} data-testid="answer-add"
            onClick={() => show({ key: null, topic: 'other', question: '', answer: '', rule: '', status: 'confirmed' })}>
            <Plus data-icon="inline-start" />{t.add}
          </Button>
        </div>
      </div>

      {!view.ready && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">{t.notReady}</p>}
      {message && !form && <p role="status" className="text-destructive text-sm">{message}</p>}

      <section className="grid gap-2 rounded-lg border p-3" data-testid="answers-learned">
        <h2 className="text-base font-semibold">{t.learnedTitle}</h2>
        <p className="text-muted-foreground max-w-3xl text-sm">{t.learnedIntro}</p>
        {!learned.length && <p className="text-muted-foreground text-sm">{t.learnedEmpty}</p>}
        {learned.map((row) => (
          <div key={row.key} className="grid gap-2 border-t pt-2 sm:flex sm:items-start sm:justify-between sm:gap-4">
            <div className="grid gap-0.5 text-sm">
              <span className="font-medium">{row.answer ?? row.rule}</span>
              <span className="text-muted-foreground text-xs">{t.topics[row.topic as Topic] ?? row.topic} · {row.question}</span>
              <span className="text-muted-foreground text-xs">{t.learnedBy}: {row.source ?? row.proposed_at?.slice(0, 10) ?? '—'}</span>
              {row.evidence && <span className="text-muted-foreground mt-1 border-l pl-2 text-xs italic">{t.learnedEvidence}: {row.evidence}</span>}
            </div>
            <div className="flex shrink-0 gap-1.5">
              <Button size="sm" disabled={busy} onClick={() => void send({ ...learnedForm(row) })}>{t.confirm}</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => show(learnedForm(row))}>{t.adjust}</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void send({ ...learnedForm(row), status: 'retired' })}>{t.retire}</Button>
            </div>
          </div>
        ))}
      </section>

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span data-testid="answer-counts">{t.counts(confirmed, open)}</span>
        <Input className="h-8 w-64" type="search" placeholder={t.search} aria-label={t.search} value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="flex gap-1" role="group" aria-label={t.status}>
          {(['all', 'open', 'confirmed'] as const).map((f) => (
            <Button key={f} size="sm" variant={filter === f ? 'secondary' : 'ghost'} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === 'all' ? t.all : f === 'open' ? t.open : t.confirmedOnly}
            </Button>
          ))}
        </div>
        <label className="text-muted-foreground ml-auto flex items-center gap-1.5">
          <input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} />{t.showRetired}
        </label>
      </div>

      {view.ready && !all.length && <p className="text-muted-foreground text-sm">{t.empty}</p>}
      {all.length > 0 && !groups.length && <p className="text-muted-foreground text-sm">{t.nothingFound}</p>}

      {groups.length > 0 && (
        <div className="overflow-x-auto rounded-lg border" data-testid="answer-table">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[26%]">{t.question}</TableHead>
                <TableHead>{t.answer}</TableHead>
                <TableHead>{t.status}</TableHead>
                <TableHead>{t.source}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.map((group) => (
                <Fragment key={group.topic}>
                  <TableRow className="bg-muted/50 hover:bg-muted/50">
                    <TableCell colSpan={5} className="text-sm font-semibold">{t.topics[group.topic]}</TableCell>
                  </TableRow>
                  {group.rows.map((row) => (
                    <TableRow key={row.key} className={row.status === 'retired' ? 'text-muted-foreground' : ''}>
                      <TableCell className="align-top whitespace-normal">{row.question}</TableCell>
                      <TableCell className="align-top whitespace-normal">
                        {row.answer ? <span>{row.answer}</span> : !row.rule && <span className="text-muted-foreground italic">{t.noAnswer}</span>}
                        {row.rule && <span className="text-muted-foreground mt-1 block text-xs"><strong>{t.ruleShort}:</strong> {row.rule}</span>}
                      </TableCell>
                      <TableCell className="align-top">
                        <Badge variant={row.status === 'confirmed' ? 'default' : row.status === 'retired' ? 'secondary' : 'outline'}
                          className={isOpen(row) ? 'border-amber-400 bg-amber-50 text-amber-900' : ''}>
                          {t.statuses[row.status] ?? row.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-muted-foreground max-w-40 align-top text-xs whitespace-normal">{row.source}</TableCell>
                      <TableCell className="align-top">
                        <div className="flex justify-end gap-1.5">
                          {isOpen(row) && <Button size="sm" disabled={busy} onClick={() => confirmRow(row)}>{t.confirm}</Button>}
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => show(formOf(row))}>{t.edit}</Button>
                          {row.status !== 'retired' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => retire(row)}>{t.retire}</Button>}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {form && (
        <Dialog open onOpenChange={(next) => { if (!next) { setForm(null); setMessage(''); } }}>
          <DialogContent className="sm:max-w-xl" data-testid="answer-form">
            <DialogHeader>
              <DialogTitle>{form.key ? t.editTitle : t.newTitle}</DialogTitle>
              <DialogDescription>{t.formHint}</DialogDescription>
            </DialogHeader>
            <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); void send({ ...form }).then((ok) => { if (ok) setForm(null); }); }}>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t.topic} htmlFor="answer-topic">
                  <select id="answer-topic" className={selectClass} value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })}>
                    {TOPICS.map((topic) => <option key={topic} value={topic}>{t.topics[topic]}</option>)}
                  </select>
                </Field>
                <Field label={t.status} htmlFor="answer-status">
                  <select id="answer-status" className={selectClass} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as Form['status'] })}>
                    <option value="confirmed">{t.statuses.confirmed}</option>
                    <option value="proposed">{t.statuses.proposed}</option>
                    <option value="unknown">{t.statuses.unknown}</option>
                  </select>
                </Field>
              </div>
              <Field label={t.question} htmlFor="answer-question"><Input id="answer-question" required maxLength={300} value={form.question} onChange={(e) => setForm({ ...form, question: e.target.value })} /></Field>
              <Field label={t.answer} htmlFor="answer-answer"><Textarea id="answer-answer" rows={3} maxLength={2000} value={form.answer} onChange={(e) => setForm({ ...form, answer: e.target.value })} /></Field>
              <Field label={t.rule} htmlFor="answer-rule"><Textarea id="answer-rule" rows={2} maxLength={2000} value={form.rule} onChange={(e) => setForm({ ...form, rule: e.target.value })} /></Field>
              {message && <p role="alert" className="text-destructive text-sm">{message}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => { setForm(null); setMessage(''); }}>{t.cancel}</Button>
                <Button type="submit" disabled={busy}>{busy ? t.saving : t.save}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
