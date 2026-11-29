import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import type { ChatMessage } from './guards';
import type { ChatTurnResult } from './agent';

/*
 * Where a webshop chat ends up: the CRM's agent_conversations table, the same
 * one the ElevenLabs post-call webhook fills for phone and WhatsApp (CRM repo,
 * supabase/migrations/0044_agent_conversations.sql). The shop already shares
 * that database for orders, so a chat shows up under "Gesprekken" in the CRM
 * with channel "webchat", and joins the customer's lead by phone number once
 * they leave one.
 *
 * One row per conversation, rewritten after every turn. Pure builders up top
 * (checked by scripts/check-chat-agent.mts); the two functions that touch the
 * database are at the bottom and are handed to the handlers by the routes.
 */

export interface ConversationMeta {
  source: 'webshop';
  page: string | null;
  car: string | null;
  tools: string[];
  products: string[];
  handover: string | null;
  callback_form: boolean;
  user_turns: number;
  tokens: number;
  last_outcome: ChatTurnResult['outcome'];
}

export interface ConversationRow {
  conversation_id: string;
  channel: 'webchat';
  status: 'done';
  summary: string;
  /** Same shape ElevenLabs sends, so the CRM screen reads it unchanged. */
  transcript: { role: 'agent' | 'user'; message: string }[];
  metadata: ConversationMeta;
}

/**
 * Card numbers and IBANs out before anything is stored. The prompt already
 * refuses them; this is for the customer who types one anyway.
 */
export function redact(text: string): string {
  return text
    .replace(/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b/g, '[IBAN verwijderd]')
    .replace(/\b\d(?:[ -]?\d){12,18}\b/g, '[nummer verwijderd]');
}

const carLine = (car: ChatTurnResult['car']) =>
  car ? [car.make, car.model, car.year || null].filter(Boolean).join(' ') : null;

/** What is carried over from earlier turns: the car, the tools and products seen so far, a form once shown. */
export function mergeMeta(prev: Partial<ConversationMeta> | null | undefined, next: ConversationMeta): ConversationMeta {
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return {
    ...next,
    page: next.page ?? (typeof prev?.page === 'string' ? prev.page : null),
    car: next.car ?? (typeof prev?.car === 'string' ? prev.car : null),
    tools: [...new Set([...list(prev?.tools), ...next.tools])],
    products: [...new Set([...list(prev?.products), ...next.products])].slice(0, 30),
    handover: next.handover ?? (typeof prev?.handover === 'string' ? prev.handover : null),
    callback_form: next.callback_form || prev?.callback_form === true,
    tokens: next.tokens + (typeof prev?.tokens === 'number' ? prev.tokens : 0),
  };
}

/** One line the office can read in the list without opening the conversation. */
export function summaryOf(meta: ConversationMeta, firstQuestion: string): string {
  const parts = [
    'Webchat KeyForCars',
    meta.car,
    meta.products.length ? `${meta.products.length} producten getoond` : null,
    meta.callback_form ? 'terugbelformulier getoond' : null,
    meta.handover ? `doorverwezen (${meta.handover})` : null,
  ].filter(Boolean);
  const first = firstQuestion.length > 140 ? `${firstQuestion.slice(0, 140)}…` : firstQuestion;
  return `${parts.join(' · ')}. Eerste vraag: "${first}"`;
}

export function buildConversationRow(args: {
  conversationId: string;
  messages: ChatMessage[];
  turn: ChatTurnResult;
  page: string | null;
  prevMeta?: Partial<ConversationMeta> | null;
}): ConversationRow {
  const { conversationId, messages, turn, page } = args;
  const transcript = [
    ...messages.map((m) => ({ role: m.role === 'user' ? ('user' as const) : ('agent' as const), message: redact(m.content) })),
    { role: 'agent' as const, message: redact(turn.reply) },
  ];
  const metadata = mergeMeta(args.prevMeta, {
    source: 'webshop',
    page,
    car: carLine(turn.car),
    tools: turn.tools,
    products: turn.cards.map((c) => c.slug),
    handover: turn.handover,
    callback_form: Boolean(turn.lead),
    user_turns: messages.filter((m) => m.role === 'user').length,
    tokens: turn.tokens,
    last_outcome: turn.outcome,
  });
  const first = messages.find((m) => m.role === 'user')?.content ?? '';
  return {
    conversation_id: conversationId,
    channel: 'webchat',
    status: 'done',
    summary: summaryOf(metadata, redact(first)),
    transcript,
    metadata,
  };
}

/** Dutch numbers to +31…; a foreign number that already starts with + is kept. Same rule as the CRM's toE164NL. */
export function toE164NL(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const digits = raw.replace(/[^\d+]/g, '');
  const count = digits.replace(/\D/g, '').length;
  if (count < 9 || count > 15) return null;
  if (digits.startsWith('00')) return toE164NL(`+${digits.slice(2)}`);
  if (digits.startsWith('+31')) return `+31${digits.slice(3).replace(/^0/, '')}`;
  if (digits.startsWith('+')) return digits;
  if (digits.startsWith('0')) return `+31${digits.slice(1)}`;
  if (digits.startsWith('31')) return `+31${digits.slice(2)}`;
  return null;
}

/* ── the database ─────────────────────────────────────────────────────── */

export interface ConversationStore {
  /** Keep the conversation as it stands after this turn. */
  saveTurn(args: { conversationId: string; messages: ChatMessage[]; turn: ChatTurnResult; page: string | null }): Promise<void>;
  /** The customer left a number in the call-me-back form: put it on the conversation so the CRM can join it to the lead. */
  attachPhone(conversationId: string, phone: string): Promise<void>;
}

type Env = Record<string, string | undefined>;

/**
 * The store on the shop's own Supabase project, or null when it is not
 * configured (local development): the chat then works and keeps nothing.
 * Failures are logged without the conversation text and never reach the customer.
 */
export function supabaseStore(env: Env): ConversationStore | null {
  const url = env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY || env.storage_SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  // The CRM's own admin client: it refuses any database that is not this install's (lib/supabase/installGuard.ts).
  let client: ReturnType<typeof createSupabaseAdminClient> | null = null;
  const db = () => (client ??= createSupabaseAdminClient());
  const table = () => db().from('agent_conversations');

  return {
    async saveTurn({ conversationId, messages, turn, page }) {
      const prev = await table().select('metadata').eq('conversation_id', conversationId).maybeSingle();
      if (prev.error) console.error('chat store: reading the conversation failed:', prev.error.message);
      const row = buildConversationRow({
        conversationId,
        messages,
        turn,
        page,
        prevMeta: (prev.data?.metadata as Partial<ConversationMeta> | null) ?? null,
      });
      // phone and outcome are left out on purpose: attachPhone owns them, and an upsert only touches the columns it is given.
      const { error } = await table().upsert(row, { onConflict: 'conversation_id' });
      if (error) console.error('chat store: saving the conversation failed:', error.message);
    },
    async attachPhone(conversationId, phone) {
      const { error } = await table().upsert(
        { conversation_id: conversationId, channel: 'webchat', phone, outcome: 'success' },
        { onConflict: 'conversation_id' },
      );
      if (error) console.error('chat store: saving the phone number failed:', error.message);
    },
  };
}
