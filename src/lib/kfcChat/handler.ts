import { getClientIp } from '@/lib/rateLimit';
import { runChatTurn } from './agent';
import { handover } from './facts';
import { CONVERSATION_ID, chatEnabled, validateBody, createIpLimiter, createSpendGuard } from './guards';
import { toE164NL, type ConversationStore } from './store';
import type { CallModel } from './anthropic';
import type { ChatLogLine } from './agent';
import type { ToolDeps } from './tools';
import { SITES } from './site';

/*
 * The request handler behind POST /api/chat, with everything it depends on
 * injected: the route wires the real ones, scripts/check-chat-agent.mts wires
 * fakes. Order matters: the switch first (404 for everyone when off), then the
 * cheap limits, and only then the model.
 */

export const MAX_BODY_BYTES = 40_000;

export interface ChatHandlerConfig {
  env: () => Record<string, string | undefined>;
  ipAllowed: ReturnType<typeof createIpLimiter>;
  spend: ReturnType<typeof createSpendGuard>;
  callModel: CallModel;
  /** The tools' dependencies for this request: the shop follows the request's Origin. */
  depsFor: (ip: string, request: Request) => ToolDeps;
  log?: (line: ChatLogLine) => void;
  /** Where conversations are kept (the CRM), or null when that is not configured. */
  store?: ConversationStore | null;
  /** Runs work after the response has gone out; the route passes Next's `after`. */
  defer?: (work: () => Promise<void>) => void;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export function createChatHandler(cfg: ChatHandlerConfig) {
  return async function POST(request: Request): Promise<Response> {
    if (!chatEnabled(cfg.env())) return new Response(null, { status: 404 });

    const ip = getClientIp(request);
    if (!cfg.ipAllowed(ip)) return json({ error: 'rate_limited' }, 429);

    if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return json({ error: 'too_long' }, 413);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'bad_request' }, 400);
    }
    const checked = validateBody(body);
    if (!checked.ok) return json({ error: checked.error }, checked.status);

    const deps = cfg.depsFor(ip, request);
    const turn = await runChatTurn({
      messages: checked.messages,
      deps,
      callModel: cfg.callModel,
      spend: cfg.spend,
      log: cfg.log,
    });

    // Kept in the CRM after the answer is on its way: a slow or failing database never delays or breaks a reply.
    const { store } = cfg;
    const { conversationId } = checked;
    // Which shop the chat ran on, so the office sees it in Gesprekken: "klapsleutels.nl/product/…".
    const page = `${SITES[deps.site].host}${checked.page ?? ''}`;
    if (store && conversationId) {
      const work = () => store.saveTurn({ conversationId, messages: checked.messages, turn, page });
      if (cfg.defer) cfg.defer(work);
      else await work().catch(() => undefined);
    }

    return json({
      reply: turn.reply,
      products: turn.cards,
      handover: turn.handover ? handover(turn.handover) : null,
      lead: turn.lead,
    });
  };
}

/**
 * POST /api/chat/contact: the customer sent the call-me-back form. The lead
 * itself goes from the browser to the main site's /api/leads (the same door as
 * every other form, so the office alert and the ad click id come with it);
 * this only writes the number on the conversation, which is how the CRM shows
 * the chat next to that lead.
 */
export function createContactHandler(cfg: Pick<ChatHandlerConfig, 'env' | 'ipAllowed' | 'store'>) {
  return async function POST(request: Request): Promise<Response> {
    if (!chatEnabled(cfg.env())) return new Response(null, { status: 404 });
    if (!cfg.ipAllowed(getClientIp(request))) return json({ error: 'rate_limited' }, 429);
    if (Number(request.headers.get('content-length') ?? 0) > 2_000) return json({ error: 'too_long' }, 413);

    let body: { conversationId?: unknown; phone?: unknown } | null;
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return json({ error: 'bad_request' }, 400);
    }
    const id = typeof body?.conversationId === 'string' && CONVERSATION_ID.test(body.conversationId) ? body.conversationId : null;
    const phone = toE164NL(body?.phone);
    if (!id || !phone) return json({ error: 'bad_request' }, 400);

    if (cfg.store) await cfg.store.attachPhone(id, phone).catch(() => undefined);
    return json({ ok: true, kept: Boolean(cfg.store) });
  };
}
