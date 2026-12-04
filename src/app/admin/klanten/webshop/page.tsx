import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, Search } from 'lucide-react';
import { IS_KEYFORCARS } from '@/config/install';
import { CRM_PREVIEW } from '@/lib/supabase/env';
import { requireOfficeUser } from '@/lib/crmSession';
import { cleanSearch, listShopCustomers } from '@/lib/kfcShopCustomers';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const dynamic = 'force-dynamic';

const DAY = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Amsterdam' });
const MONEY = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });
const LIMIT = 200;

/** The buyers of the webshops, built from their orders (migration 0151). */
export default async function WebshopCustomersPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  if (!IS_KEYFORCARS || CRM_PREVIEW) notFound();
  await requireOfficeUser('/admin/klanten/webshop');
  const query = cleanSearch((await searchParams).q);
  const { rows, total, available } = await listShopCustomers(query, LIMIT);
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild variant="ghost" size="sm"><Link href="/admin/klanten"><ArrowLeft className="size-4" /> Klanten</Link></Button>
        <h1 className="text-2xl font-semibold tracking-tight">Webshopklanten</h1>
      </div>
      <p className="text-muted-foreground -mt-3 text-sm">
        Iedereen die in een van de webshops heeft besteld, één keer per e-mailadres. De gegevens komen uit de laatste bestelling en
        worden bijgewerkt zodra de webshop een nieuwe of gewijzigde bestelling doorgeeft.
      </p>
      {!available ? (
        <Card><CardHeader><CardTitle className="text-base">Nog niet beschikbaar</CardTitle><CardDescription>Databasemigratie 0151 is nog niet toegepast op deze installatie.</CardDescription></CardHeader></Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{total} {total === 1 ? 'klant' : 'klanten'}{query && ` voor "${query}"`}</CardTitle>
            <CardDescription>{total > rows.length ? `De ${rows.length} laatst geziene staan hieronder; zoek om verder te komen.` : 'Laatst gezien bovenaan.'}</CardDescription>
            <form className="flex max-w-md gap-2 pt-2" action="/admin/klanten/webshop">
              <Input name="q" defaultValue={query} placeholder="Naam, e-mail, telefoon, plaats of postcode" aria-label="Zoek een webshopklant" />
              <Button type="submit" variant="outline"><Search className="size-4" /> Zoek</Button>
            </form>
          </CardHeader>
          <CardContent className={rows.length ? 'p-0' : undefined}>
            {rows.length ? (
              <Table>
                <TableHeader><TableRow>
                  <TableHead>Klant</TableHead><TableHead>Contact</TableHead><TableHead>Plaats</TableHead>
                  <TableHead className="text-right">Bestellingen</TableHead><TableHead className="text-right">Besteed</TableHead>
                  <TableHead>Laatste bestelling</TableHead><TableHead>Webshop</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell>
                        <Link className="font-medium underline-offset-2 hover:underline" href={`/admin/klanten/webshop/${row.id}`}>{row.name || row.email || row.phone || 'Onbekend'}</Link>
                        {row.company && <span className="text-muted-foreground block text-xs">{row.company}</span>}
                      </TableCell>
                      <TableCell className="text-sm">{row.email ?? '—'}{row.phone && <span className="text-muted-foreground block text-xs">{row.phone}</span>}</TableCell>
                      <TableCell className="text-sm">{[row.postcode, row.city].filter(Boolean).join(' ') || '—'}{row.country && row.country !== 'NL' && <span className="text-muted-foreground"> · {row.country}</span>}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.orders}</TableCell>
                      <TableCell className="text-right tabular-nums">{MONEY.format(row.spent_incl_cents / 100)}</TableCell>
                      <TableCell className="whitespace-nowrap text-sm">{row.last_order_at ? DAY.format(new Date(row.last_order_at)) : '—'}</TableCell>
                      <TableCell><div className="flex flex-wrap gap-1">{row.shops.map((shop) => <Badge key={shop} variant="outline">{shop}</Badge>)}</div></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <p className="text-muted-foreground text-sm">{query ? 'Niemand gevonden.' : 'Nog geen webshopklanten. Ze verschijnen bij de eerstvolgende bestelling; bestaande bestellingen worden vannacht gekoppeld.'}</p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
