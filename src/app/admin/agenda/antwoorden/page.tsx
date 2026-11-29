import { requireOfficeUser } from '@/lib/crmSession';
import { knowledgeView, type KnowledgeView } from '@/lib/workshopKnowledge';
import KnowledgeList from './KnowledgeList';

export const dynamic = 'force-dynamic';

/*
 * What the phone and WhatsApp assistants may tell a customer: opening hours,
 * what to bring, how long it takes, payment, warranty. Office roles only.
 * Prices are on their own screen (/admin/agenda/prijzen).
 */
export default async function WorkshopAnswersPage() {
  await requireOfficeUser('/admin/agenda/antwoorden');
  let view: KnowledgeView | null = null;
  try {
    view = await knowledgeView();
  } catch (error) {
    console.error('[workshop knowledge]', error);
  }
  return <KnowledgeList initial={view} />;
}
