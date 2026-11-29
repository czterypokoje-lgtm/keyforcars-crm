/*
 * Everything that limits the chat before the model is called: the on/off
 * switch, message size, turns per conversation, requests per IP, and the
 * monthly token ceiling. Pure functions with injected clocks, so they can be
 * checked without a server.
 *
 * v1 keeps the counters in memory. On a serverless host each instance has its
 * own counters, so these limits are a floor, not an exact ceiling: the hard
 * stop on spend is the spend limit set in the Anthropic console.
 */

export const MAX_USER_CHARS = 500;
export const MAX_ASSISTANT_CHARS = 4000;
export const MAX_USER_TURNS = 12;
export const MAX_MESSAGES = 2 * MAX_USER_TURNS;
export const IP_LIMIT_PER_MINUTE = 10;
export const MAX_TOOL_ROUNDS = 5;
// Thinking counts toward this limit too; 1024 left little room for the answer once effort went up for translated replies.
export const MAX_OUTPUT_TOKENS = 2048;
export const DEFAULT_MONTHLY_TOKENS = 50_000_000;

type Env = Record<string, string | undefined>;

/** Off unless both values are set. The route answers 404 when this is false, so the endpoint does not exist for anyone else. */
export function chatEnabled(env: Env): boolean {
  return env.CHAT_AGENT_ENABLED === '1' && Boolean(env.ANTHROPIC_API_KEY?.trim());
}

export function monthlyTokenLimit(env: Env): number {
  const n = Number(env.CHAT_AGENT_MONTHLY_TOKENS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MONTHLY_TOKENS;
}

/* ── requests per IP per minute ───────────────────────────────────────── */

export function createIpLimiter(limit: number, windowMs: number, now: () => number = Date.now) {
  const hits = new Map<string, number[]>();
  return function allow(ip: string): boolean {
    const t = now();
    const recent = (hits.get(ip) ?? []).filter((h) => t - h < windowMs);
    if (recent.length >= limit) {
      hits.set(ip, recent);
      return false;
    }
    recent.push(t);
    hits.set(ip, recent);
    if (hits.size > 5000) {
      for (const [k, v] of hits) if (!v.some((h) => t - h < windowMs)) hits.delete(k);
    }
    return true;
  };
}

/* ── monthly spend guard (tokens) ─────────────────────────────────────── */

export function createSpendGuard(maxTokens: number, now: () => Date = () => new Date()) {
  let month = '';
  let used = 0;
  const roll = () => {
    const m = now().toISOString().slice(0, 7);
    if (m !== month) {
      month = m;
      used = 0;
    }
  };
  return {
    allowed(): boolean {
      roll();
      return used < maxTokens;
    },
    add(tokens: number) {
      roll();
      if (Number.isFinite(tokens) && tokens > 0) used += tokens;
    },
    used(): number {
      roll();
      return used;
    },
  };
}

/* ── request body ─────────────────────────────────────────────────────── */

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** The browser makes one of these per conversation; it is the row's key in the CRM. */
export const CONVERSATION_ID = /^web-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The page the customer was on: a path on this site, nothing else. */
export function cleanPage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const path = value.split(/[?#]/)[0].slice(0, 200);
  return /^\/(?!\/)[\w\-./~%]*$/.test(path) ? path : null;
}

export type BodyCheck =
  | { ok: true; messages: ChatMessage[]; conversationId: string | null; page: string | null }
  | { ok: false; status: 400 | 413 | 429; error: 'bad_request' | 'too_long' | 'too_many_turns' };

/** Control characters out, whitespace tidied. Nothing else is changed: the text is data, never an instruction. */
export function cleanText(s: string): string {
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
}

/**
 * The client sends the whole conversation each time (the server keeps none),
 * so it is checked as hostile: only plain user/assistant text, a user message
 * last, bounded sizes and turns. A "system" role, tool blocks or any other
 * shape is refused, which is what stops a visitor from planting instructions
 * or fake tool results in the history.
 */
export function validateBody(body: unknown): BodyCheck {
  const raw = body && typeof body === 'object' ? (body as { messages?: unknown }).messages : undefined;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_MESSAGES) {
    return Array.isArray(raw) && raw.length > MAX_MESSAGES
      ? { ok: false, status: 429, error: 'too_many_turns' }
      : { ok: false, status: 400, error: 'bad_request' };
  }
  const messages: ChatMessage[] = [];
  for (const m of raw) {
    if (!m || typeof m !== 'object') return { ok: false, status: 400, error: 'bad_request' };
    const { role, content } = m as { role?: unknown; content?: unknown };
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string') {
      return { ok: false, status: 400, error: 'bad_request' };
    }
    const max = role === 'user' ? MAX_USER_CHARS : MAX_ASSISTANT_CHARS;
    if (content.length > max) return { ok: false, status: 413, error: 'too_long' };
    const text = cleanText(content);
    if (!text) return { ok: false, status: 400, error: 'bad_request' };
    messages.push({ role, content: text });
  }
  if (messages[0].role !== 'user' || messages[messages.length - 1].role !== 'user') {
    return { ok: false, status: 400, error: 'bad_request' };
  }
  if (messages.filter((m) => m.role === 'user').length > MAX_USER_TURNS) {
    return { ok: false, status: 429, error: 'too_many_turns' };
  }
  const { conversationId, page } = body as { conversationId?: unknown; page?: unknown };
  return {
    ok: true,
    messages,
    // A missing or malformed id is not an error: the turn is answered, it is just not kept.
    conversationId: typeof conversationId === 'string' && CONVERSATION_ID.test(conversationId) ? conversationId : null,
    page: cleanPage(page),
  };
}
