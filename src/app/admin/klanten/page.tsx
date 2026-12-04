import { PreviewText } from '@/app/admin/PreviewLanguage';
import { IS_KEYFORCARS, STUDIO_UI } from '@/config/install';
import { listCustomers } from '@/lib/kfcReceivables';
import { Customers } from './_components/customers';
import StudioKlanten from './_studio/StudioKlanten';
import type { CustomerRow } from './_studio/data';
import Link from 'next/link';
import { MessageCircle, Phone, Search } from 'lucide-react';
import { requireOfficeUser } from '@/lib/crmSession';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { waLink } from '@/lib/whatsapp';
import { PageHead, Notice } from '../_ui';
import k from './klanten-v2.module.css';

export const dynamic = 'force-dynamic';

const MONEY = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const DATE = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Amsterdam' });

const initials = (name: string | null) =>
  (name ?? '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('') || '?';

/**
 * Every customer once, keyed on the phone number (crm_customers): who they
 * are, how often they asked, what they bought, and a call or WhatsApp away.
 */
export default async function KlantenPage({ searchParams }: { searchParams: Promise<{ q?: string; view?: string }> }) {
  return <>
    <div className="mb-3 flex justify-end gap-4">
      {IS_KEYFORCARS && <Link href="/admin/klanten/webshop" className="text-sm underline underline-offset-4"><PreviewText>Webshopklanten</PreviewText></Link>}
      <Link href="/admin/klanten/relaties" className="text-sm underline underline-offset-4"><PreviewText>Klantaccounts en contactpersonen</PreviewText></Link>
    </div>
    <CustomerList searchParams={searchParams} />
  </>;
}

async function CustomerList({ searchParams }: { searchParams: Promise<{ q?: string; view?: string }> }) {
  if (IS_KEYFORCARS) {
    await requireOfficeUser('/admin/klanten');
    const sp = await searchParams;
    // Filtering happens in the table; ?view=overdue and ?q= only preset it (old links keep working).
    return <Customers rows={await listCustomers()} initialStatus={sp.view === 'overdue' ? 'Vervallen' : undefined} initialQuery={sp.q?.trim()} />;
  }
  await requireOfficeUser('/admin/klanten');

  const { q } = await searchParams;
  const search = (q ?? '').replace(/[,()%*\\]/g, ' ').trim().slice(0, 60);
  const supabase = await createSupabaseServerClient();

  let query = supabase
    .from('crm_customers')
    .select('phone_e164, name, email, first_seen, last_seen, lead_count, sold_count, total_value, consent_marketing, postcode')
    .order('last_seen', { ascending: false })
    .limit(200);

  if (search) {
    query = query.or(
      [`name.ilike.%${search}%`, `email.ilike.%${search}%`, `phone_e164.ilike.%${search}%`, `postcode.ilike.%${search}%`].join(',')
    );
  }

  const { data, error } = await query;

  if (error) {
    const missing = /does not exist|relation|permission denied/i.test(error.message);
    return (
      <>
        <PageHead title="Klanten" />
        <Notice tone="bad">
          Klanten konden niet worden geladen: {error.message}
          {missing && ' — voer supabase/migrations/0006_customers_reports.sql uit.'}
        </Notice>
      </>
    );
  }

  const rows = (data ?? []) as unknown as CustomerRow[];
  // Same rows, same ?q=, same links — a shadcn table instead of the CSS list.
  if (STUDIO_UI) return <StudioKlanten rows={rows} search={search} />;

  const buyers = rows.filter((c) => c.sold_count > 0).length;
  const turnover = rows.reduce((t, c) => t + Number(c.total_value ?? 0), 0);
  const consent = rows.filter((c) => c.consent_marketing).length;

  return (
    <>
      <PageHead
        title="Klanten"
        sub="Iedere klant één keer, herkend aan het telefoonnummer. Klik een naam voor alle aanvragen, klussen en auto's."
      />

      <form className={k.search} method="get" action="/admin/klanten" role="search">
        <Search size={18} aria-hidden="true" />
        <input type="search" name="q" defaultValue={search} placeholder="Zoek op naam, telefoon, e-mail of postcode" aria-label="Zoek klant" />
        <button type="submit"><PreviewText>{"Zoeken"}</PreviewText></button>
        {search && (
          <Link href="/admin/klanten" className={k.clear}>
            <PreviewText>{"Wis"}</PreviewText>
          </Link>
        )}
      </form>

      <div className={k.stats}>
        <div><span><PreviewText>{search ? 'Gevonden' : 'Klanten'}</PreviewText></span><b>{rows.length}</b></div>
        <div><span>Kochten iets</span><b>{buyers}</b></div>
        <div><span><PreviewText>{"Omzet"}</PreviewText></span><b>{MONEY.format(turnover)}</b></div>
        <div><span>Mag gemaild worden</span><b>{consent}</b></div>
      </div>

      {rows.length === 0 ? (
        <p className={k.empty}>{search ? 'Geen klant gevonden met deze zoekterm.' : 'Nog geen klanten met een telefoonnummer.'}</p>
      ) : (
        <ul className={k.list}>
          {rows.map((c) => {
            const href = `/admin/klanten/${encodeURIComponent(c.phone_e164)}`;
            const wa = waLink(c.phone_e164, `Goedendag${c.name ? ` ${c.name.split(' ')[0]}` : ''}, hier Autosleutel24. `);
            return (
              <li key={c.phone_e164} className={k.row}>
                <Link href={href} className={k.who}>
                  <span className={k.avatar}>{initials(c.name)}</span>
                  <span className={k.whoText}>
                    <b>{c.name ?? 'Naam onbekend'}</b>
                    <small>
                      {c.phone_e164}
                      {c.postcode && ` · ${c.postcode}`}
                    </small>
                  </span>
                </Link>
                <span className={k.counts}>
                  <span className={k.chip}>{c.lead_count} aanvra{c.lead_count === 1 ? 'ag' : 'gen'}</span>
                  {c.sold_count > 0 && <span className={`${k.chip} ${k.chipOk}`}>{c.sold_count} <PreviewText>{"verkocht"}</PreviewText></span>}
                </span>
                <span className={k.money}>{MONEY.format(Number(c.total_value ?? 0))}</span>
                <span className={k.last}>{DATE.format(new Date(c.last_seen))}</span>
                <span className={k.actions}>
                  <a href={`tel:${c.phone_e164}`} className={k.iconBtn} aria-label={`Bel ${c.name ?? c.phone_e164}`}>
                    <Phone size={16} />
                  </a>
                  {wa && (
                    <a href={wa} target="_blank" rel="noopener noreferrer" className={k.iconBtn} aria-label={`WhatsApp ${c.name ?? c.phone_e164}`}>
                      <MessageCircle size={16} />
                    </a>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
