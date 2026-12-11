import { PreviewText } from '@/app/admin/PreviewLanguage';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { WAREHOUSE } from '@/config/install';
import { CRM_PREVIEW } from '@/lib/supabase/env';
import { canBookReturns, requireWarehouseUser, seesPrices } from '@/lib/crmSession';
import { getShopOrder, type ShopOrder } from '@/lib/kfcOrders';
import { readSendcloudTracking } from '@/lib/sendcloudTracking';
import { postnlTrackUrl } from '@/lib/postnl';
import { sampleOrders } from '@/lib/kfcSampleOrders';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { receiveLocations, returnPanel } from '@/lib/kfcReturns';
import { shopCustomerOfOrder } from '@/lib/kfcShopCustomers';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { FulfilmentBadge, OrderLines, OrderNote } from '../OrderParts';
import { InvoiceFromOrder } from '../InvoiceFromOrder';
import { ReturnPanel } from '../ReturnPanel';

// Formatters live here, not in the client module: a server component cannot call a client export.
const WHEN = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' });
const MONEY = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });

export const dynamic = 'force-dynamic';

/** One shop order: what was ordered, what is reserved, pick and ship. */
export default async function OrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tracking?: string }> }) {
  if (!WAREHOUSE || CRM_PREVIEW) notFound();
  const user = await requireWarehouseUser('/admin/bestellingen');
  const { id } = await params;
  // Sample orders (before the first import) link as "<shop>--<number>" and open read-only.
  const sample = !/^[a-f0-9-]{36}$/i.test(id) ? sampleOrder(decodeURIComponent(id)) : null;
  const order = sample ?? (await getShopOrder(id));
  if (!order) notFound();
  // Refund ↔ return per line and "Retour ontvangen" (0132); replaces the plain return form of 0113.
  const returns = sample ? null : await returnPanel(order.id);
  const canBook = canBookReturns(user) && !!returns?.lines.some((line) => line.open > 0 && line.article_code);
  const locations = canBook ? await receiveLocations() : [];
  const prices = seesPrices(user);
  // The buyer and their other orders (0151): an office screen, so only office roles get the link.
  const buyer = !sample && prices ? await shopCustomerOfOrder(order.id) : null;
  // The verkoopfactuur made from this order (migration 0161); office only, and never for a sample.
  const invoice = !sample && prices ? await orderInvoice(order.id) : null;
  const trackingCode = !sample && order.carrier !== 'eigen' ? order.tracking_code : null;
  const viaPostnl = order.carrier === 'postnl';
  const tracking = trackingCode && !viaPostnl && (await searchParams).tracking === '1'
    ? await readSendcloudTracking(trackingCode, process.env.SENDCLOUD_PUBLIC_KEY, process.env.SENDCLOUD_SECRET_KEY) : null;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild variant="ghost" size="sm"><Link href="/admin/orders"><ArrowLeft className="size-4" /> <PreviewText>{"Bestellingen"}</PreviewText></Link></Button>
        <h1 className="text-2xl font-semibold tracking-tight">#{order.number}</h1>
        <span className="text-muted-foreground text-sm">{order.shop} · <PreviewText>Besteld op</PreviewText> <time dateTime={order.created_at}>{WHEN.format(new Date(order.created_at))}</time> · {order.country}</span>
        <FulfilmentBadge value={order.fulfilment} />
      </div>
      <div className="grid gap-4 md:grid-cols-4">
        <Card><CardHeader className="pb-1"><CardTitle className="text-muted-foreground text-xs font-medium uppercase">Verzendadres</CardTitle></CardHeader><CardContent className="text-sm leading-snug">{order.ship_street ? <>{order.ship_company && <div>{order.ship_company}</div>}<div>{order.ship_name}</div><div>{order.ship_street}</div><div>{order.ship_postcode} {order.ship_city}, {order.country}</div>{order.ship_phone && <div className="text-muted-foreground text-xs">{order.ship_phone}</div>}</> : <span className="text-muted-foreground">Niet geïmporteerd</span>}{buyer && <div className="mt-2 text-xs"><Link className="underline underline-offset-2" href={`/admin/klanten/webshop/${buyer.id}`}>Klant: {buyer.name || buyer.email || 'bekijken'}</Link><span className="text-muted-foreground"> · {buyer.orders} {buyer.orders === 1 ? 'bestelling' : 'bestellingen'}</span></div>}</CardContent></Card>
        <Card><CardHeader className="pb-1"><CardTitle className="text-muted-foreground text-xs font-medium uppercase">Webshopstatus</CardTitle></CardHeader><CardContent className="text-lg font-semibold">{order.status}{order.shop_completed_at && <span className="text-muted-foreground block text-xs font-normal">afgerond teruggeschreven</span>}</CardContent></Card>
        <Card><CardHeader className="pb-1"><CardTitle className="text-muted-foreground text-xs font-medium uppercase"><PreviewText>{"Betaald"}</PreviewText></CardTitle></CardHeader><CardContent className="text-lg font-semibold">{order.paid_at ? WHEN.format(new Date(order.paid_at)) : '—'}</CardContent></Card>
        <Card><CardHeader className="pb-1"><CardTitle className="text-muted-foreground text-xs font-medium uppercase"><PreviewText>{"Totaal"}</PreviewText></CardTitle></CardHeader><CardContent className="text-lg font-semibold">{prices ? <>{MONEY.format(order.total_incl_cents / 100)} <span className="text-muted-foreground text-xs font-normal">incl. btw · {MONEY.format(order.total_excl_cents / 100)} excl.</span></> : '—'}</CardContent></Card>
      </div>
      {sample && <p className="text-muted-foreground rounded-lg border border-dashed px-3 py-2 text-xs">Voorbeeldbestelling. Picken en verzenden werken zodra de echte bestellingen van de webshops zijn geïmporteerd.</p>}
      <OrderLines order={order} canAct={!sample} />
      {!sample && <OrderNote order={order} canEdit={prices} />}
      {!sample && prices && <Card>
        <CardHeader className="pb-2"><CardTitle className="text-muted-foreground text-xs font-medium uppercase"><PreviewText>Factuur</PreviewText></CardTitle></CardHeader>
        <CardContent className="text-sm">
          {invoice ? <>
            <Link className="underline underline-offset-2" href={`/admin/facturen/${invoice.id}`}>
              <PreviewText>Factuur</PreviewText>: {invoice.invoice_number ?? 'Concept'} (<PreviewText>open</PreviewText>)
            </Link>
            <span className="text-muted-foreground"> · {invoice.status}</span>
          </> : <InvoiceFromOrder orderId={order.id} />}
        </CardContent>
      </Card>}
      {returns && <ReturnPanel orderId={order.id} panel={returns} locations={locations} canBook={canBook} prices={prices} />}
      {trackingCode && viaPostnl && <p className="text-sm"><a className="underline" target="_blank" rel="noreferrer"
        href={postnlTrackUrl(trackingCode, order.country ?? null, 'ship_postcode' in order ? order.ship_postcode ?? null : null)}>Volg bij PostNL · {trackingCode}</a></p>}
      {trackingCode && !viaPostnl && <Card><CardHeader><CardTitle><PreviewText>Vervoerder volgen</PreviewText></CardTitle></CardHeader>
        <CardContent className="grid gap-2 text-sm">
          {tracking?.state === 'available' ? <>
            {tracking.event ? <p>{tracking.event.status.replaceAll('-', ' ')} · {WHEN.format(new Date(tracking.event.timestamp))}</p>
              : <p><PreviewText>Nog geen vervoerdersgebeurtenis</PreviewText></p>}
            <p>{tracking.expectedDate ? <><PreviewText>Geschatte bezorging</PreviewText> · {tracking.expectedDate}</>
              : <PreviewText>Geen bezorgindicatie</PreviewText>}</p>
            {tracking.link && <a className="underline" href={tracking.link} target="_blank" rel="noreferrer"><PreviewText>Volglink openen</PreviewText></a>}
          </> : tracking && <p><PreviewText>{{
            unconfigured: 'Sendcloud-sleutels ontbreken',
            missing: 'Geen Sendcloud-volggegevens',
            unavailable: 'Vervoerder onbereikbaar',
          }[tracking.state]}</PreviewText></p>}
          <Button className="w-fit" size="sm" variant="outline" asChild><Link href="?tracking=1" prefetch={false}><PreviewText>Volgstatus controleren</PreviewText></Link></Button>
        </CardContent>
      </Card>}
    </div>
  );
}

/**
 * The invoice made from this order, if any. A database without migration 0161
 * has no such column: the screen then simply offers the button, and the POST
 * is what says which migration to run.
 */
async function orderInvoice(orderId: string) {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.from('sales_invoices')
    .select('id, invoice_number, status').eq('shop_order_id', orderId).is('credit_of_invoice_id', null).maybeSingle();
  return data;
}

function sampleOrder(key: string): ShopOrder | null {
  const [shop, number] = key.split('--');
  const found = sampleOrders().find((o) => o.shop === shop && o.number === number);
  if (!found) return null;
  return {
    id: key, shop: found.shop, woo_order_id: Number(found.number) || 0, number: found.number, status: found.status,
    fulfilment: found.status === 'completed' ? 'external' : found.status === 'processing' ? 'open' : 'cancelled',
    created_at: found.created, paid_at: found.status === 'processing' || found.status === 'completed' ? found.created : null,
    shipped_at: null, shop_completed_at: null, country: found.country,
    total_incl_cents: found.totalIncl, total_excl_cents: found.totalExcl, shipping_incl_cents: found.shippingIncl,
    lines: found.lines.map((line, index) => ({ id: `${key}-${index}`, sku: line.sku, article_code: null, name: line.name, quantity: line.quantity, reserved: 0, picked: 0, state: 'open', unit_incl_cents: line.unitIncl })),
  };
}
