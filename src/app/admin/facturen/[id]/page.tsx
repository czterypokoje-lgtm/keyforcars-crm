import { PreviewText } from '@/app/admin/PreviewLanguage';
import { IS_KEYFORCARS, STUDIO_UI } from '@/config/install';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { OFFICE_ROLES, requireCrmUser } from '@/lib/crmSession';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import PrintButton from './PrintButton';
import { invoiceDay, invoiceDueDateOf, invoiceDueDay, invoiceToday } from '@/lib/invoiceDue';
import { nextReminderStep, reminderLabel } from '@/lib/invoiceReminder';
import StudioPrintBar from './StudioPrintBar';
import styles from './invoice.module.css';

export const dynamic = 'force-dynamic';

const MONEY = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });
const DATE = new Intl.DateTimeFormat('nl-NL', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Europe/Amsterdam',
});

interface InvoiceLine {
  id: string;
  description: string;
  quantity: number | string;
  unit_price: number | string;
  discount: number | string;
  vat_rate: number | string;
}

interface Invoice {
  id: string;
  invoice_number: string | null;
  issue_date: string;
  due_date?: string | null;
  biller_name: string;
  biller_street: string | null;
  biller_postcode: string | null;
  biller_city: string | null;
  biller_country: string;
  biller_email: string | null;
  biller_phone: string | null;
  biller_kvk: string | null;
  biller_btw: string | null;
  biller_iban: string | null;
  client_name: string;
  client_street: string | null;
  client_postcode: string | null;
  client_city: string | null;
  client_country: string;
  client_email: string | null;
  client_phone: string | null;
  client_btw: string | null;
  credit_applied: number | string;
  notes: string | null;
  subtotal: number | string;
  vat_total: number | string;
  total: number | string;
  status: 'concept' | 'verzonden' | 'betaald';
  paid_at: string | null;
  /** Set on a creditfactuur: the invoice it reverses (0136 / 0155). */
  credit_of_invoice_id?: string | null;
}

/**
 * The invoice itself — a page meant to be printed or saved as a PDF, not
 * just read on screen. Deliberately white regardless of the CRM's dark theme
 * (an admin-nav frame is fine on screen and absent from every print stylesheet
 * anyway): this is the one page in the CRM a customer might actually see.
 */
export default async function FactuurPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireCrmUser('/admin/facturen');
  const { id } = await params;

  const supabase = await createSupabaseServerClient();
  const [{ data: invoice, error }, { data: lines }, { data: creditedWith }, remindersRead] = await Promise.all([
    supabase.from('sales_invoices').select('*').eq('id', id).maybeSingle(),
    supabase
      .from('sales_invoice_lines')
      .select('id, description, quantity, unit_price, discount, vat_rate')
      .eq('invoice_id', id)
      .order('line_no'),
    /* The creditfactuur that reverses this one, if there is one. Before 0155 the
       column does not exist; the error is ignored and nothing is shown. */
    supabase
      .from('sales_invoices')
      .select('id, invoice_number')
      .eq('credit_of_invoice_id', id)
      .order('created_at')
      .limit(1)
      .maybeSingle(),
    /* De verstuurde betalingsherinneringen (0160). Zonder die migratie: geen lijst, geen knop. */
    supabase
      .from('sales_invoice_reminders')
      .select('id, step, sent_at, sent_to')
      .eq('invoice_id', id)
      .order('sent_at'),
  ]);

  if (error || !invoice) notFound();

  const inv = invoice as unknown as Invoice;
  const rows = (lines ?? []) as unknown as InvoiceLine[];
  const credit = Number(inv.credit_applied) || 0;
  /* Deze factuur is zelf een creditfactuur / is al gecrediteerd. */
  const isCredit = !!inv.credit_of_invoice_id;
  const credited = (creditedWith ?? null) as { id: string; invoice_number: string | null } | null;
  const office = !!user.role && OFFICE_ROLES.includes(user.role);
  const canCredit = office && !isCredit && !credited && inv.status !== 'concept';

  /* Herinneringen: alleen kantoor, alleen op een verzonden factuur die niet gecrediteerd is.
     Of hij echt nog openstaat weet de route (grootboek, 0093); die weigert desnoods. */
  const reminders = (remindersRead.error ? [] : remindersRead.data ?? []) as { id: string; step: number; sent_at: string; sent_to: string }[];
  const canRemind = office && !remindersRead.error && !isCredit && !credited && inv.status === 'verzonden';
  const nextReminder = canRemind ? nextReminderStep(reminders.length) : null;
  const overdue = invoiceDueDay(inv) < invoiceDay(invoiceToday());

  return (
    <div className={styles.page}>
      {/* Only the on-screen controls change; the printed sheet below is the same markup in both looks. */}
      {STUDIO_UI
        ? <StudioPrintBar invoiceId={inv.id} status={inv.status} clientEmail={inv.client_email} canCredit={canCredit} credited={!!credited} nextReminder={nextReminder} overdue={overdue} />
        : <PrintButton invoiceId={inv.id} status={inv.status} canCredit={canCredit} credited={!!credited} nextReminder={nextReminder} overdue={overdue} />}

      {/* Wat er aan deze klant is aangemaand. Staat in styles.bar: op papier verborgen, de factuur zelf blijft schoon. */}
      {reminders.length > 0 && (
        <div className={styles.bar}>
          <div style={{ width: '100%', fontSize: 12.5, color: '#4b5563' }}>
            <strong style={{ color: '#374151' }}><PreviewText>{'Verstuurde herinneringen'}</PreviewText></strong>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              {reminders.map((r) => (
                <li key={r.id}>
                  {DATE.format(new Date(r.sent_at))} — <PreviewText>{reminderLabel(r.step)}</PreviewText> → {r.sent_to}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className={styles.sheet} id="invoice-sheet">
        <div className={styles.top}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {/* /logo.png is Autosleutel24's mark; another install prints its own name instead. */}
          {IS_KEYFORCARS
            ? <strong className={styles.logo} style={{ fontSize: 22, letterSpacing: '-0.02em' }}>{inv.biller_name}</strong>
            : <img src="/logo.png" alt={inv.biller_name} className={styles.logo} />}
          <div className={styles.topRight}>
            {/* The sheet is what the customer receives: always Dutch, whatever the interface language. */}
            <h1 className={styles.h1}>
              {isCredit
                ? `Creditfactuur${inv.invoice_number ? ` ${inv.invoice_number}` : ''}`
                : inv.invoice_number ? `Factuur ${inv.invoice_number}` : 'Conceptfactuur'}
            </h1>
            <p className={styles.issueDate}>
              Factuurdatum: <strong>{DATE.format(new Date(inv.issue_date))}</strong>
              {!isCredit && (
                <>
                  <br />
                  Vervaldatum: <strong>{DATE.format(invoiceDueDateOf(inv))}</strong>
                </>
              )}
              {credited && (
                <>
                  <br />
                  Gecrediteerd met{' '}
                  <Link href={`/admin/facturen/${credited.id}`}>
                    <strong>{credited.invoice_number ?? 'creditfactuur'}</strong>
                  </Link>
                </>
              )}
            </p>
          </div>
        </div>

        <div className={styles.parties}>
          <Party
            name={inv.biller_name}
            street={inv.biller_street}
            postcode={inv.biller_postcode}
            city={inv.biller_city}
            country={inv.biller_country}
            email={inv.biller_email}
            phone={inv.biller_phone}
            kvk={inv.biller_kvk}
            btw={inv.biller_btw}
            iban={inv.biller_iban}
            align="left"
          />
          <Party
            name={inv.client_name}
            street={inv.client_street}
            postcode={inv.client_postcode}
            city={inv.client_city}
            country={inv.client_country}
            email={inv.client_email}
            phone={inv.client_phone}
            btw={inv.client_btw}
            align="right"
          />
        </div>

        <table className={styles.lines}>
          <thead>
            <tr>
              <th className={styles.left}>Omschrijving</th>
              <th>Aantal</th>
              <th className={styles.right}>Prijs</th>
              <th className={styles.right}>Korting</th>
              <th className={styles.right}>Btw</th>
              <th className={styles.right}>Totaal</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((line) => {
              const base = Number(line.quantity) * Number(line.unit_price) - Number(line.discount);
              return (
                <tr key={line.id}>
                  <td className={styles.left}>{line.description}</td>
                  <td>{line.quantity}</td>
                  <td className={styles.right}>{MONEY.format(Number(line.unit_price))}</td>
                  <td className={styles.right}>
                    {/* A creditregel carries a negative korting: show it, or the line total reads as a typo. */}
                    {Number(line.discount) !== 0 ? MONEY.format(Number(line.discount)) : '—'}
                  </td>
                  <td className={styles.right}>{Number(line.vat_rate)}%</td>
                  <td className={styles.right}>{MONEY.format(base)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <div className={styles.totalsRow}>
          <div className={styles.notes}>{inv.notes && <p>{inv.notes}</p>}</div>
          <div className={styles.totals}>
            <TotalLine label="Subtotaal" value={MONEY.format(Number(inv.subtotal))} />
            <TotalLine
              label={`Totaal btw`}
              value={MONEY.format(Number(inv.vat_total))}
            />
            <TotalLine
              label="Totaal (EUR)"
              value={MONEY.format(Number(inv.subtotal) + Number(inv.vat_total))}
              rule
            />
            {credit > 0 && (
              <TotalLine label={`Credit toegepast op ${DATE.format(new Date(inv.issue_date))}`} value={MONEY.format(credit)} />
            )}
            <TotalLine label={isCredit ? 'Totaal te crediteren (EUR)' : 'Totaal verschuldigd (EUR)'} value={MONEY.format(Number(inv.total))} final />
            {isCredit ? (
              <p className={styles.paidNote}>Dit bedrag wordt aan u terugbetaald / verrekend.</p>
            ) : inv.status === 'betaald' && inv.paid_at ? (
              <p className={styles.paidNote}>Betaald op {DATE.format(new Date(inv.paid_at))}</p>
            ) : (
              <p className={styles.paidNote}>
                Gelieve te betalen vóór {DATE.format(invoiceDueDateOf(inv))}{inv.biller_iban ? ` op IBAN ${inv.biller_iban}` : ''} t.n.v. {inv.biller_name}{inv.invoice_number ? `, o.v.v. ${inv.invoice_number}` : ''}.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Party({
  name,
  street,
  postcode,
  city,
  country,
  email,
  phone,
  kvk,
  btw,
  iban,
  align,
}: {
  name: string;
  street: string | null;
  postcode: string | null;
  city: string | null;
  country: string;
  email: string | null;
  phone: string | null;
  kvk?: string | null;
  btw: string | null;
  iban?: string | null;
  align: 'left' | 'right';
}) {
  return (
    <div className={align === 'right' ? styles.partyRight : styles.party}>
      <p className={styles.partyName}>{name}</p>
      {street && <p>{street}</p>}
      {(postcode || city) && (
        <p>
          {postcode} {city}
        </p>
      )}
      <p>{country}</p>
      {(email || phone) && (
        <p className={styles.partyGap}>
          {email}
          {email && phone && <br />}
          {phone}
        </p>
      )}
      {(kvk || btw || iban) && (
        <p className={styles.partyGap}>
          {kvk && (
            <>
              KvK: <span className={styles.dim}>{kvk}</span>
              <br />
            </>
          )}
          {btw && (
            <>
              Btw-id: <span className={styles.dim}>{btw}</span>
              {iban && <br />}
            </>
          )}
          {iban && (
            <>
              IBAN: <span className={styles.dim}>{iban}</span>
            </>
          )}
        </p>
      )}
    </div>
  );
}

function TotalLine({
  label,
  value,
  rule,
  final,
}: {
  label: string;
  value: string;
  rule?: boolean;
  final?: boolean;
}) {
  return (
    <div className={final ? styles.totalFinal : rule ? styles.totalRuled : styles.total}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}
