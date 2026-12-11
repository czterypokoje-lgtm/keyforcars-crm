'use client';

import * as React from 'react';
import Link from 'next/link';
import { Calendar, Car, CheckCircle2, Clock, ExternalLink, MapPin, MessageCircle, MoreHorizontal, Package, Phone, PhoneCall, Receipt, Tag, Truck, Wrench, X } from 'lucide-react';

import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { IS_KEYFORCARS } from '@/config/install';
import { getInitials } from '@/lib/utils';
import { waLink } from '@/lib/whatsapp';
import { usePreviewLanguage } from '../../PreviewLanguage';
import type { Conversation } from '../ConversationConsole';
import { insertIntoComposer } from '../InboxComposer';
/* Types only: the module hashes addresses with node:crypto and must stay off the client bundle. */
import type { CustomerContext, CustomerOrder } from '@/lib/kfcCustomerContext';

import { CHANNEL_LABEL, displayName, duration, longDate, OUTCOME_LABEL } from './data';

const LEAD_STATUS: Record<string, string> = { new: 'Nieuw', qualified: 'Gekwalificeerd', contacted: 'Gebeld', sold: 'Verkocht', rejected: 'Afgewezen', duplicate: 'Dubbel' };

function Row({ icon: Icon, label, children }: { icon: typeof Phone; label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <Icon className="text-muted-foreground size-4 shrink-0" />
      <span className="text-muted-foreground text-sm">{label}</span>
      <span className="ml-auto truncate text-sm">{children}</span>
    </div>
  );
}

/**
 * Klantcontext: the webshop orders of the person in this conversation.
 *
 * Matched on the server (/api/admin/inbox/customer) by the SHA-256 of the
 * sender's address, by their phone number and by any order number in the
 * message. When nothing matches it says so and names what was searched —
 * guessing a customer here would put someone else's parcel in a reply.
 */
function ShopOrders({ conversation, onClose }: { conversation: Conversation; onClose?: () => void }) {
  const { t } = usePreviewLanguage();
  /* 'loading' is the first paint, so the effect never announces the load itself.
     The panel is keyed on the conversation, so a switch remounts rather than reset. */
  const [state, setState] = React.useState<'loading' | 'error' | 'ready'>('loading');
  const [data, setData] = React.useState<CustomerContext | null>(null);
  const threadId = conversation.thread?.id;

  React.useEffect(() => {
    const body = threadId ? { threadId } : { conversationId: conversation.id };
    let alive = true;
    fetch('/api/admin/inbox/customer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((json: CustomerContext) => { if (alive) { setData(json); setState('ready'); } })
      .catch(() => { if (alive) setState('error'); });
    return () => { alive = false; };
  }, [conversation.id, threadId]);

  const searched = data
    ? [data.checked.email ? t('e-mailadres') : null, data.checked.phone ? t('telefoonnummer') : null,
       data.checked.numbers.length ? `${t('bestelnummer')} ${data.checked.numbers.join(', ')}` : null].filter(Boolean).join(', ')
    : '';

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 text-sm font-medium"><Package className="size-4" /> {t('Webshopbestellingen')}</div>
      {state === 'loading' && <p className="text-muted-foreground text-xs">{t('Bestellingen zoeken…')}</p>}
      {state === 'error' && <p className="text-destructive text-xs">{t('Bestellingen konden niet worden geladen.')}</p>}
      {state === 'ready' && data && data.orders.length === 0 && (
        <p className="text-muted-foreground text-xs">
          {searched
            ? `${t('Geen bestelling gevonden op')} ${searched}. ${t('We weten dus niet wie dit is.')}`
            : t('Geen e-mailadres, telefoonnummer of bestelnummer in dit gesprek — er is niet gezocht.')}
        </p>
      )}
      {state === 'ready' && data?.orders.map((order) => (
        <OrderCard
          key={order.id}
          order={order}
          /* Only a thread has a reply box; a phone transcript has none to fill. */
          onInsertReply={threadId ? (text) => { insertIntoComposer(threadId, text); onClose?.(); } : undefined}
        />
      ))}
      {state === 'ready' && data?.invoice && (
        <Link href={`/admin/facturen/${data.invoice.id}`} className="flex items-center gap-2 text-xs underline">
          <Receipt className="size-3.5" /> {t('Factuur')} {data.invoice.number}
        </Link>
      )}
    </div>
  );
}

function OrderCard({ order, onInsertReply }: { order: CustomerOrder; onInsertReply?: (text: string) => void }) {
  const { t } = usePreviewLanguage();
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-medium">{order.shop} · {order.number}</span>
        <span className="text-muted-foreground shrink-0">{longDate(order.createdAt)}</span>
      </div>
      <Badge variant="secondary" className="w-fit">{order.statusText}</Badge>
      <ul className="text-muted-foreground grid gap-0.5">
        {order.lines.map((line, i) => <li key={i} className="truncate">{line.name} × {line.quantity}</li>)}
        {order.lines.length === 0 && <li>{t('Geen regels bekend bij deze bestelling.')}</li>}
      </ul>
      {order.tracking && (
        <div className="flex items-center gap-1.5">
          <Truck className="size-3.5 shrink-0" />
          {order.trackUrl
            ? <a href={order.trackUrl} target="_blank" rel="noopener noreferrer" className="truncate underline">{order.carrier} {order.tracking}</a>
            : <span className="truncate">{order.carrier} {order.tracking}</span>}
        </div>
      )}
      {order.openReturn && (
        <p className="text-amber-700 dark:text-amber-400">
          {t('Retour open')}: €{(order.openReturn.refundedCents / 100).toFixed(2)} {t('terugbetaald')}
          {order.openReturn.received ? ` · ${t('deels terug ontvangen')}` : ` · ${t('nog niets terug ontvangen')}`}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {onInsertReply && (
          <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => onInsertReply(order.reply)}>
            {t('Antwoord met orderstatus')}
          </Button>
        )}
        <Button asChild size="sm" variant="ghost" className="h-7 text-xs">
          <Link href={`/admin/bestellingen/${order.id}`}>{t('Open bestelling')}</Link>
        </Button>
      </div>
      <p className="text-muted-foreground">{t('Gevonden op')} {order.matchedBy.join(', ')}</p>
    </div>
  );
}

export function ChatProfileDetails({ conversation, onClose }: { conversation: Conversation; onClose?: () => void }) {
  const { t } = usePreviewLanguage();
  const name = displayName(conversation);
  const { lead, job } = conversation;
  const wa = waLink(conversation.phone, '');

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4">
      <div className="flex items-start gap-3">
        <Avatar size="lg" className="shrink-0">
          <AvatarFallback className="bg-background">{getInitials(name).slice(0, 2)}</AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <div className="truncate leading-5 font-medium">{name}</div>
          <div className="text-muted-foreground truncate text-xs">{lead ? t('Lead') : t('Nog geen lead bij dit nummer')}</div>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label={t('Sluiten')} onClick={onClose}>
          <X />
        </Button>
      </div>

      <div className="flex gap-2">
        <Button size="icon-sm" variant="ghost" aria-label={t('Bellen')} asChild disabled={!conversation.phone}><a href={conversation.phone ? `tel:${conversation.phone}` : undefined}><PhoneCall className="size-3.5" /></a></Button>
        <Button size="icon-sm" variant="ghost" aria-label="WhatsApp" asChild><a href={wa ?? undefined} target="_blank" rel="noopener noreferrer"><MessageCircle className="size-3.5" /></a></Button>
        {/* The term, not always the number: an e-mail or form thread has no phone. */}
        <Button size="icon-sm" variant="ghost" aria-label={t('Leads')} asChild><Link href={`/admin/leads/lijst?q=${encodeURIComponent(conversation.phone || conversation.thread?.email || lead?.name || '')}&dagen=all`}><ExternalLink className="size-3.5" /></Link></Button>
        <Button size="icon-sm" variant="ghost" aria-label={t('Meer')} disabled><MoreHorizontal className="size-3.5" /></Button>
      </div>

      <Tabs defaultValue="details">
        <TabsList variant="line" className="w-full justify-between border-b px-0 **:data-[slot=tabs-trigger]:flex-1">
          <TabsTrigger value="details">{t('Gegevens')}</TabsTrigger>
          <TabsTrigger value="activity" disabled>{t('Activiteit')}</TabsTrigger>
        </TabsList>
      </Tabs>

      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 text-sm">
          <Row icon={Phone} label={t('Telefoon')}>{conversation.phone ?? '—'}</Row>
          <Row icon={MessageCircle} label={t('Kanaal')}>{t(CHANNEL_LABEL[conversation.channel] ?? conversation.channel)}</Row>
          <Row icon={Clock} label={t('Duur')}>{duration(conversation.durationSecs) ?? '—'}</Row>
          <Row icon={CheckCircle2} label={t('Uitkomst')}>
            <Badge variant="secondary">{conversation.outcome ? t(OUTCOME_LABEL[conversation.outcome] ?? conversation.outcome) : '—'}</Badge>
          </Row>
        </div>

        <Separator />

        {/* KeyForCars sells through WooCommerce; on Autosleutel24 there are no shop orders to show. */}
        {IS_KEYFORCARS && (
          <>
            <ShopOrders conversation={conversation} onClose={onClose} />
            <Separator />
          </>
        )}

        <div className="flex flex-col gap-3 text-sm">
          <Row icon={Car} label={t('Auto')}>{lead?.car ?? '—'}</Row>
          <Row icon={Wrench} label={t('Dienst')}>{lead?.service ?? '—'}</Row>
          <Row icon={Tag} label={t('Leadstatus')}>{lead?.status ? <Badge variant="outline">{t(LEAD_STATUS[lead.status] ?? lead.status)}</Badge> : '—'}</Row>
          <Row icon={Calendar} label={t('Lead sinds')}>{lead ? longDate(lead.createdAt) : '—'}</Row>
          <Row icon={MapPin} label={t('Postcode')}>{lead?.postcode ?? '—'}</Row>
        </div>

        <Separator />

        <div className="flex flex-col gap-3 text-sm">
          <Row icon={Calendar} label={t('Afspraak')}>{job?.date ? `${longDate(job.date)}${job.slot ? ` · ${job.slot}` : ''}` : t('Geen')}</Row>
          {job && <Row icon={Wrench} label={t('Klus')}>{[job.service, job.car].filter(Boolean).join(' · ') || '—'}</Row>}
          {job && <Row icon={MapPin} label={t('Plaats')}>{job.city ?? '—'}</Row>}
          {job?.status && <Row icon={CheckCircle2} label={t('Status')}><Badge variant="secondary">{job.status}</Badge></Row>}
        </div>
      </div>
    </div>
  );
}
