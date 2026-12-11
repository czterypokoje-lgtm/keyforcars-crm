import type { SupabaseClient } from '@supabase/supabase-js';
import { jobInvoiceSourcesValid, readJobInvoiceLineSource, type JobInvoiceLineSource } from './jobInvoiceSources.ts';
import { SITE_CONFIG } from '../config/site.config.ts';
import { BRAND, IS_KEYFORCARS } from '../config/install.ts';
import type { CrmUser } from '@/lib/crmSession';

/*
 * One place that writes a concept sales invoice — the one a monteur, the
 * office, or the Teamassistent's create_invoice_concept proposal creates.
 * POST /api/admin/invoices and the assistant's confirm handler both call
 * createSalesInvoice(); /api/admin/invoices/from-order keeps its own insert
 * (see that file's header for why) and /api/admin/invoices/[id]'s edit path
 * keeps its own copy of the same maths on purpose — kept in sync by hand,
 * never by import, so editing a sent invoice can never be changed by a
 * refactor of how a new one is created.
 *
 * validateSalesInvoice() is the pure half (no database): the client name,
 * the lines, the issue date and the totals computed from them. It is
 * exported on its own so tests/unit can prove the money without Supabase —
 * every import above this point is alias-free and database-free on purpose,
 * so node --test can load this file directly (same reason kfcOrderInvoice.ts
 * has none). createSupabaseAdminClient is imported dynamically, below, only
 * inside createSalesInvoice, so loading this module to reach
 * validateSalesInvoice never resolves that chain.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* Blank biller fields fall back to the company's own details — never to the other install's. */
const BILLER_DEFAULTS = IS_KEYFORCARS
  ? { fullName: BRAND.name, email: null, phone: null, kvk: null, btw: null, iban: null }
  : SITE_CONFIG;

export function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function money(value: unknown, allowNegative = false): number | null {
  if (value === null || value === undefined || value === '') return 0;
  const n = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
  return Number.isFinite(n) && (allowNegative || n >= 0) && Math.abs(n) < 100_000_000 ? Math.round(n * 100) / 100 : null;
}

/*
 * sales_invoices.issue_date is what the ledger dates the receivable on and
 * counts the due date from (trigger kfc_post_invoice). A typo there is a
 * receivable that was never due or has been overdue for a year, so the window
 * is narrow: at most a day ahead (a client clock may run early, and Amsterdam
 * can already be a day past UTC), at most two years back. Absent = the column
 * default, today in Amsterdam.
 */
function issueDate(value: unknown): string | null | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T12:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null;
  const days = (date.getTime() - Date.now()) / 86_400_000;
  return days > 1.5 || days < -730 ? null : value;
}

/** The due date the office chose: a calendar date, not before the issue date and at most a year after it. */
function dueDate(value: unknown, issue: string | undefined): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const from = issue ?? new Date().toISOString().slice(0, 10);
  const days = (Date.parse(`${value}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000;
  return Number.isFinite(days) && days >= 0 && days <= 366 ? value : undefined;
}

export interface SalesInvoiceInput {
  client_name?: unknown;
  lines?: unknown;
  issue_date?: unknown;
  due_date?: unknown;
  biller_name?: unknown;
  biller_street?: unknown;
  biller_postcode?: unknown;
  biller_city?: unknown;
  biller_email?: unknown;
  biller_phone?: unknown;
  biller_kvk?: unknown;
  biller_btw?: unknown;
  biller_iban?: unknown;
  customer_id?: unknown;
  client_street?: unknown;
  client_postcode?: unknown;
  client_city?: unknown;
  client_email?: unknown;
  client_phone?: unknown;
  client_btw?: unknown;
  notes?: unknown;
  credit_applied?: unknown;
  technician_id?: unknown;
  job_id?: unknown;
}

interface LineInput extends JobInvoiceLineSource {
  description: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  vatRate: number;
}

function readLine(raw: unknown): LineInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const description = text(r.description, 300);
  if (!description) return null;

  const quantity = money(r.quantity) ?? 0;
  // A negative unit price is a Korting / Afronding line (a webshop coupon, a cent of rounding).
  const unitPrice = money(r.unitPrice, true);
  const discount = money(r.discount) ?? 0;
  const vatRate = money(r.vatRate);
  if (quantity <= 0 || unitPrice === null || vatRate === null) return null;

  const source = readJobInvoiceLineSource(r);
  return source && { description, quantity, unitPrice, discount, vatRate, ...source };
}

export interface ValidatedSalesInvoice {
  clientName: string;
  lines: LineInput[];
  issue: string | undefined;
  subtotal: number;
  vatTotal: number;
}

export type ValidationFailure = { error: string; status: number };

/**
 * The pure half of creating a sales invoice: no database, so this can be
 * proven in tests/unit without Supabase. Client name required; every line
 * needs a description, quantity, price and btw; a discount above its own
 * (positive) line is refused, a negative line (Korting/Afronding) is not; a
 * new invoice never credits money.
 */
export function validateSalesInvoice(input: SalesInvoiceInput): ValidatedSalesInvoice | ValidationFailure {
  const clientName = text(input.client_name, 200);
  if (!clientName) {
    return { error: 'Naam van de klant is verplicht', status: 400 };
  }

  const rawLines = Array.isArray(input.lines) ? input.lines : [];
  const lines = rawLines.map(readLine);
  if (!lines.length || lines.some((l) => l === null)) {
    return { error: 'Elke regel heeft een omschrijving, aantal, prijs en btw nodig', status: 400 };
  }
  const goodLines = lines as LineInput[];

  const issue = issueDate(input.issue_date);
  if (issue === null) {
    return { error: 'Ongeldige factuurdatum', status: 400 };
  }

  /* Totals, computed once here — never taken from the client as a number. */
  let subtotal = 0;
  let vatTotal = 0;
  for (const l of goodLines) {
    const base = l.quantity * l.unitPrice - l.discount;
    /* A discount larger than the (positive) line it sits on would credit money
       through a field meant to reduce one. A negative line is a Korting line. */
    if (l.unitPrice >= 0 && base < 0) {
      return { error: 'Een korting is hoger dan de regel zelf', status: 400 };
    }
    subtotal += base;
    vatTotal += base * (l.vatRate / 100);
  }
  /* A new invoice never credits money: that is a creditfactuur (POST /api/admin/invoices/<id>/credit). */
  if (subtotal < 0) {
    return { error: 'Het factuurtotaal is negatief. Maak een creditfactuur op de oorspronkelijke factuur.', status: 400 };
  }
  subtotal = Math.round(subtotal * 100) / 100;
  vatTotal = Math.round(vatTotal * 100) / 100;
  if (subtotal < 0 || vatTotal < 0) {
    return { error: 'De regels leveren een negatief factuurtotaal op', status: 400 };
  }

  return { clientName, lines: goodLines, issue, subtotal, vatTotal };
}

export type CreateSalesInvoiceResult = { id: string; invoiceNumber: string | null } | { error: string; status: number };

/**
 * Create a concept sales invoice: validate, compute totals once (never
 * trusted from the caller as a number), insert the header — falling back
 * without due_date before migration 0144 — then the lines. If the lines fail
 * to save the header is deleted again, rather than left behind empty.
 *
 * Any signed-in CRM role may call this; RLS on sales_invoices (via the
 * `supabase` passed in) is what decides whose invoice this becomes visible to
 * afterwards — same as before this was pulled out of the route.
 */
export async function createSalesInvoice(
  input: SalesInvoiceInput,
  user: CrmUser,
  supabase: SupabaseClient,
): Promise<CreateSalesInvoiceResult> {
  const validated = validateSalesInvoice(input);
  if ('error' in validated) return validated;
  const { clientName, lines: goodLines, issue, subtotal, vatTotal } = validated;

  /* Credit can only settle what is owed — never turn the invoice into a payout. */
  const creditApplied = Math.min(money(input.credit_applied) ?? 0, Math.round((subtotal + vatTotal) * 100) / 100);
  const total = Math.round((subtotal + vatTotal - creditApplied) * 100) / 100;

  let technicianId: string | null = null;
  if (user.role === 'monteur') {
    const { data } = await supabase
      .from('technicians')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();
    technicianId = data?.id ?? null;
  } else {
    const asked = text(input.technician_id, 40);
    technicianId = asked && UUID.test(asked) ? asked : null;
  }

  const jobId = input.job_id;
  let agreedTotal: number | null = null;
  if (jobId != null) {
    if (typeof jobId !== 'string' || !UUID.test(jobId)) {
      return { error: 'Ongeldig job-id', status: 400 };
    }
    const { data: job, error: jobError } = await supabase.from('jobs').select('id, final_price, quoted_price').eq('id', jobId).maybeSingle();
    if (jobError) return { error: 'Klus ophalen mislukt', status: 500 };
    if (!job) return { error: 'Klus niet gevonden', status: 404 };
    agreedTotal = job.final_price ?? job.quoted_price;
  }

  if (goodLines.some((line) => line.job_line_kind)) {
    // Dynamic import: the admin client pulls in env/install checks this file
    // otherwise has no reason to load, and validateSalesInvoice must stay
    // importable on its own (tests/unit) without them.
    const { createSupabaseAdminClient } = await import('./supabase/admin.ts');
    if (!await jobInvoiceSourcesValid(createSupabaseAdminClient(), typeof jobId === 'string' ? jobId : null, goodLines)) {
      return { error: 'Ongeldige koppeling met gebruikte voorraad.', status: 400 };
    }
  }

  if (agreedTotal !== null && goodLines.some((line) => line.job_line_kind) &&
      Math.round((subtotal + vatTotal) * 100) !== Math.round(agreedTotal * 100)) {
    return { error: 'Het factuurtotaal moet overeenkomen met het afgesproken totaal.', status: 409 };
  }

  const due = dueDate(input.due_date, issue ?? undefined);
  const header = {
    ...(issue ? { issue_date: issue } : {}),
    ...(due ? { due_date: due } : {}),
    biller_name: text(input.biller_name, 200) ?? BILLER_DEFAULTS.fullName,
    biller_street: text(input.biller_street, 200),
    biller_postcode: text(input.biller_postcode, 20),
    biller_city: text(input.biller_city, 100),
    biller_email: text(input.biller_email, 200) ?? BILLER_DEFAULTS.email,
    biller_phone: text(input.biller_phone, 40) ?? BILLER_DEFAULTS.phone,
    biller_kvk: text(input.biller_kvk, 40) ?? BILLER_DEFAULTS.kvk,
    biller_btw: text(input.biller_btw, 40) ?? BILLER_DEFAULTS.btw,
    biller_iban: text(input.biller_iban, 40) ?? BILLER_DEFAULTS.iban,
    client_name: clientName,
    // sales_invoices.customer_id exists only on KeyForCars (migration 0093); Autosleutel24's table has no such column.
    ...(IS_KEYFORCARS ? { customer_id: typeof input.customer_id === 'string' && /^[a-f0-9-]{36}$/i.test(input.customer_id) ? input.customer_id : null } : {}),
    client_street: text(input.client_street, 200),
    client_postcode: text(input.client_postcode, 20),
    client_city: text(input.client_city, 100),
    client_email: text(input.client_email, 200),
    client_phone: text(input.client_phone, 40),
    client_btw: text(input.client_btw, 40),
    notes: text(input.notes, 2000),
    credit_applied: creditApplied,
    subtotal,
    vat_total: vatTotal,
    total,
    created_by: user.id,
    technician_id: technicianId,
    job_id: typeof jobId === 'string' ? jobId : null,
  };
  let { data: invoice, error } = await supabase.from('sales_invoices').insert(header).select('id, invoice_number').single();
  // Before migration 0144 the column is not there: save without it rather than refuse the invoice.
  if (error && /due_date/.test(error.message)) {
    const { due_date: _skip, ...withoutDue } = header as typeof header & { due_date?: string };
    void _skip;
    ({ data: invoice, error } = await supabase.from('sales_invoices').insert(withoutDue).select('id, invoice_number').single());
  }

  if (error || !invoice) {
    return {
      error: /does not exist|relation/i.test(error?.message ?? '')
        ? 'Voer supabase/migrations/0032_sales_invoices.sql uit.'
        : `Opslaan mislukt: ${error?.message ?? 'onbekend'}`,
      status: 500,
    };
  }

  const { error: lineError } = await supabase.from('sales_invoice_lines').insert(
    goodLines.map((l, index) => ({
      invoice_id: invoice.id,
      line_no: index,
      description: l.description,
      quantity: l.quantity,
      unit_price: l.unitPrice,
      discount: l.discount,
      vat_rate: l.vatRate,
      job_line_kind: l.job_line_kind,
      job_stock_id: l.job_stock_id,
    }))
  );

  if (lineError) {
    // An empty header is worse than none: delete it rather than leave a
    // concept the office cannot explain sitting in the list.
    await supabase.from('sales_invoices').delete().eq('id', invoice.id);
    return { error: `Factuur aangemaakt, maar regels opslaan mislukte: ${lineError.message}`, status: 500 };
  }

  return { id: invoice.id, invoiceNumber: invoice.invoice_number };
}
