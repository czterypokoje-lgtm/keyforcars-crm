import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { IS_KEYFORCARS } from '@/config/install';
import { CRM_PREVIEW } from '@/lib/supabase/env';
import { requireOfficeUser } from '@/lib/crmSession';
import { getShopCustomer } from '@/lib/kfcShopCustomers';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const dynamic = 'force-dynamic';

const DAY = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Amsterdam' });
const MONEY = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });
/** The shop's own word for the order, in Dutch. Unknown (custom) states are shown as they are. */
const STATUS: Record<string, string> = {
  pending: 'Wacht op betaling', 'on-hold': 'In de wacht', processing: 'Betaald', completed: 'Afgerond',
  cancelled: 'Geannuleerd', refunded: 'Terugbetaald', failed: 'Mislukt', trash: 'Verwijderd',
};

/** One webshop customer: who it is and everything they ordered. */
export default async function WebshopCustomerPage({ params }: { params: Promise<{ id: string }> }) {
  if (!IS_KEYFORCARS || CRM_PREVIEW) notFound();
  await requireOfficeUser('/admin/klanten/webshop');
  const found = await getShopCustomer((await params).id);
  if (!found) notFound();
  const { customer, orders, accounts } = found;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild variant="ghost" size="sm"><Link href="/admin/klanten/webshop"><ArrowLeft className="size-4" /> Webshopklanten</Link></Button>
        <h1 className="text-2xl font-semibold tracking-tight">{customer.name || customer.email || customer.phone || 'Onbekend'}</h1>
        {accounts.length > 0 && <Badge variant="secondary">Account op {accounts.join(', ')}</Badge>}
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-1"><CardTitle className="text-muted-foreground text-xs font-medium uppercase">Contact</CardTitle></CardHeader>
          <CardContent className="text-sm leading-snug">
            {customer.company && <div>{customer.company}</div>}
            {customer.email ? <div><a className="underline-offset-2 hover:underline" href={`mailto:${customer.email}`}>{customer.email}</a></div> : <div className="text-muted-foreground">Geen e-mailadres</div>}
            {customer.phone && <div><a className="underline-offset-2 hover:underline" href={`tel:${customer.phone.replace(/[^0-9+]/g, '')}`}>{customer.phone}</a></div>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1"><CardTitle className="text-muted-foreground text-xs font-medium uppercase">Adres</CardTitle></CardHeader>
          <CardContent className="text-sm leading-snug">
            {customer.street || customer.city
              ? <>{customer.street && <div>{customer.street}</div>}<div>{[customer.postcode, customer.city].filter(Boolean).join(' ')}{customer.country ? `, ${customer.country}` : ''}</div></>
              : <span className="text-muted-foreground">Onbekend</span>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1"><CardTitle className="text-muted-foreground text-xs font-medium uppercase">Bestellingen</CardTitle></CardHeader>
          <CardContent className="text-sm leading-snug">
            <div><span className="text-lg font-semibold tabular-nums">{customer.orders}</span> betaald · {MONEY.format(customer.spent_incl_cents / 100)} incl. btw</div>
            <div className="text-muted-foreground text-xs">
              {customer.first_order_at ? `Eerste ${DAY.format(new Date(customer.first_order_at))}` : 'Nog geen bestelling'}
              {customer.last_order_at && ` · laatste ${DAY.format(new Date(customer.last_order_at))}`}
            </div>
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Bestellingen</CardTitle>
          <CardDescription>{orders.length ? 'Nieuwste bovenaan. Terugbetalingen staan op de bestelling zelf.' : 'Deze klant heeft een account in de webshop maar nog niets besteld.'}</CardDescription>
        </CardHeader>
        {orders.length > 0 && (
          <CardContent className="p-0">
            <Table>
              <TableHeader><TableRow><TableHead>Bestelling</TableHead><TableHead>Datum</TableHead><TableHead>Status webshop</TableHead><TableHead className="text-right">Totaal</TableHead></TableRow></TableHeader>
              <TableBody>
                {orders.map((order) => (
                  <TableRow key={order.id}>
                    <TableCell><Link className="font-medium underline-offset-2 hover:underline" href={`/admin/bestellingen/${order.id}`}>#{order.number}</Link><span className="text-muted-foreground block text-xs">{order.shop}</span></TableCell>
                    <TableCell className="whitespace-nowrap text-sm">{DAY.format(new Date(order.created_at))}</TableCell>
                    <TableCell><Badge variant={['cancelled', 'failed', 'trash'].includes(order.status) ? 'outline' : 'secondary'}>{STATUS[order.status] ?? order.status}</Badge></TableCell>
                    <TableCell className="text-right tabular-nums">{MONEY.format(order.total_incl_cents / 100)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        )}
      </Card>
    </div>
  );
}
