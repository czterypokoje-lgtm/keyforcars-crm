import { buildQueue, type CallRow, type JobRow, type LeadRow, type StateRow, type TaskRow, type ThreadRow } from '@/lib/inbox/queue';
import type { QueuePayload, Staff, TimelineItem } from '@/lib/inbox/queueData';

/*
 * Example conversations for `next dev` with CRM_PREVIEW=1 and no database
 * (src/lib/supabase/env.ts). Invented people and numbers, run through the same
 * buildQueue as real rows, so the screen can be opened and clicked through
 * without Supabase. Never used in a build that has credentials.
 */

export const SAMPLE_ME = '00000000-0000-4000-8000-000000000000';
export const SAMPLE_STAFF: Staff[] = [
  { id: SAMPLE_ME, email: 'preview@example.invalid', name: 'Jij' },
  { id: '00000000-0000-4000-8000-000000000002', email: 'selin@example.invalid', name: 'Selin' },
];

const uuid = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;

export function sampleInbox(now = Date.now()): { payload: QueuePayload; timelines: Record<string, TimelineItem[]> } {
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const threads: ThreadRow[] = [];
  const messages: Record<string, { minutes: number; direction: 'in' | 'out'; author: string; body: string; status: string; reason?: string }[]> = {};

  const thread = (n: number, base: Partial<ThreadRow> & Pick<ThreadRow, 'channel'>, said: (typeof messages)[string]) => {
    const id = uuid(n);
    const real = said.filter((m) => m.status !== 'draft');
    const last = real[real.length - 1];
    const lastOut = [...real].reverse().find((m) => m.direction === 'out' && m.status !== 'failed');
    const lastIn = [...real].reverse().find((m) => m.direction === 'in');
    const firstUnanswered = real.filter((m) => m.direction === 'in' && (!lastOut || m.minutes < lastOut.minutes)).sort((a, b) => b.minutes - a.minutes)[0];
    const draft = said.find((m) => m.status === 'draft');
    messages[id] = said;
    threads.push({
      id, phone: null, email: null, name: null, subject: null, lead_id: null, status: 'open', ai_mode: 'draft',
      last_message_at: ago(last.minutes), last_inbound_at: lastIn ? ago(lastIn.minutes) : null, last_outbound_at: lastOut ? ago(lastOut.minutes) : null,
      unread: 0, last_body: last.body, last_direction: last.direction, last_author: last.author, last_status: last.status,
      waiting_since: firstUnanswered ? ago(firstUnanswered.minutes) : null, draft_body: draft?.body ?? null, ...base,
    });
  };
  const us = 'kantoor@example.invalid';

  thread(1, { channel: 'whatsapp', phone: '+31612340001', name: 'Sanne de Vries', unread: 2 }, [
    { minutes: 190, direction: 'in', author: 'customer', body: 'Goedemiddag, ik ben mijn enige sleutel van de Golf kwijt. Kunnen jullie helpen?', status: 'received' },
    { minutes: 180, direction: 'out', author: 'ai', body: 'Goedemiddag Sanne, zeker. Wat is het kenteken en waar staat de auto?', status: 'read' },
    { minutes: 16, direction: 'in', author: 'customer', body: 'K-482-TB, de auto staat in Utrecht bij station.', status: 'received' },
    { minutes: 14, direction: 'in', author: 'customer', body: 'Wat gaat het kosten en kan het vandaag nog?', status: 'received' },
    { minutes: 13, direction: 'out', author: 'ai', body: 'Goedemiddag Sanne, een nieuwe sleutel voor uw Volkswagen Golf kost €[prijs] incl. btw, op locatie en met 1 jaar garantie. Wij kunnen vandaag tussen 16:00 en 18:00 langskomen. Zal ik dat inplannen?', status: 'draft', reason: 'De prijs staat niet in de prijslijst voor dit bouwjaar.' },
  ]);
  thread(2, { channel: 'form', phone: '+31612340001', email: 'sanne@example.invalid', name: 'Sanne de Vries', subject: 'Aanvraag: sleutel kwijt', status: 'closed' }, [
    { minutes: 200, direction: 'in', author: 'customer', body: 'Volkswagen Golf 2019, alle sleutels kwijt. Graag contact via WhatsApp.', status: 'received' },
  ]);
  thread(3, { channel: 'email', email: 'inkoop@autobedrijf-jansen.example', name: 'Autobedrijf Jansen', subject: 'Offerte 3 sleutels Ford Transit', unread: 1 }, [
    { minutes: 125, direction: 'in', author: 'customer', body: 'Goedemorgen,\n\nWij zoeken voor drie Ford Transit bussen (2019-2021) een reservesleutel. Kunt u een offerte sturen voor alle drie, inclusief programmeren op onze locatie in Amersfoort?\n\nMet vriendelijke groet,\nP. Jansen', status: 'received' },
  ]);
  thread(4, { channel: 'whatsapp', phone: '+31612340003', name: 'Mehmet Yıldız' }, [
    { minutes: 6, direction: 'in', author: 'customer', body: 'Hallo, doen jullie ook BMW 3-serie 2017? Sleutel reageert niet meer.', status: 'received' },
  ]);
  thread(5, { channel: 'whatsapp', phone: '+31612340004', name: 'Fatima El Amrani' }, [
    { minutes: 300, direction: 'in', author: 'customer', body: 'Is donderdag 14:00 nog vrij?', status: 'received' },
    { minutes: 290, direction: 'out', author: us, body: 'Ja, donderdag 14:00 staat voor u ingepland in Den Haag. De monteur belt een half uur van tevoren.', status: 'delivered' },
  ]);
  thread(6, { channel: 'whatsapp', phone: '+31612340005', name: 'Tom Jansen' }, [
    { minutes: 26 * 60, direction: 'in', author: 'customer', body: 'Ik overleg even met mijn vrouw en laat het weten.', status: 'received' },
    { minutes: 26 * 60 - 5, direction: 'out', author: us, body: 'Prima Tom, de prijs van €159 blijft deze week geldig.', status: 'read' },
  ]);
  thread(7, { channel: 'email', email: 'bestelling@example.invalid', name: 'Eva Smit', subject: 'Waar blijft mijn bestelling #10432?' }, [
    { minutes: 75, direction: 'in', author: 'customer', body: 'Ik heb vorige week een sleutelbehuizing besteld (#10432) maar nog geen track & trace ontvangen.', status: 'received' },
  ]);
  thread(8, { channel: 'email', email: 'billing@shopify.com', name: 'Shopify', subject: 'Your bill is ready' }, [
    { minutes: 400, direction: 'in', author: 'customer', body: 'Your invoice for this billing period is ready.', status: 'received' },
  ]);
  thread(9, { channel: 'whatsapp', phone: '+31612340008', name: 'Lars Bakker', status: 'closed' }, [
    { minutes: 3 * 24 * 60, direction: 'in', author: 'customer', body: 'Top, bedankt voor de snelle service!', status: 'received' },
  ]);

  const calls: (CallRow & { turns: { role: 'agent' | 'user'; message: string }[] })[] = [
    {
      id: uuid(101), channel: 'phone', phone: '+31612340009', outcome: 'failure', summary: 'Beller vroeg naar een reservesleutel voor een Opel Corsa en wilde teruggebeld worden. De verbinding viel weg voordat een tijd was afgesproken.',
      first_user: null, duration_secs: 74, created_at: ago(42),
      turns: [
        { role: 'agent', message: 'Goedemiddag, Autosleutel24. Waarmee kan ik u helpen?' },
        { role: 'user', message: 'Ik wil een reservesleutel voor mijn Opel Corsa. Kan iemand mij terugbellen?' },
        { role: 'agent', message: 'Natuurlijk. Op welk moment komt het u uit?' },
      ],
    },
    {
      id: uuid(102), channel: 'phone', phone: '+31612340001', outcome: 'success', summary: 'Sanne belde om te vragen of WhatsApp was aangekomen. De assistent bevestigde dat een collega een prijs stuurt.',
      first_user: null, duration_secs: 48, created_at: ago(10), turns: [{ role: 'user', message: 'Is mijn WhatsApp aangekomen?' }, { role: 'agent', message: 'Ja, een collega stuurt u zo de prijs.' }],
    },
    {
      id: uuid(103), channel: 'webchat', phone: null, outcome: 'success', summary: 'Bezoeker vroeg via de website wat een reservesleutel voor een Renault Clio kost. De assistent gaf de prijsindicatie en de openingstijden.',
      first_user: null, duration_secs: null, created_at: ago(95),
      turns: [{ role: 'user', message: 'Wat kost een reservesleutel voor een Renault Clio uit 2018?' }, { role: 'agent', message: 'Een reservesleutel voor een Clio kost meestal tussen €150 en €220, op locatie. Zal ik uw nummer noteren zodat een collega u belt?' }, { role: 'user', message: 'Nee dank u, ik weet genoeg.' }],
    },
    {
      id: uuid(104), channel: 'whatsapp', phone: '+31612340011', outcome: 'unknown', summary: 'Klant vroeg via de WhatsApp-chatbot of jullie ook op zondag komen. Geen afspraak gemaakt.',
      first_user: null, duration_secs: null, created_at: ago(55),
      turns: [{ role: 'user', message: 'Komen jullie ook op zondag?' }, { role: 'agent', message: 'Ja, op zondag zijn wij bereikbaar voor spoed. Waar staat de auto?' }],
    },
  ];

  const lead = (n: number, over: Partial<LeadRow>): LeadRow => ({
    id: uuid(200 + n), name: null, phone_e164: null, email: null, brand: null, model: null, year: null, kenteken: null, service: null, postcode: null,
    status: 'new', sale_price: null, quoted_price: null, created_at: ago(200), source: 'hero_wizard', gclid: null, ...over,
  });
  const leads: LeadRow[] = [
    lead(1, { name: 'Sanne de Vries', phone_e164: '+31612340001', brand: 'Volkswagen', model: 'Golf', year: 2019, kenteken: 'K-482-TB', service: 'Alle sleutels kwijt', postcode: '3511 AB', status: 'qualified', quoted_price: 289, gclid: 'sample' }),
    lead(2, { name: 'Autobedrijf Jansen', email: 'inkoop@autobedrijf-jansen.example', brand: 'Ford', model: 'Transit', service: '3× reservesleutel', postcode: '3812 CD', status: 'contacted', quoted_price: 540 }),
    lead(3, { name: 'Mehmet Yıldız', phone_e164: '+31612340003', brand: 'BMW', model: '3-serie', year: 2017, kenteken: 'H-204-ZN', service: 'Sleutel reageert niet', status: 'new' }),
    lead(4, { name: 'Fatima El Amrani', phone_e164: '+31612340004', brand: 'Toyota', model: 'Yaris', year: 2020, kenteken: 'RX-719-L', service: 'Reservesleutel', postcode: '2514 EF', status: 'contacted', quoted_price: 189 }),
    lead(5, { name: 'Tom Jansen', phone_e164: '+31612340005', brand: 'Opel', model: 'Corsa', service: 'Reservesleutel', status: 'contacted', quoted_price: 159 }),
    lead(6, { name: 'Lars Bakker', phone_e164: '+31612340008', brand: 'Kia', model: 'Picanto', kenteken: 'ZT-551-G', service: 'Reservesleutel', status: 'sold', sale_price: 169 }),
  ];
  const jobs: JobRow[] = [{ id: uuid(301), lead_id: uuid(204), phone: '+31612340004', scheduled_date: new Date(now + 2 * 86_400_000).toISOString().slice(0, 10), slot_start: '14:00:00', status: 'gepland', service_type: 'Reservesleutel', city: 'Den Haag' }];
  const tasks: TaskRow[] = [
    { id: uuid(401), lead_id: uuid(201), description: 'Prijs bevestigen en terugkoppelen', due_at: ago(-45) },
    { id: uuid(402), lead_id: uuid(202), description: 'Offerte voor 3 sleutels sturen', due_at: ago(30) },
  ];
  const states: StateRow[] = [
    { contact_key: 'e:inkoop@autobedrijf-jansen.example', assigned_to: SAMPLE_ME, snoozed_until: null, snoozed_at: null, done_at: null, updated_at: ago(100) },
    { contact_key: 'p:+31612340005', assigned_to: SAMPLE_STAFF[1].id, snoozed_until: ago(-20 * 60), snoozed_at: ago(25 * 60), done_at: null, updated_at: ago(25 * 60) },
  ];

  const contacts = buildQueue({ threads, calls, states, leads, jobs, tasks, now });

  const timelines: Record<string, TimelineItem[]> = {};
  for (const c of contacts) {
    const items: TimelineItem[] = [];
    for (const t of c.threads) {
      (messages[t.id] ?? []).forEach((m, i) =>
        items.push({ type: 'message', id: `${t.id}-${i}`, at: ago(m.minutes), threadId: t.id, channel: t.channel, direction: m.direction, author: m.author, body: m.body, status: m.status, error: null, reason: m.reason ?? null })
      );
    }
    for (const call of calls.filter((x) => c.callIds.includes(x.id))) {
      items.push({ type: 'call', id: call.id, at: call.created_at, channel: call.channel, outcome: call.outcome, durationSecs: call.duration_secs, summary: call.summary, turns: call.turns });
    }
    if (c.key === 'p:+31612340001') items.push({ type: 'note', id: 'note-1', at: ago(170), author: 'selin@example.invalid', body: 'Klant staat bij station Utrecht, parkeergarage P2. Heeft haast.' });
    timelines[c.key] = items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  }
  return { payload: { contacts, now }, timelines };
}
