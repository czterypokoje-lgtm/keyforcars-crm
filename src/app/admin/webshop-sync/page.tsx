import Link from 'next/link';
import { notFound } from 'next/navigation';
import { IS_KEYFORCARS } from '@/config/install';
import { CRM_PREVIEW } from '@/lib/supabase/env';
import { requireOfficeUser } from '@/lib/crmSession';
import { eventStatus } from '@/lib/kfcWooEvents';
import { syncStatus, type PushMode } from '@/lib/kfcWooStock';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { PushOne, QueueActions, RefreshMapping } from './SyncActions';
import { retryWooEvent } from './actions';
import { RECONCILE_DOWN_MINUTES, RECONCILE_WARN_MINUTES, WEBHOOK_WARN_MINUTES, webshopHealth, type HealthState, type ShopHealth } from './status';

export const dynamic = 'force-dynamic';

const WHEN = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' });
const MODE: Record<PushMode, [string, 'default' | 'secondary' | 'outline' | 'destructive']> = {
  on: ['Live', 'default'], dry: ['Proef (dry run)', 'secondary'], off: ['Uit', 'outline'],
};
const KIND = { push: 'Push', dry_run: 'Proef', mapping: 'Koppelingen' } as const;
const when = (value: string | null | undefined) => (value ? WHEN.format(new Date(value)) : '—');

/* Sync-status: the same facts /api/health serves, in Dutch, with advice. */
const STATE: Record<HealthState, [string, string]> = {
  ok: ['In orde', 'border-emerald-500/20 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'],
  warn: ['Let op', 'border-amber-500/20 bg-amber-500/10 text-amber-600 dark:text-amber-400'],
  down: ['Storing', 'border-destructive/20 bg-destructive/10 text-destructive'],
};
const RETRY: Record<string, string> = {
  done: 'Melding opnieuw verwerkt.',
  ignored: 'Melding overgeslagen: hier hoefde niets mee te gebeuren.',
  failed: 'Opnieuw mislukt. De fout staat hieronder in de tabel.',
  unknown: 'Die melding bestaat niet meer.',
};

/** "12 min geleden", "5 uur geleden", "2 dagen geleden", of "nog nooit". */
const ago = (minutes: number | null): string => {
  if (minutes === null) return 'nog nooit';
  if (minutes < 90) return `${minutes} min geleden`;
  if (minutes < 36 * 60) return `${Math.round(minutes / 60)} uur geleden`;
  return `${Math.round(minutes / 1440)} dagen geleden`;
};

/** What a medewerker should do about this shop, in plain Dutch. */
function advice(shop: ShopHealth): string[] {
  const out: string[] = [];
  if (!shop.configured) {
    out.push('Geen API-sleutel ingesteld: deze webshop levert niets aan en krijgt geen voorraad. Zet WOO_…_KEY en WOO_…_SECRET in Vercel en deploy opnieuw.');
  }
  if (shop.reconcileAgeMinutes === null) {
    out.push('De nachtelijke controle (kfc-reconcile, 03:00) is voor deze webshop nog nooit goed gelopen: staat CRON_SECRET in Vercel en is de cron actief?');
  } else if (shop.reconcileAgeMinutes > RECONCILE_DOWN_MINUTES) {
    out.push(`Laatste geslaagde nachtcontrole ${ago(shop.reconcileAgeMinutes)}: minstens twee nachten gemist. Kijk in Vercel → Logs bij /api/cron/kfc-reconcile.`);
  } else if (shop.reconcileAgeMinutes > RECONCILE_WARN_MINUTES) {
    out.push(`De nachtcontrole van vannacht is niet geslaagd (laatste geslaagde ${ago(shop.reconcileAgeMinutes)}). Eén nacht kan; twee nachten is een storing.`);
  }
  if (shop.reconcileError) out.push(`De laatste nachtcontrole gaf een fout: ${shop.reconcileError}`);
  if (shop.lastWebhookAt === null) {
    out.push('Nog nooit een melding van deze webshop ontvangen: zijn in WooCommerce → Instellingen → Geavanceerd → Webhooks de webhooks order.created en order.updated aangemaakt, met het juiste adres en secret?');
  } else if ((shop.webhookAgeMinutes ?? 0) > WEBHOOK_WARN_MINUTES) {
    out.push(`Geen webhook sinds ${ago(shop.webhookAgeMinutes)}: controleer in WooCommerce → Webhooks of hij is uitgeschakeld na 5 mislukte leveringen.`);
  }
  if (!out.length) out.push('Bestellingen komen binnen en de nachtcontrole liep vannacht.');
  return out;
}

/** Stock push to the WooCommerce shops: per-shop switch, last runs, queue, errors. */
export default async function WebshopSyncPage({ searchParams }: { searchParams: Promise<{ retry?: string }> }) {
  if (!IS_KEYFORCARS || CRM_PREVIEW) notFound();
  await requireOfficeUser('/admin/webshop-sync');
  const [status, events, health, params] = await Promise.all([syncStatus(), eventStatus(), webshopHealth(), searchParams]);
  const anyActive = status.shops.some((shop) => shop.mode !== 'off');
  const retried = params.retry ? RETRY[params.retry] : undefined;
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Webshop-voorraadsync</h1>
        <p className="text-muted-foreground text-sm">
          De CRM-voorraad is leidend. Na elke voorraadwijziging (verkoop, kassa, ontvangst, telling, retour, reservering) gaat het artikel in de wachtrij
          en krijgt elke webshop die het verkoopt het beschikbare aantal: op de plank min reserveringen min busvoorraad.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            Sync-status
            <Badge variant="outline" className={STATE[health.ok ? 'ok' : 'down'][1]}>{health.ok ? 'Alles in orde' : 'Aandacht nodig'}</Badge>
          </CardTitle>
          <CardDescription>
            Dezelfde controle als <code className="text-xs">/api/health</code>, voor de uptime-monitor. Database{' '}
            {health.database.ok ? 'bereikbaar' : `niet bereikbaar${health.database.code ? ` (${health.database.code})` : ''}`}
            {health.marker.state === 'ok' && ` · database gemarkeerd als ${health.marker.found}`}
            {health.marker.state === 'missing' && ' · deze database heeft nog geen installatiemarkering (migratie 0133): zet de rij in crm_install'}
            {health.marker.state === 'mismatch' && ` · LET OP: database gemarkeerd als ${health.marker.found}, deze installatie is ${health.marker.expected}`}
            {' · '}boekhouding afgesloten tot en met {health.periodLockedUntil ?? 'niets afgesloten'}
            {health.events.givenUp > 0 && ` · ${health.events.givenUp} meldingen opgegeven na 8 pogingen: die komen alleen binnen met de knop Nu opnieuw`}.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-2">
          {health.shops.map((shop) => (
            <div key={shop.shop} className="grid gap-1 rounded-lg border p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{shop.shop}</span>
                <Badge variant="outline" className={STATE[shop.state][1]}>{STATE[shop.state][0]}</Badge>
              </div>
              <span className="text-muted-foreground text-xs">
                Laatste melding {ago(shop.webhookAgeMinutes)}{shop.lastWebhookTopic ? ` (${shop.lastWebhookTopic})` : ''} · {shop.webhooks24h} in 24 uur ·
                {' '}nachtcontrole {ago(shop.reconcileAgeMinutes)}{shop.lastReconcileOrders !== null ? ` (${shop.lastReconcileOrders} bestellingen nagekeken)` : ''}
              </span>
              {advice(shop).map((line) => (
                <span key={line} className={`text-xs ${shop.state === 'ok' ? 'text-muted-foreground' : ''}`}>{line}</span>
              ))}
            </div>
          ))}
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-3">
        {status.shops.map((shop) => (
          <Card key={shop.shop}>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center justify-between text-base">{shop.shop} <Badge variant={MODE[shop.mode][1]}>{MODE[shop.mode][0]}</Badge></CardTitle>
              <CardDescription>{shop.configured ? `WOO_…_STOCK_PUSH bepaalt live/proef/uit` : 'Geen API-sleutel ingesteld'}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-2 text-sm">
              <div>Laatste push: {shop.lastPush ? <>{when(shop.lastPush.started_at)} · {shop.lastPush.updated} {shop.lastPush.kind === 'dry_run' ? 'zou bijwerken' : 'bijgewerkt'}{shop.lastPush.failed ? `, ${shop.lastPush.failed} fout` : ''}</> : '—'}</div>
              {shop.lastPush?.error && <div className="text-destructive text-xs">{shop.lastPush.error}</div>}
              <div>
                <Link className="underline-offset-2 hover:underline" href={`/admin/webshop-sync/koppelingen?shop=${shop.shop}`}>{shop.counts.ok} gekoppeld</Link>
                {' · '}<Link className="underline-offset-2 hover:underline" href={`/admin/webshop-sync/koppelingen?shop=${shop.shop}&status=unmapped`}>{shop.counts.unmapped} zonder artikel</Link>
                {' · '}<Link className="underline-offset-2 hover:underline" href={`/admin/webshop-sync/koppelingen?shop=${shop.shop}&status=ambiguous`}>{shop.counts.ambiguous} dubbel</Link>
                {' · '}<Link className="underline-offset-2 hover:underline" href={`/admin/webshop-sync/koppelingen?shop=${shop.shop}&status=no_stock`}>{shop.counts.no_stock} zonder voorraadbeheer</Link>
              </div>
              {shop.errors > 0 && <div className="text-destructive">{shop.errors} producten met een pushfout</div>}
              <div className="text-muted-foreground text-xs">Koppelingen ververst: {when(shop.lastMapping?.finished_at ?? shop.lastMapping?.started_at)}{shop.lastMapping?.error && ` · ${shop.lastMapping.error}`}</div>
              <RefreshMapping shop={shop.shop} configured={shop.configured} />
            </CardContent>
          </Card>
        ))}
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Meldingen van de webshops (webhooks)</CardTitle>
          <CardDescription>
            {events.available ? (
              <>
                Elke melding van een webshop (bestelling, klant, contactformulier) wordt eerst opgeslagen en daarna verwerkt. {events.waiting} in behandeling, {events.failed.length} mislukt
                {events.failed.length > 0 && ' (worden vanzelf opnieuw geprobeerd)'}.{' '}
                <Link className="underline underline-offset-2" href="/admin/klanten/webshop">{events.customers} webshopklanten</Link>
                {events.ordersWithoutCustomer > 0 && `, ${events.ordersWithoutCustomer} bestellingen zonder klant (geen e-mail of telefoon, of nog niet gekoppeld)`}.
              </>
            ) : 'Databasemigratie 0151 is nog niet toegepast: meldingen worden direct verwerkt, zonder opslag en zonder herhaalpoging.'}
          </CardDescription>
        </CardHeader>
        {events.available && (
          <CardContent className="grid gap-4">
            <div className="grid gap-2 text-sm md:grid-cols-3">
              {events.shops.map((shop) => (
                <div key={shop.shop}>
                  <span className="font-medium">{shop.shop}</span>
                  <span className="text-muted-foreground block text-xs">
                    {shop.lastAt ? `Laatste melding ${when(shop.lastAt)}${shop.lastTopic ? ` (${shop.lastTopic})` : ''} · ${shop.last24h} in 24 uur` : 'Nog geen melding ontvangen'}
                  </span>
                </div>
              ))}
            </div>
            {retried && <p role="status" className="text-sm">{retried}</p>}
            {events.failed.length > 0 && (
              <Table>
                <TableHeader><TableRow><TableHead>Ontvangen</TableHead><TableHead>Webshop</TableHead><TableHead>Melding</TableHead><TableHead className="text-right">Pogingen</TableHead><TableHead>Volgende poging</TableHead><TableHead>Fout</TableHead><TableHead /></TableRow></TableHeader>
                <TableBody>
                  {events.failed.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="whitespace-nowrap">{when(row.received_at)}</TableCell>
                      <TableCell>{row.shop}</TableCell>
                      <TableCell className="whitespace-nowrap">{row.topic || '—'}{row.resource_id ? ` #${row.resource_id}` : ''}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.attempts}</TableCell>
                      <TableCell className="whitespace-nowrap">{row.attempts >= 8 ? 'Opgegeven' : when(row.next_attempt_at)}</TableCell>
                      <TableCell className="text-muted-foreground max-w-md truncate text-xs" title={row.error ?? ''}>{row.error}</TableCell>
                      <TableCell className="text-right">
                        {/* Veilig om te herhalen: een bestelling overschrijft alleen een oudere kopie, een klant volgt alleen een nieuwere melding. */}
                        <form action={retryWooEvent}>
                          <input type="hidden" name="event" value={row.id} />
                          <Button size="sm" variant="outline" className="h-8">Nu opnieuw</Button>
                        </form>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        )}
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Wachtrij</CardTitle>
          <CardDescription>{status.queue} artikelen in de wachtrij, {status.due} nu aan de beurt{status.retrying.length ? `, ${status.retrying.length} met herhaalpogingen` : ''}.{!anyActive && ' Alle webshops staan uit: de wachtrij blijft staan tot er één aan gaat.'}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <QueueActions anyActive={anyActive} />
          <div className="grid gap-1">
            <span className="text-sm font-medium">Eén artikel nu pushen</span>
            <PushOne anyActive={anyActive} />
          </div>
          {status.retrying.length > 0 && (
            <Table>
              <TableHeader><TableRow><TableHead>Artikel</TableHead><TableHead className="text-right">Pogingen</TableHead><TableHead>Volgende poging</TableHead><TableHead>Fout</TableHead></TableRow></TableHeader>
              <TableBody>
                {status.retrying.map((row) => (
                  <TableRow key={row.article_code}>
                    <TableCell className="font-medium">{row.article_code}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.attempts}</TableCell>
                    <TableCell className="whitespace-nowrap">{when(row.next_attempt_at)}</TableCell>
                    <TableCell className="text-muted-foreground max-w-md truncate text-xs">{row.last_error}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {status.productErrors.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-base">Producten met een pushfout</CardTitle></CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader><TableRow><TableHead>Webshop</TableHead><TableHead>SKU</TableHead><TableHead>Artikel</TableHead><TableHead>Fout</TableHead></TableRow></TableHeader>
              <TableBody>
                {status.productErrors.map((row) => (
                  <TableRow key={`${row.shop}-${row.sku}-${row.article_code}`}>
                    <TableCell>{row.shop}</TableCell><TableCell className="font-medium">{row.sku || '—'}</TableCell>
                    <TableCell>{row.article_code ?? '—'}</TableCell><TableCell className="text-muted-foreground max-w-md truncate text-xs">{row.push_error}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader><CardTitle className="text-base">Laatste runs</CardTitle></CardHeader>
        <CardContent className="p-0">
          {status.runs.length ? <Table>
            <TableHeader><TableRow><TableHead>Wanneer</TableHead><TableHead>Webshop</TableHead><TableHead>Soort</TableHead><TableHead className="text-right">Artikelen</TableHead><TableHead className="text-right">Bijgewerkt</TableHead><TableHead className="text-right">Fout</TableHead><TableHead>Melding</TableHead></TableRow></TableHeader>
            <TableBody>
              {status.runs.map((run) => {
                const preview = (run.detail?.preview as { sku: string; from: number | null; to: number }[] | undefined) ?? [];
                return (
                  <TableRow key={run.id}>
                    <TableCell className="whitespace-nowrap text-sm">{when(run.started_at)}</TableCell>
                    <TableCell>{run.shop}</TableCell>
                    <TableCell>{KIND[run.kind]}</TableCell>
                    <TableCell className="text-right tabular-nums">{run.articles}</TableCell>
                    <TableCell className="text-right tabular-nums">{run.updated}</TableCell>
                    <TableCell className="text-right tabular-nums">{run.failed || '—'}</TableCell>
                    <TableCell className="text-muted-foreground max-w-md text-xs">
                      {run.error && <span className="text-destructive block truncate">{run.error}</span>}
                      {preview.length > 0 && <span className="block truncate">{preview.slice(0, 8).map((p) => `${p.sku}: ${p.from ?? '?'}→${p.to}`).join(', ')}{preview.length > 8 && ' …'}</span>}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table> : <p className="text-muted-foreground px-6 pb-6 text-sm">Nog geen runs.</p>}
        </CardContent>
      </Card>
    </div>
  );
}
