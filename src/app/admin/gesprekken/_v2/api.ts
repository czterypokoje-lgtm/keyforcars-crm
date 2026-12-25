/* Gesprekken v2: the browser's calls to the CRM. Every one returns a result instead of throwing, so the UI can undo an optimistic change. */

export type Result<T = Record<string, unknown>> = { ok: true; data: T } | { ok: false; error: string };

async function call<T>(url: string, init?: RequestInit): Promise<Result<T>> {
  try {
    const res = await fetch(url, { ...init, headers: init?.body ? { 'Content-Type': 'application/json' } : undefined, cache: 'no-store' });
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) return { ok: false, error: json.error ?? (res.status === 401 ? 'Niet ingelogd' : 'Mislukt') };
    return { ok: true, data: json as T };
  } catch {
    return { ok: false, error: 'Geen verbinding' };
  }
}

const post = <T,>(url: string, body: unknown) => call<T>(url, { method: 'POST', body: JSON.stringify(body) });

/** Decisions about a customer: assign, snooze, done, note, next step (/api/admin/inbox/contact). */
export const contactAction = (key: string, action: string, extra: Record<string, unknown> = {}) =>
  post('/api/admin/inbox/contact', { key, action, ...extra });

/** Things on one thread: send, draft, mode, read (/api/admin/inbox, unchanged from the old screen). */
export const threadAction = <T = Record<string, unknown>>(threadId: string, action: string, extra: Record<string, unknown> = {}) =>
  post<T>('/api/admin/inbox', { threadId, action, ...extra });

export const patchLead = (id: string, body: Record<string, unknown>) =>
  call(`/api/admin/leads/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });

export const getJson = <T,>(url: string) => call<T>(url);
