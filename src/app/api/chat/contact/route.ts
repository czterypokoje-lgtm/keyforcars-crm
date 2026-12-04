import { createContactHandler } from '@/lib/kfcChat/handler';
import { createIpLimiter } from '@/lib/kfcChat/guards';
import { supabaseStore } from '@/lib/kfcChat/store';
import { chatPreflight, withChatCors } from '@/lib/kfcChat/cors';

/*
 * POST /api/chat/contact: the customer sent the call-me-back form in the chat.
 * Writes their number on the stored conversation (agent_conversations.phone),
 * so the office sees who to call back under Gesprekken. 404 unless the chat is
 * switched on (same switch as /api/chat).
 */
export const dynamic = 'force-dynamic';

const handle = createContactHandler({
  env: () => process.env,
  ipAllowed: createIpLimiter(5, 60_000),
  store: supabaseStore(process.env),
});

export async function POST(request: Request) {
  return withChatCors(request, await handle(request));
}

export function OPTIONS(request: Request) {
  return chatPreflight(request);
}
