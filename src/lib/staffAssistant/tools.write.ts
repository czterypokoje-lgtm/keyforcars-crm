import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { parseBinAddress } from '@/lib/kfcBinAddress';
import { validateSalesInvoice, type SalesInvoiceInput } from '@/lib/salesInvoiceCreate';
import type { AssistantTool, ToolOutcome } from './types';

/*
 * The write tools. None of them writes.
 *
 * Each returns a proposal: a Dutch title and summary, the kind, and the
 * payload the confirm handler will need. The route stores it (0162) and the
 * chat shows a button; /api/admin/kfc-staff-chat/confirm re-checks the role
 * and calls the ordinary CRM function. So a prompt injected through an order
 * note or a customer e-mail can at worst put a button in front of a person who
 * then reads what it says.
 *
 * `danger` is true whenever confirming moves money or stock.
 *
 * create_invoice_concept uses src/lib/salesInvoiceCreate.ts (K4): the same
 * function /api/admin/invoices calls, so this proposal's payload is validated
 * here only to show a sensible preview — createSalesInvoice re-validates it
 * for real when confirmed.
 */

const db = () => createSupabaseAdminClient();
const field = (input: unknown, key: string) =>
  input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined;
const str = (value: unknown, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const int = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) ? value : NaN);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const money = (cents: number) => new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' }).format(cents / 100);

/** One invoice from a number ("2026-0042") or an id. Nothing is written. */
async function findInvoice(reference: string) {
  const query = db().from('sales_invoices').select('id, invoice_number, status, client_name, client_email, total');
  const { data } = UUID.test(reference)
    ? await query.eq('id', reference).limit(2)
    : await query.eq('invoice_number', reference).limit(2);
  return data?.length === 1 ? data[0] : null;
}

const draft_customer_reply: AssistantTool = {
  name: 'draft_customer_reply',
  description: 'Stel een antwoord aan een klant op over de status van een bestelling. Verstuurt niets: de tekst komt in de opmaak van Gesprekken te staan zodat iemand hem nakijkt.',
  roles: ['office'],
  input_schema: {
    type: 'object',
    properties: {
      order_number: { type: 'string', description: 'Het bestelnummer waarover het gaat' },
      text: { type: 'string', description: 'De volledige tekst voor de klant, in de taal van de klant. Alleen feiten die uit find_order kwamen.' },
    },
    required: ['order_number', 'text'],
  },
  async run(input): Promise<ToolOutcome> {
    const order = str(field(input, 'order_number'), 20);
    const text = str(field(input, 'text'), 2000);
    if (!text) return { text: 'Geen tekst om voor te stellen.' };
    return {
      text: `Antwoord voorbereid voor bestelling ${order || 'zonder nummer'}. Bevestigen zet de tekst klaar in Gesprekken.`,
      proposal: {
        kind: 'draft_customer_reply',
        title: `Antwoord voor klant over bestelling ${order || '-'}`,
        summary: text.slice(0, 300),
        danger: false,
        payload: { order, text },
      },
    };
  },
};

const create_purchase_order_draft: AssistantTool = {
  name: 'create_purchase_order_draft',
  description: 'Stel een concept-inkooporder voor bij een leverancier. Schrijft niets tot iemand bevestigt.',
  roles: ['office'],
  input_schema: {
    type: 'object',
    properties: {
      supplier: { type: 'string', description: 'Naam van de leverancier zoals in het CRM' },
      expected_on: { type: 'string', description: 'Verwachte leverdatum, YYYY-MM-DD' },
      note: { type: 'string' },
      lines: {
        type: 'array',
        description: 'De regels: per artikel een aantal',
        items: {
          type: 'object',
          properties: {
            article: { type: 'string', description: 'Artikelcode zoals find_article die teruggaf' },
            quantity: { type: 'integer', minimum: 1 },
          },
          required: ['article', 'quantity'],
        },
      },
    },
    required: ['supplier', 'lines'],
  },
  async run(input): Promise<ToolOutcome> {
    const supplier = str(field(input, 'supplier'), 120);
    const raw = Array.isArray(field(input, 'lines')) ? (field(input, 'lines') as unknown[]) : [];
    const lines = raw
      .map((line) => ({ article: str(field(line, 'article'), 40).toUpperCase(), quantity: int(field(line, 'quantity')) }))
      .filter((line) => line.article && line.quantity > 0 && line.quantity <= 10_000);
    if (!supplier || !lines.length) return { text: 'Voor een inkooporder zijn een leverancier en minstens één regel met een aantal nodig.' };
    const expected = str(field(input, 'expected_on'), 10);
    return {
      text: `Concept-inkooporder voorbereid bij ${supplier}: ${lines.length} regel(s). Bevestigen maakt het concept aan.`,
      proposal: {
        kind: 'create_purchase_order_draft',
        title: `Concept-inkooporder bij ${supplier}`,
        summary: lines.map((line) => `${line.quantity}x ${line.article}`).join(', ').slice(0, 300),
        danger: true,
        href: '/admin/inkoop',
        payload: { supplier, expected_on: /^\d{4}-\d{2}-\d{2}$/.test(expected) ? expected : null, note: str(field(input, 'note'), 300) || null, lines },
      },
    };
  },
};

const assign_bin: AssistantTool = {
  name: 'assign_bin',
  description: 'Stel voor om een artikel een vaste lade te geven (adres kast-rij-kolom, bijvoorbeeld A-07-3). Verplaatst niets tot iemand bevestigt.',
  roles: ['office', 'warehouse'],
  input_schema: {
    type: 'object',
    properties: {
      sku: { type: 'string', description: 'SKU of artikelcode' },
      address: { type: 'string', description: 'Het ladeadres, kast-rij-kolom, bijvoorbeeld A-07-3' },
    },
    required: ['sku', 'address'],
  },
  async run(input): Promise<ToolOutcome> {
    const sku = str(field(input, 'sku'), 40).toUpperCase();
    const address = str(field(input, 'address'), 24).toUpperCase();
    if (!sku || !parseBinAddress(address)) return { text: 'Voor een lade zijn een SKU en een geldig adres nodig, bijvoorbeeld A-07-3.' };
    return {
      text: `Voorstel: ${sku} naar lade ${address}. Bevestigen boekt de voorraad over.`,
      proposal: {
        kind: 'assign_bin',
        title: `${sku} naar lade ${address}`,
        summary: 'De voorraad van dit artikel wordt naar deze lade geboekt.',
        danger: true,
        href: '/admin/voorraad',
        payload: { sku, address },
      },
    };
  },
};

const resolve_receipt_deviation: AssistantTool = {
  name: 'resolve_receipt_deviation',
  description: 'Stel voor om een afwijking bij ontvangst af te handelen. Het nummer komt uit purchase_status.',
  roles: ['office'],
  input_schema: {
    type: 'object',
    properties: {
      id: { type: 'integer', description: 'Het nummer van de afwijking' },
      resolution: { type: 'string', enum: ['accept', 'return', 'close_short', 'wait'], description: 'Te veel: accept of return. Te weinig: close_short of wait.' },
      note: { type: 'string' },
    },
    required: ['id', 'resolution'],
  },
  async run(input): Promise<ToolOutcome> {
    const id = int(field(input, 'id'));
    const resolution = ['accept', 'return', 'close_short', 'wait'].find((name) => name === str(field(input, 'resolution')));
    if (!Number.isInteger(id) || !resolution) return { text: 'Voor een afwijking zijn het nummer en een keuze nodig (accept, return, close_short of wait).' };
    return {
      text: `Voorstel: afwijking #${id} afhandelen als ${resolution}. Bevestigen boekt het.`,
      proposal: {
        kind: 'resolve_receipt_deviation',
        title: `Afwijking #${id} afhandelen (${resolution})`,
        summary: 'Dit verandert de voorraad of sluit de regel af.',
        danger: true,
        href: '/admin/inkoop',
        payload: { id, resolution, note: str(field(input, 'note'), 300) || null },
      },
    };
  },
};

const send_invoice_email: AssistantTool = {
  name: 'send_invoice_email',
  description: 'Stel voor om een verkoopfactuur als pdf naar de klant te mailen. Verstuurt niets tot iemand bevestigt; een concept wordt bij het versturen uitgegeven en genummerd.',
  roles: ['office'],
  input_schema: {
    type: 'object',
    properties: { invoice: { type: 'string', description: 'Het factuurnummer' } },
    required: ['invoice'],
  },
  async run(input): Promise<ToolOutcome> {
    const reference = str(field(input, 'invoice'), 60);
    const invoice = reference ? await findInvoice(reference) : null;
    if (!invoice) return { text: `Geen unieke factuur gevonden voor “${reference}”.` };
    if (!invoice.client_email) return { text: `Factuur ${invoice.invoice_number ?? 'concept'} heeft geen e-mailadres van de klant; dat moet eerst op de factuur staan.` };
    return {
      text: `Voorstel: factuur ${invoice.invoice_number ?? 'concept'} mailen naar de klant. Bevestigen verstuurt de mail.`,
      proposal: {
        kind: 'send_invoice_email',
        title: `Factuur ${invoice.invoice_number ?? 'concept'} mailen naar ${invoice.client_name ?? 'de klant'}`,
        summary: `${money(Math.round(Number(invoice.total) * 100))} · status ${invoice.status}. Een concept wordt hiermee uitgegeven en genummerd.`,
        danger: true,
        href: '/admin/facturen/' + invoice.id,
        payload: { id: invoice.id },
      },
    };
  },
};

const create_credit_invoice: AssistantTool = {
  name: 'create_credit_invoice',
  description: 'Stel voor om een verzonden of betaalde factuur te crediteren met een creditfactuur. Een concept wordt aangepast, niet gecrediteerd.',
  roles: ['office'],
  input_schema: {
    type: 'object',
    properties: { invoice: { type: 'string', description: 'Het factuurnummer dat gecrediteerd moet worden' } },
    required: ['invoice'],
  },
  async run(input): Promise<ToolOutcome> {
    const reference = str(field(input, 'invoice'), 60);
    const invoice = reference ? await findInvoice(reference) : null;
    if (!invoice) return { text: `Geen unieke factuur gevonden voor “${reference}”.` };
    if (invoice.status === 'concept') return { text: 'Een concept wordt aangepast of verwijderd, niet gecrediteerd.' };
    return {
      text: `Voorstel: creditfactuur voor ${invoice.invoice_number}. Bevestigen maakt de creditfactuur aan.`,
      proposal: {
        kind: 'create_credit_invoice',
        title: `Creditfactuur voor ${invoice.invoice_number}`,
        summary: `${money(Math.round(Number(invoice.total) * 100))} wordt teruggedraaid met een nieuwe, genummerde creditfactuur.`,
        danger: true,
        href: '/admin/facturen/' + invoice.id,
        payload: { id: invoice.id },
      },
    };
  },
};

/** One kfc_customers row by exact company name (case-insensitive) or id. Nothing is written. */
async function findCustomer(reference: string) {
  const query = db().from('kfc_customers').select('id, company, street, postcode, city').is('merged_into', null).is('anonymised_at', null);
  const { data } = UUID.test(reference) ? await query.eq('id', reference) : await query.ilike('company', reference);
  return data ?? [];
}

const create_invoice_concept: AssistantTool = {
  name: 'create_invoice_concept',
  description: 'Stel een conceptfactuur voor aan een klant. Een concept heeft geen factuurnummer en kan worden verwijderd of aangepast; het wordt pas een echte factuur bij versturen.',
  roles: ['office'],
  input_schema: {
    type: 'object',
    properties: {
      customer: { type: 'string', description: 'Bedrijfsnaam van de klant exact zoals in Klanten, of het klant-id. Hoeft geen cari-hesapklant te zijn — dan alleen de naam.' },
      lines: {
        type: 'array',
        description: 'De regels van de factuur',
        items: {
          type: 'object',
          properties: {
            description: { type: 'string' },
            quantity: { type: 'number' },
            unit_price_excl: { type: 'number', description: 'Prijs per stuk excl. btw. Negatief voor een Korting-regel.' },
            vat_rate: { type: 'number', description: 'Btw-percentage, bijvoorbeeld 21' },
            discount: { type: 'number', description: 'Korting op deze regel, optioneel' },
          },
          required: ['description', 'quantity', 'unit_price_excl', 'vat_rate'],
        },
      },
      notes: { type: 'string' },
    },
    required: ['customer', 'lines'],
  },
  async run(input): Promise<ToolOutcome> {
    const customerQuery = str(field(input, 'customer'), 200);
    if (!customerQuery) return { text: 'Voor een conceptfactuur is een klant nodig.' };

    const matches = await findCustomer(customerQuery);
    if (matches.length > 1) {
      return { text: `Meerdere klanten passen bij “${customerQuery}”: ${matches.map((c) => c.company).join(', ')}. Welke bedoel je?` };
    }
    const customer = matches[0] ?? null;

    const rawLines = Array.isArray(field(input, 'lines')) ? (field(input, 'lines') as unknown[]) : [];
    const draft: SalesInvoiceInput = {
      client_name: customer?.company ?? customerQuery,
      ...(customer ? { customer_id: customer.id, client_street: customer.street, client_postcode: customer.postcode, client_city: customer.city } : {}),
      notes: str(field(input, 'notes'), 2000) || undefined,
      lines: rawLines.map((line) => ({
        description: field(line, 'description'),
        quantity: field(line, 'quantity'),
        unitPrice: field(line, 'unit_price_excl'),
        discount: field(line, 'discount'),
        vatRate: field(line, 'vat_rate'),
      })),
    };

    const validated = validateSalesInvoice(draft);
    if ('error' in validated) return { text: validated.error };

    const totalCents = Math.round((validated.subtotal + validated.vatTotal) * 100);
    const lineSummary = validated.lines.map((l) => `${l.quantity}x ${l.description}`).join(', ');
    return {
      text: `Conceptfactuur voorbereid voor ${validated.clientName}: ${validated.lines.length} regel(s), totaal ${money(totalCents)} incl. btw.`,
      proposal: {
        kind: 'create_invoice_concept',
        title: `Conceptfactuur voor ${validated.clientName}`,
        danger: false,
        summary: `${lineSummary} · totaal ${money(totalCents)} incl. btw`.slice(0, 300),
        href: '/admin/facturen',
        payload: draft,
      },
    };
  },
};

/** Stable order, for the same cache reason as readTools. */
export const writeTools: AssistantTool[] = [
  draft_customer_reply, assign_bin, create_purchase_order_draft,
  resolve_receipt_deviation, send_invoice_email, create_credit_invoice, create_invoice_concept,
];
