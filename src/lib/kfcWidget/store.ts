import 'server-only';
import { after } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { recordFormSubmission } from '@/lib/inbox/form';
import { notifyNewLead } from '@/lib/leadNotify';
import { type ShownPrice, type WidgetLead, leadDetails, leadRow } from './lead';
import type { SaveResult } from './handler';
import { insertLead } from './insert';

/**
 * A funnel request becomes a lead, with its details as a note and as a thread
 * in Gesprekken. Only the lead itself decides what the visitor sees: once it is
 * stored, a failing note, thread or alert is logged and nothing more.
 */
export async function saveWidgetLead(lead: WidgetLead, host: string, price: ShownPrice | null): Promise<SaveResult> {
  const db = createSupabaseAdminClient();
  const row = leadRow(lead, host, price);

  const { result, status } = await insertLead(db, row);
  if (result !== 'saved') return result;

  const details = leadDetails(lead, host, price);
  after(async () => {
    const note = Object.entries(details).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n');
    const saved = await db.from('lead_notes').insert({ lead_id: lead.id, body: note.slice(0, 4000), author_email: row.source });
    if (saved.error) console.error(`[widget] note of lead ${lead.id} not saved: ${saved.error.message}`);
    try {
      await notifyNewLead({ ...row, status });
    } catch (cause) {
      console.error(`[widget] alert for lead ${lead.id} failed:`, cause instanceof Error ? cause.message : 'unknown');
    }
    // Last: the assistant's draft answer in Gesprekken can take a minute.
    try {
      await recordFormSubmission({ leadId: lead.id, source: row.source, name: lead.name, phone: lead.phone, email: lead.email, fields: details });
    } catch (cause) {
      console.error(`[widget] inbox thread of lead ${lead.id} failed:`, cause instanceof Error ? cause.message : 'unknown');
    }
  });
  return 'saved';
}
