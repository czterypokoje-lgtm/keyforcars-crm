import type { PriceRow } from '../workshopPriceRule.ts';
import {
  type ShownPrice, type WidgetLead, checkLead, cleanCar, cleanKeyType, cleanPlate, isBot, isService, priceFor,
} from './lead.ts';

/*
 * The three calls of the kenteken funnel, with everything outside injected so
 * the whole path can be tested without a network or a database:
 *
 *   POST vehicle  { plate }                                 -> the car (RDW)
 *   POST quote    { service, keyType, make, model, year }   -> a confirmed price or null
 *   POST lead     the whole request                         -> stored in Leads
 *
 * POST everywhere, so a kenteken never ends up in a URL or an access log.
 */

export type PlateAnswer = { ok: true; make: string; model: string; year: number; other?: boolean } | { ok: false; reason: 'not_found' | 'unavailable' | 'invalid' };
export type SaveResult = 'saved' | 'already_saved' | 'too_many';

export interface WidgetDeps {
  /** The shop this request comes from ("klapsleutels.nl"), or null for any other site. */
  hostFor: (request: Request) => string | null;
  /** False when this visitor asked too often for this action. */
  allow: (action: WidgetAction, request: Request) => Promise<boolean>;
  lookupPlate: (plate: string) => Promise<PlateAnswer>;
  /** The confirmed price rows; empty when there are none. */
  prices: () => Promise<PriceRow[]>;
  save: (lead: WidgetLead, host: string, price: ShownPrice | null) => Promise<SaveResult>;
}

export const ACTIONS = ['vehicle', 'quote', 'lead'] as const;
export type WidgetAction = (typeof ACTIONS)[number];
export const MAX_BODY = 8_000;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export function createWidgetHandler(deps: WidgetDeps) {
  /** No price is an ordinary answer; a failing price list must never cost the lead. */
  const priceOrNull = async (...args: [Parameters<typeof priceFor>[1], Parameters<typeof priceFor>[2], Parameters<typeof priceFor>[3]]) => {
    try {
      return priceFor(await deps.prices(), ...args);
    } catch (error) {
      console.error('[widget] price list unavailable:', error instanceof Error ? error.message : 'unknown');
      return null;
    }
  };

  return async function handle(action: string, request: Request): Promise<Response> {
    const known = ACTIONS.find((a) => a === action);
    if (!known) return json({ error: 'not_found' }, 404);
    const host = deps.hostFor(request);
    if (!host) return json({ error: 'forbidden' }, 403);

    const raw = await request.text();
    if (raw.length > MAX_BODY) return json({ error: 'too_long' }, 413);
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      body = parsed as Record<string, unknown>;
    } catch {
      return json({ error: 'bad_request' }, 400);
    }

    if (known === 'vehicle') {
      const plate = cleanPlate(body.plate);
      if (!plate) return json({ error: 'invalid' }, 400);
      if (!(await deps.allow(known, request))) return json({ error: 'rate_limited' }, 429);
      const found = await deps.lookupPlate(plate);
      if (found.ok) return json({ plate, make: found.make, model: found.model, year: found.year || null, ...(found.other && { other: true }) });
      return found.reason === 'unavailable' ? json({ error: 'unavailable' }, 502) : json({ error: 'not_found' }, 404);
    }

    if (known === 'quote') {
      if (!isService(body.service)) return json({ error: 'bad_request' }, 400);
      if (!(await deps.allow(known, request))) return json({ error: 'rate_limited' }, 429);
      return json({ price: await priceOrNull(body.service, cleanKeyType(body.keyType), cleanCar(body)) });
    }

    // A bot gets the answer it hopes for and nothing is stored.
    if (isBot(body)) return json({ ok: true });
    // Checked before the limit: a typing mistake must not use up the visitor's tries.
    const checked = checkLead(body);
    if (!checked.ok) return json({ error: 'invalid', fields: checked.fields }, 400);
    if (!(await deps.allow(known, request))) return json({ error: 'rate_limited' }, 429);
    const { lead } = checked;
    const price = await priceOrNull(lead.service, lead.keyType, lead);
    try {
      const result = await deps.save(lead, host, price);
      if (result === 'too_many') return json({ error: 'rate_limited' }, 429);
      return json({ ok: true, reference: lead.id.slice(0, 8).toUpperCase() });
    } catch (error) {
      console.error('[widget] lead not saved:', error instanceof Error ? error.message : 'unknown');
      return json({ error: 'unavailable' }, 503);
    }
  };
}
