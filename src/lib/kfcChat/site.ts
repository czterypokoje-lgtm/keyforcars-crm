/*
 * The two KeyForCars webshops the chat runs on, and the company details the
 * chat may state. Every value is published on the shops themselves (footer,
 * /contact/, /klantenservice/, algemene voorwaarden art. 2), checked on
 * 29 Nov 2026. Nothing from the WhatsApp knowledge draft
 * (keyforcars-kennisbank.md) is in here: those answers are not confirmed yet
 * and reach the chat only through agent_knowledge once the owner confirms them.
 */

export type ChatSite = 'klapsleutels' | 'keyforcars';

export const SITES: Record<ChatSite, { host: string; origin: string; label: string; audience: 'consumer' | 'business' }> = {
  // Consumer shop: public prices incl. btw, anyone can order.
  klapsleutels: { host: 'klapsleutels.nl', origin: 'https://www.klapsleutels.nl', label: 'Klapsleutels.nl', audience: 'consumer' },
  // Trade shop: only registered garages see prices and can order.
  keyforcars: { host: 'keyforcars.nl', origin: 'https://www.keyforcars.nl', label: 'Key For Cars', audience: 'business' },
};

/** Which shop a request comes from, by its Origin header. Anything else gets the consumer shop. */
export function siteFromOrigin(origin: string | null): ChatSite {
  if (!origin) return 'klapsleutels';
  try {
    const host = new URL(origin).hostname.replace(/^www\./, '');
    return host === 'keyforcars.nl' ? 'keyforcars' : 'klapsleutels';
  } catch {
    return 'klapsleutels';
  }
}

export const COMPANY = {
  name: 'Key For Cars',
  operator: 'Shoefix V.O.F., handelend als Key For Cars en Klapsleutels.nl',
  kvk: '37114101',
  address: 'Pascalstraat 27, 1704 RE Heerhugowaard',
  phone: '072-5723101',
  phoneTel: '+31725723101',
  email: 'info@keyforcars.nl',
  contactPage: 'https://www.keyforcars.nl/contact/',
  hours: 'ma 10:00–18:00, di t/m vr 09:00–18:00, za 09:00–17:00, zo gesloten',
  services: 'In de werkplaats in Heerhugowaard: sleutels kopiëren, repareren, programmeren, frezen en slijpen.',
  dealer: 'Officieel dealer van Zed-Full, An-San, Tango en Orange5 (Scorpio-LK).',
  trade:
    'Key For Cars (keyforcars.nl) is alleen voor zakelijke klanten: een autobedrijf registreert zich als klant en ziet daarna prijzen en kan bestellen. Particulieren bestellen dezelfde producten via klapsleutels.nl, en zijn welkom in de werkplaats in Heerhugowaard.',
  registerPage: 'https://www.keyforcars.nl/klantenservice/mijn-account/',
} as const;

export const VAT_RATE = 0.21;

export function formatPrice(value: number | null): string {
  if (value == null) return 'op aanvraag';
  return `€${value.toFixed(2).replace('.', ',')}`;
}
