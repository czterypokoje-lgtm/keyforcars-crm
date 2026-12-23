import { requireWarehouseUser } from '@/lib/crmSession';
import { amsterdamToday } from '@/lib/amsterdamTime';
import { listExternalEventLines } from '@/lib/workshopAgenda';
import { workshopHistory, type WorkshopHistory } from '@/lib/workshopHistory';
import HistoryView from './HistoryView';

export const dynamic = 'force-dynamic';

/*
 * Werkplaatshistorie: what the workshop did, counted from its own calendar
 * lines (the Google Calendar entries of 0147) per make, model, kind of job and
 * year. Counts only: no names, phone numbers or plates leave the server, so
 * the warehouse roles may see it too.
 */
export default async function WorkshopHistoryPage() {
  await requireWarehouseUser('/admin/agenda/historie');
  let history: WorkshopHistory | null = null;
  try {
    history = workshopHistory(await listExternalEventLines(), amsterdamToday());
  } catch (error) {
    console.error('[workshop history]', error);
  }
  return <HistoryView history={history} />;
}
