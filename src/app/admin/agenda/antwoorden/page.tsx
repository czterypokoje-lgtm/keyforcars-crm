import { requireOfficeUser } from '@/lib/crmSession';
import { ASSISTANT_KEY_PREFIX } from '@/lib/staffAssistant/knowledge';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { knowledgeView, type KnowledgeView } from '@/lib/workshopKnowledge';
import KnowledgeList, { type LearnedRow } from './KnowledgeList';

export const dynamic = 'force-dynamic';

/**
 * Wat de assistent zelf voorstelde (tool `remember`, prefix `kfc.assistant.`),
 * met het stukje gesprek erbij. Een eigen lezing omdat workshopKnowledge.ts de
 * herkomst-kolommen van 0163 niet selecteert; zonder die migratie is de sectie
 * simpelweg leeg.
 */
async function learnedProposals(): Promise<LearnedRow[]> {
  try {
    const { data, error } = await createSupabaseAdminClient()
      .from('agent_knowledge')
      .select('key, topic, question, answer, rule, source, evidence, proposed_at')
      .like('key', `${ASSISTANT_KEY_PREFIX}%`)
      .eq('status', 'proposed')
      .order('proposed_at', { ascending: false, nullsFirst: false })
      .limit(100);
    if (error) throw error;
    return (data ?? []) as LearnedRow[];
  } catch (error) {
    // Nothing to confirm is not a reason to take the whole screen down.
    console.error('[workshop knowledge] learned', error);
    return [];
  }
}

/*
 * What the phone and WhatsApp assistants may tell a customer: opening hours,
 * what to bring, how long it takes, payment, warranty. Office roles only.
 * Prices are on their own screen (/admin/agenda/prijzen).
 *
 * The team assistant proposes facts here too; nothing it learned is stated
 * until the office confirms it on this screen.
 */
export default async function WorkshopAnswersPage() {
  await requireOfficeUser('/admin/agenda/antwoorden');
  let view: KnowledgeView | null = null;
  let learned: LearnedRow[] = [];
  try {
    [view, learned] = await Promise.all([knowledgeView(), learnedProposals()]);
  } catch (error) {
    console.error('[workshop knowledge]', error);
  }
  return <KnowledgeList initial={view} learned={learned} />;
}
