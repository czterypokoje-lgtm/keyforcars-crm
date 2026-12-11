// Which CRM record the staff assistant is looking at, derived from the URL. Pure; see tests/unit/staff-chat-context.test.mjs.
export type StaffChatContext = { path: string; recordType?: string; recordId?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Real pages under /admin/klanten, so not a customer id.
const NOT_A_CUSTOMER = ['relaties', 'webshop', 'nieuw'];

const decode = (value: string) => { try { return decodeURIComponent(value); } catch { return value; } };

export function staffChatContext(pathname: string, search = ''): StaffChatContext {
  const path = pathname.replace(/\/+$/, '') || pathname;
  const [root, section, first, second] = path.split('/').filter(Boolean);
  const at = (recordType: string, recordId?: string) => recordId ? { path, recordType, recordId } : { path, recordType };
  if (root !== 'admin') return { path };
  if (section === 'bestellingen' && UUID.test(first ?? '')) return at('order', first);
  if (section === 'facturen' && UUID.test(first ?? '')) return at('invoice', first);
  if (section === 'voorraad' && (first === 'artikel' || first === 'p') && second) return at('article', decode(second));
  if (section === 'klanten' && first && !NOT_A_CUSTOMER.includes(first)) return at('customer', decode(first));
  if (section === 'inkoop') return at('purchasing');
  if (section === 'gesprekken') {
    const thread = new URLSearchParams(search).get('thread');
    if (thread) return at('conversation', thread);
  }
  return { path };
}
