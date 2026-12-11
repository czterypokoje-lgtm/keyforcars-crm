import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { binAddress, compareBinAddress } from '@/lib/kfcBinAddress';
import { getShopOrder } from '@/lib/kfcOrders';
import { findArticlesByScan, listOpenReceiptDeviations, listPurchaseOrders } from '@/lib/kfcInventory';
import { receivedNotInvoiced } from '@/lib/kfcPurchaseInvoices';
import { getCustomer, listCustomers } from '@/lib/kfcReceivables';
import { openPendingCounts } from '@/lib/kfcPendingCounts';
import { openSession, sessionSummary } from '@/lib/kfcPos';
import { readStaffReport, reportIntents, type ReportIntent } from '@/lib/kfcStaffReports';
import { STAFF_SHOPS, type StaffFulfilment, type StaffQuery } from '@/lib/kfcStaffFilters';
import { webshopHealth } from '@/app/admin/webshop-sync/status';
import {
  amsterdamToday, amsterdamToUtc, getWorkshopSettings, isDay, listAppointments, listExternalEvents, WorkshopUnavailable,
} from '@/lib/workshopAgenda';
import type { AssistantContext, AssistantTool } from './types';

/*
 * The assistant's read tools: every one of them a fixed query against the CRM
 * through the module that already owns that data, never SQL assembled from
 * what the model said.
 *
 * Shape of a tool result: short lines of "label: value", because that is what
 * the model has to quote back without rewriting. No JSON blobs -- a blob
 * invites the model to compute with it.
 *
 * Money. Every tool here answers for both roles or for office only (`roles`).
 * The office-only ones are not sent to a warehouse user at all; the ones both
 * roles get leave prices out for the warehouse themselves, and agent.ts strips
 * euro amounts from every result as the second lock.
 */

const db = () => createSupabaseAdminClient();
const money = (cents: number | null | undefined) =>
  typeof cents === 'number' ? new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' }).format(cents / 100) : '-';
const str = (value: unknown, max = 80) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const field = (input: unknown, key: string) =>
  input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined;
const lines = (parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join('\n');
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const FULFILMENT: Record<string, string> = {
  open: 'open, nog niet verzameld', picked: 'verzameld, nog niet verzonden',
  shipped: 'in CRM als verzonden gemarkeerd', external: 'afgerond in de webshop', cancelled: 'geannuleerd',
};

const find_order: AssistantTool = {
  name: 'find_order',
  description: 'Zoek één webshopbestelling op bestelnummer. Geeft status, verzendstatus, regels, track & trace en de gekoppelde factuur.',
  roles: ['office', 'warehouse'],
  input_schema: {
    type: 'object',
    properties: {
      number: { type: 'string', description: 'Het bestelnummer zoals de klant het noemt, zonder #' },
      shop: { type: 'string', enum: [...STAFF_SHOPS], description: 'Alleen nodig als hetzelfde nummer in meer dan één webshop bestaat' },
    },
    required: ['number'],
  },
  async run(input, ctx) {
    const number = str(field(input, 'number'), 20).replace(/^#/, '');
    if (!number) return 'Geen bestelnummer opgegeven.';
    const shop = STAFF_SHOPS.find((name) => name === str(field(input, 'shop')));
    let query = db().from('kfc_shop_orders').select('id, shop').eq('number', number);
    if (shop) query = query.eq('shop', shop);
    const { data, error } = await query.limit(3);
    if (error) return 'De bestellingen zijn nu niet te lezen.';
    if (!data?.length) return `Geen bestelling met nummer ${number} in het CRM.`;
    if (data.length > 1) return `Nummer ${number} bestaat in meer dan één webshop: ${data.map((row) => row.shop).join(', ')}. Vraag de gebruiker welke.`;
    const order = await getShopOrder(data[0].id);
    if (!order) return `Geen bestelling met nummer ${number} in het CRM.`;

    // 0161: a sales invoice may point at this order. A database without 0161 simply has no column.
    const invoice = await db().from('sales_invoices').select('id, invoice_number, status')
      .eq('shop_order_id', order.id).is('credit_of_invoice_id', null).maybeSingle()
      .then((result) => result.data, () => null);

    return {
      text: lines([
        `Bestelling #${order.number} (${order.shop})`,
        `Webshopstatus: ${order.status} · CRM: ${FULFILMENT[order.fulfilment] ?? order.fulfilment}`,
        `Besteld: ${order.created_at.slice(0, 10)}${order.shipped_at ? ` · verzonden ${order.shipped_at.slice(0, 10)}` : ''}`,
        order.tracking_code ? `Track & trace: ${order.carrier ?? 'vervoerder onbekend'} ${order.tracking_code}` : 'Nog geen track & trace.',
        ctx.role === 'office' && `Totaal incl. btw: ${money(order.total_incl_cents)}`,
        'Regels:',
        ...order.lines.map((line) => `- ${line.quantity}x ${line.sku || line.article_code || '?'} ${line.name} (${line.state})`
          + (line.shelf ? ` · lade ${binAddress(line.shelf, line.box)}` : '')),
        invoice ? `Factuur: ${invoice.invoice_number ?? 'concept'} (${invoice.status})` : 'Nog geen verkoopfactuur gekoppeld.',
      ]),
      href: '/admin/bestellingen/' + order.id,
    };
  },
};

const find_article: AssistantTool = {
  name: 'find_article',
  description: 'Zoek een artikel op artikelcode, SKU, EAN/barcode of een stuk van de naam. Geeft de voorraad per lade met adres, en beschikbaar/gereserveerd/verwacht.',
  roles: ['office', 'warehouse'],
  input_schema: {
    type: 'object',
    properties: { query: { type: 'string', description: 'Artikelcode, SKU, barcode of een deel van de naam' } },
    required: ['query'],
  },
  async run(input, ctx) {
    const term = str(field(input, 'query'));
    if (!term) return 'Geen zoekterm opgegeven.';
    let found = await findArticlesByScan(term);
    if (!found.length) {
      const { data } = await db().from('kfc_articles').select('code, name, sku')
        .ilike('name', `%${term.replace(/[%_\\]/g, (c) => '\\' + c)}%`).order('code').limit(6);
      found = (data ?? []).map((row) => ({ id: row.code, name: row.name, sku: row.sku ?? '', tracking: '' }));
    }
    if (!found.length) return `Geen artikel gevonden voor “${term}”.`;
    if (found.length > 1) {
      return {
        text: lines([`${found.length} artikelen passen bij “${term}”:`,
          ...found.map((row) => `- ${row.sku || row.id} ${row.name}`), 'Vraag welke bedoeld wordt.']),
        href: '/admin/voorraad',
      };
    }

    const code = found[0].id;
    const [article, position, levels] = await Promise.all([
      db().from('kfc_articles').select('code, name, sku, category, sale_price_cents, purchase_price_cents, avg_cost_cents').eq('code', code).maybeSingle(),
      db().from('kfc_stock_position').select('physical, unusable, reserved, available, incoming').eq('article_code', code).maybeSingle(),
      db().from('kfc_stock_levels').select('quantity, kfc_locations!inner (shelf, box, kind)').eq('article_code', code).limit(50),
    ]);
    const bins = ((levels.data ?? []) as unknown as { quantity: number; kfc_locations: { shelf: string; box: string; kind: string } | null }[])
      .filter((row) => row.quantity !== 0)
      .map((row) => ({ address: binAddress(row.kfc_locations?.shelf, row.kfc_locations?.box), quantity: row.quantity, kind: row.kfc_locations?.kind ?? '' }))
      .sort((a, b) => compareBinAddress(a.address, b.address));
    const p = position.data;
    const row = article.data;

    return {
      text: lines([
        `${row?.sku || code} · ${row?.name ?? code}${row?.category ? ` · ${row.category}` : ''}`,
        p ? `Beschikbaar ${p.available} · gereserveerd ${p.reserved} · fysiek ${p.physical} · onbruikbaar ${p.unusable} · verwacht ${p.incoming}`
          : 'Geen voorraadstand vastgelegd.',
        bins.length ? 'Laden:' : 'Op geen enkele lade voorraad.',
        ...bins.map((bin) => `- ${bin.address || 'zonder adres'}: ${bin.quantity}${bin.kind && bin.kind !== 'bin' ? ` (${bin.kind})` : ''}`),
        ctx.role === 'office' && `Verkoopprijs: ${money(row?.sale_price_cents)} · laatste inkoop: ${money(row?.purchase_price_cents)} · gem. kostprijs: ${money(row?.avg_cost_cents)}`,
      ]),
      href: '/admin/voorraad/p/' + encodeURIComponent(code),
    };
  },
};

const customer_account: AssistantTool = {
  name: 'customer_account',
  description: 'Zoek een zakelijke klant (cari hesap) op naam, e-mail of telefoon. Geeft saldo, openstaande facturen en ouderdom.',
  roles: ['office'],
  input_schema: {
    type: 'object',
    properties: { query: { type: 'string', description: 'Bedrijfsnaam, contactpersoon, e-mail of telefoonnummer' } },
    required: ['query'],
  },
  async run(input) {
    const term = str(field(input, 'query'), 120);
    if (!term) return 'Geen klant opgegeven.';
    const matches = await listCustomers({ q: term });
    if (!matches.length) return `Geen klantaccount gevonden voor “${term}”.`;
    if (matches.length > 1) {
      return {
        text: lines([`${matches.length} klanten passen bij “${term}”:`, ...matches.slice(0, 6).map((c) => `- ${c.company}${c.city ? `, ${c.city}` : ''}`), 'Vraag welke bedoeld wordt.']),
        href: '/admin/klanten',
      };
    }
    const account = await getCustomer(matches[0].id);
    if (!account) return `Geen klantaccount gevonden voor “${term}”.`;
    const { customer, balance, openInvoices } = account;
    return {
      text: lines([
        `${customer.company}${customer.city ? ` · ${customer.city}` : ''} · betaaltermijn ${customer.terms_days} dagen`,
        `Saldo open: ${money(balance.open_cents)} · vervallen: ${money(balance.overdue_cents)}`,
        `Ouderdom: nog niet vervallen ${money(balance.not_due)} · 1-30 ${money(balance.d1_30)} · 31-60 ${money(balance.d31_60)} · 61-90 ${money(balance.d61_90)} · 90+ ${money(balance.d90p)}`,
        balance.oldest_overdue ? `Oudste vervallen factuur: ${balance.oldest_overdue}` : false,
        openInvoices.length ? `Openstaande facturen (${openInvoices.length}):` : 'Geen openstaande facturen.',
        ...openInvoices.slice(0, 8).map((entry) =>
          `- ${entry.invoice_number ?? `boeking ${entry.id}`} · ${money(entry.open_cents)} open · vervalt ${entry.due_date ?? 'onbekend'}`),
      ]),
      href: '/admin/klanten/' + customer.id,
    };
  },
};

const open_invoices: AssistantTool = {
  name: 'open_invoices',
  description: 'De openstaande verkoopfacturen van het hele bedrijf, oudste vervaldatum eerst.',
  roles: ['office'],
  input_schema: {
    type: 'object',
    properties: { overdue_only: { type: 'boolean', description: 'Alleen facturen die vandaag al vervallen zijn' } },
  },
  async run(input) {
    const overdue = field(input, 'overdue_only') === true;
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam' }).format(new Date());
    let query = db().from('kfc_invoice_open').select('entry_id, customer_id, due_date, open_cents')
      .eq('entry_type', 'invoice').gt('open_cents', 0);
    if (overdue) query = query.lt('due_date', today);
    const { data, error } = await query.order('due_date', { nullsFirst: false }).limit(12);
    if (error) return 'De openstaande facturen zijn nu niet te lezen.';
    if (!data?.length) return overdue ? 'Geen vervallen facturen vandaag.' : 'Geen openstaande facturen.';
    const names = new Map<string, string>();
    const ids = [...new Set(data.map((row) => row.customer_id).filter(Boolean))] as string[];
    if (ids.length) {
      const { data: customers } = await db().from('kfc_customers').select('id, company').in('id', ids);
      for (const customer of customers ?? []) names.set(customer.id, customer.company);
    }
    const total = data.reduce((sum, row) => sum + Number(row.open_cents), 0);
    return {
      text: lines([
        `${data.length} ${overdue ? 'vervallen' : 'openstaande'} facturen in deze lijst, samen ${money(total)}:`,
        ...data.map((row) => `- ${names.get(row.customer_id ?? '') ?? 'klant onbekend'} · ${money(Number(row.open_cents))} · vervalt ${row.due_date ?? 'onbekend'}`),
        'Er kunnen meer facturen zijn dan deze twaalf.',
      ]),
      href: '/admin/klanten',
    };
  },
};

const purchase_status: AssistantTool = {
  name: 'purchase_status',
  description: 'De stand van de inkoop: lopende inkooporders, ontvangen maar niet gefactureerd, en open afwijkingen bij ontvangst.',
  roles: ['office', 'warehouse'],
  input_schema: { type: 'object', properties: {} },
  async run(_input, ctx) {
    const [orders, notInvoiced, deviations] = await Promise.all([
      listPurchaseOrders(ctx.user),
      ctx.role === 'office' ? receivedNotInvoiced() : Promise.resolve([]),
      listOpenReceiptDeviations(ctx.user),
    ]);
    const openOrders = orders.filter((order) => order.status === 'ordered' || order.status === 'draft');
    return {
      text: lines([
        `${openOrders.length} lopende inkooporders (${orders.filter((o) => o.status === 'draft').length} concept, ${orders.filter((o) => o.status === 'ordered').length} besteld).`,
        ...openOrders.slice(0, 6).map((order) =>
          `- ${order.supplier} · ${order.status} · ${order.lines.length} regels${order.expected_on ? ` · verwacht ${order.expected_on}` : ''}`),
        ctx.role === 'office' && `Ontvangen maar nog niet gefactureerd: ${notInvoiced.length} regels.`,
        deviations.length ? `Open afwijkingen bij ontvangst (${deviations.length}):` : 'Geen open afwijkingen bij ontvangst.',
        ...deviations.slice(0, 6).map((row) =>
          `- #${row.id} ${row.kind === 'surplus' ? 'te veel' : 'te weinig'} ${row.difference} · ${row.sku || row.article_code} ${row.name} · ${row.supplier}`),
      ]),
      href: '/admin/inkoop',
    };
  },
};

const till_today: AssistantTool = {
  name: 'till_today',
  description: 'De kassa van vandaag: of de kassa open is, de omzet, en de verdeling over contant en pin.',
  roles: ['office'],
  input_schema: { type: 'object', properties: {} },
  async run() {
    const session = await openSession();
    if (!session) return { text: 'De kassa is nu gesloten. Er is geen open kassasessie.', href: '/admin/kassa' };
    const summary = await sessionSummary(session);
    return {
      text: lines([
        `Kassa open sinds ${session.openedAt.slice(0, 16).replace('T', ' ')} · beginkas ${money(session.openingFloatCents)}`,
        `${summary.sales} verkopen, ${summary.returns} retouren · netto omzet incl. btw ${money(summary.totalCents)}`,
        `Contant ${money(summary.byMethod.cash)} · pin ${money(summary.byMethod.pin)} · overig ${money(summary.byMethod.other)}`,
        `Verwacht in de kassalade: ${money(summary.cashInCents)}`,
      ]),
      href: '/admin/kassa',
    };
  },
};

const pending_counts: AssistantTool = {
  name: 'pending_counts',
  description: 'De laden die vandaag goederen ontvingen en nog geteld moeten worden ("te tellen na ontvangst"), oudste eerst.',
  roles: ['office', 'warehouse'],
  input_schema: { type: 'object', properties: {} },
  async run() {
    const rows = await openPendingCounts(20);
    if (!rows.length) return { text: 'Er staat geen lade op de tellijst.', href: '/admin/voorraad' };
    return {
      text: lines([
        `${rows.length} laden wachten op een telling:`,
        ...rows.slice(0, 10).map((row) =>
          `- ${binAddress(row.shelf, row.box)}${row.article_name ? ` · ${row.article_name}` : ''} · ${row.receipts} ontvangst(en) · ${Math.round(row.age_hours)} uur oud`),
      ]),
      href: '/admin/voorraad',
    };
  },
};

const webshop_health: AssistantTool = {
  name: 'webshop_health',
  description: 'Of de koppeling met de webshops werkt: webhooks, de nachtelijke controle per shop en de wachtrij met gebeurtenissen.',
  roles: ['office', 'warehouse'],
  input_schema: { type: 'object', properties: {} },
  async run() {
    const health = await webshopHealth();
    return {
      text: lines([
        `Koppeling: ${health.ok ? 'in orde' : 'let op'} · database ${health.database.ok ? 'in orde' : 'niet te lezen'}`,
        health.eventsAvailable
          ? `Wachtrij: ${health.events.pending} te doen, ${health.events.failed} mislukt, ${health.events.givenUp} opgegeven.`
          : 'De wachtrij met gebeurtenissen is niet te lezen.',
        ...health.shops.map((shop) => `- ${shop.shop}: ${shop.state}`
          + (shop.configured ? '' : ', niet ingesteld')
          + (shop.webhookAgeMinutes !== null ? ` · laatste webhook ${Math.round(shop.webhookAgeMinutes / 60)} uur geleden` : ' · nog geen webhook')
          + (shop.reconcileError ? ` · controlefout: ${shop.reconcileError.slice(0, 80)}` : '')),
        health.periodLockedUntil ? `Periode afgesloten tot en met ${health.periodLockedUntil}.` : false,
      ]),
      href: '/admin/webshop-sync',
    };
  },
};

/** Monday of this Amsterdam week, and the Sunday after it (both YYYY-MM-DD). */
function thisWeek(): { from: string; to: string } {
  const today = amsterdamToday();
  const DAY = 86_400_000;
  const noon = Date.parse(`${today}T12:00:00Z`);
  const monday = new Date(noon - ((new Date(noon).getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
  const sunday = new Date(Date.parse(`${monday}T12:00:00Z`) + 6 * DAY).toISOString().slice(0, 10);
  return { from: monday, to: sunday };
}

const workshop_calendar: AssistantTool = {
  name: 'workshop_calendar',
  description: 'De werkplaatsagenda: geplande afspraken en geïmporteerde kalenderafspraken, met klant, voertuig, dienst en status. Gebruik dit voor vragen over de agenda, afspraken, planning of klussen op een datum of periode ("vorige maand", "deze week", "morgen").',
  roles: ['office', 'warehouse'],
  input_schema: {
    type: 'object',
    properties: {
      from: { type: 'string', description: 'Eerste dag, YYYY-MM-DD (Amsterdamse kalenderdag). Standaard: deze week.' },
      to: { type: 'string', description: 'Laatste dag, YYYY-MM-DD, meegerekend. Standaard: deze week.' },
      query: { type: 'string', description: 'Zoek op klant, kenteken, merk/model of dienst' },
    },
  },
  async run(input, ctx) {
    const week = thisWeek();
    const fromDay = isDay(field(input, 'from')) ? (field(input, 'from') as string) : week.from;
    let toDay = isDay(field(input, 'to')) ? (field(input, 'to') as string) : week.to;
    if (toDay < fromDay) toDay = fromDay;
    // Same guard as /api/admin/workshop/appointments: at most about two months in one call.
    if (Date.parse(toDay) - Date.parse(fromDay) > 62 * 86_400_000) toDay = new Date(Date.parse(fromDay) + 62 * 86_400_000).toISOString().slice(0, 10);
    const q = str(field(input, 'query'), 80).toLocaleLowerCase('nl');

    let appointments: Awaited<ReturnType<typeof listAppointments>>;
    let external: Awaited<ReturnType<typeof listExternalEvents>>;
    let calendarName = new Map<string, string>();
    let serviceName = new Map<string, string>();
    try {
      const fromIso = amsterdamToUtc(fromDay, '00:00').toISOString();
      const toIso = amsterdamToUtc(new Date(Date.parse(toDay) + 86_400_000).toISOString().slice(0, 10), '00:00').toISOString();
      const [rows, events, settings] = await Promise.all([listAppointments(fromIso, toIso), listExternalEvents(fromIso, toIso), getWorkshopSettings()]);
      appointments = rows;
      external = events;
      calendarName = new Map(settings.calendars.map((c) => [c.id, c.name]));
      serviceName = new Map(settings.services.map((s) => [s.id, ctx.english ? s.name_en : s.name_nl]));
    } catch (error) {
      if (error instanceof WorkshopUnavailable) return { text: 'De werkplaatsagenda is nu niet te lezen.', href: '/admin/agenda' };
      throw error;
    }

    const matches = (...fields: (string | null | undefined)[]) =>
      !q || fields.some((f) => (f ?? '').toLocaleLowerCase('nl').includes(q));
    const filtered = appointments.filter((a) => matches(a.customer_name, a.kenteken, a.vehicle_make, a.vehicle_model, serviceName.get(a.service_id)));
    const filteredExternal = external.filter((e) => matches(e.title, e.location, e.description));

    const office = ctx.role === 'office';
    const appointmentLine = (a: typeof filtered[number]) => {
      const vehicle = [a.vehicle_make, a.vehicle_model].filter(Boolean).join(' ') || (a.kenteken ?? '');
      return `- ${a.starts_at.slice(0, 16).replace('T', ' ')} · ${a.customer_name}${vehicle ? ` · ${vehicle}` : ''}${a.kenteken ? ` (${a.kenteken})` : ''}`
        + ` · ${serviceName.get(a.service_id) ?? 'dienst onbekend'} · ${calendarName.get(a.calendar_id) ?? ''} · ${a.status}`
        + (office && a.notes ? ` · ${a.notes.slice(0, 80)}` : '');
    };

    if (filtered.length === 0 && filteredExternal.length === 0) {
      return { text: `Geen afspraken van ${fromDay} tot en met ${toDay}${q ? ` voor “${q}”` : ''}.`, href: '/admin/agenda' };
    }
    return {
      text: lines([
        `${filtered.length} afspraak/afspraken en ${filteredExternal.length} geïmporteerde agendapunt(en) van ${fromDay} tot en met ${toDay}${q ? ` voor “${q}”` : ''}:`,
        ...filtered.slice(0, 15).map(appointmentLine),
        ...filteredExternal.slice(0, 10).map((e) => `- ${e.starts_at.slice(0, 16).replace('T', ' ')} · ${e.title} (geïmporteerd)`),
        (filtered.length > 15 || filteredExternal.length > 10) && 'Er zijn meer afspraken dan hierboven staan; vraag naar een kortere periode voor het volledige beeld.',
      ]),
      href: '/admin/agenda',
    };
  },
};

const staff_report: AssistantTool = {
  name: 'staff_report',
  description: 'Een telling of overzicht over een periode: bestellingen, voorraad, financiën, klanten of gesprekken. Gebruik dit voor "hoeveel", "deze maand", "vorige week" en vergelijkingen, niet voor één bestelling of één artikel.',
  roles: ['office', 'warehouse'],
  input_schema: {
    type: 'object',
    properties: {
      intent: { type: 'string', enum: [...reportIntents], description: 'Welk overzicht. stock_report mag ook het magazijn opvragen; de rest is kantoor.' },
      from: { type: 'string', description: 'Eerste dag van de periode, YYYY-MM-DD (Amsterdamse kalenderdag)' },
      to: { type: 'string', description: 'Laatste dag van de periode, YYYY-MM-DD, meegerekend' },
      shop: { type: 'string', enum: [...STAFF_SHOPS] },
      status: { type: 'string', enum: ['open', 'picked', 'shipped', 'cancelled', 'external'], description: 'Alleen bij order_report' },
      category: { type: 'string', description: 'Artikelcategorie zoals in het CRM; een deel van de naam mag' },
      channel: { type: 'string', enum: ['phone', 'whatsapp', 'email', 'web'], description: 'Alleen bij conversation_report' },
    },
    required: ['intent'],
  },
  async run(input, ctx) {
    const intent = reportIntents.find((name) => name === str(field(input, 'intent'))) as ReportIntent | undefined;
    if (!intent) return 'Kies een geldig overzicht.';
    const from = str(field(input, 'from'), 10);
    const to = str(field(input, 'to'), 10) || from;
    if (from && (!DATE.test(from) || !DATE.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to)) || to < from)) {
      return 'De periode is niet duidelijk. Vraag de gebruiker om een begin- en einddatum.';
    }
    const status = ['open', 'picked', 'shipped', 'cancelled', 'external'].find((name) => name === str(field(input, 'status')));
    const query: StaffQuery = {
      topics: [],
      reportCue: true,
      ...(from ? { period: { from, to } } : {}),
      ...(status ? { fulfilment: [status as StaffFulfilment] } : {}),
      ...(STAFF_SHOPS.find((name) => name === str(field(input, 'shop'))) ? { shop: STAFF_SHOPS.find((name) => name === str(field(input, 'shop'))) } : {}),
      ...(str(field(input, 'category'), 60) ? { category: str(field(input, 'category'), 60) } : {}),
      ...(['phone', 'whatsapp', 'email', 'web'].includes(str(field(input, 'channel'))) ? { channel: str(field(input, 'channel')) as StaffQuery['channel'] } : {}),
    };
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam' }).format(new Date());
    return readStaffReport(intent, ctx.english, ctx.role === 'office', query, today);
  },
};

const current_screen: AssistantTool = {
  name: 'current_screen',
  description: 'Welk CRM-scherm de gebruiker open heeft en welk record daar staat. Gebruik dit als de vraag "deze bestelling", "dit artikel" of "deze klant" zegt.',
  roles: ['office', 'warehouse'],
  input_schema: { type: 'object', properties: {} },
  async run(_input, ctx: AssistantContext) {
    if (!ctx.path && !ctx.recordId) return 'Onbekend welk scherm open staat. Vraag de gebruiker om het nummer of de SKU.';
    return lines([
      ctx.path ? `Scherm: ${ctx.path}` : false,
      ctx.recordType ? `Record: ${ctx.recordType} ${ctx.recordId ?? ''}`.trim() : false,
      'Zoek het record met het bijbehorende tool voordat je er iets over zegt.',
    ]);
  },
};

/**
 * Stable order: these definitions are the cached prefix of every request, so
 * the list is written out once here and never sorted or built from a map.
 */
export const readTools: AssistantTool[] = [
  find_order, find_article, staff_report, current_screen,
  customer_account, open_invoices, purchase_status, till_today, pending_counts, webshop_health,
];

/** Not in readTools' own stable order: registered at the end of allTools() (agent.ts), newest tool last, so the cached prefix above it never moves. */
export { workshop_calendar };
