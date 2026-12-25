import { installServes } from '@/config/install';
import type { CrmUser } from '@/lib/crmSession';
import { InboxMigrationMissing, listOfficeStaff, loadQueue } from '@/lib/inbox/queueData';
import { CRM_PREVIEW } from '@/lib/supabase/env';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { Inbox } from './Inbox';
import { SAMPLE_STAFF, sampleInbox } from './sample';
import styles from './inbox.module.css';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Gesprekken v2 (CRM_INBOX=v2): the server side of the screen. Reads the
 * queue once for the first paint; the browser keeps it fresh from
 * /api/admin/inbox/queue.
 */
export async function InboxPage({ operator, lead }: { operator: CrmUser; lead?: string }) {
  const canPlan = installServes('/admin/jobs');
  const openLead = lead && UUID.test(lead) ? lead : null;

  if (CRM_PREVIEW) {
    const { payload, timelines } = sampleInbox();
    return (
      <>
        <p className={`${styles.tokens} ${styles.demo}`} role="note">Voorbeeldgegevens. Er is geen database gekoppeld, er wordt niets opgeslagen of verstuurd.</p>
        <Inbox initial={payload} staff={SAMPLE_STAFF} me={{ id: operator.id, email: operator.email }} canPlan={canPlan} demo={timelines} openLead={openLead} />
      </>
    );
  }

  const loaded = await Promise.all([loadQueue(await createSupabaseServerClient()), listOfficeStaff()]).catch((e: unknown) => {
    if (!(e instanceof InboxMigrationMissing)) console.error('[gesprekken] v2 load failed:', e instanceof Error ? e.message : e);
    return { missing: e instanceof InboxMigrationMissing };
  });
  if (!Array.isArray(loaded)) {
    return (
      <div className={`${styles.tokens} ${styles.notice}`} role="alert">
        <b>{loaded.missing ? 'Gesprekken v2 is nog niet klaar voor gebruik' : 'Kon de gesprekken niet laden'}</b>
        {loaded.missing ? (
          <>
            Voer eerst <code>supabase/migrations/0180_inbox_v2.sql</code> uit op deze database, of haal <code>CRM_INBOX=v2</code> weg om het oude scherm terug te krijgen.
          </>
        ) : (
          'Probeer het opnieuw. Blijft dit zo, kijk dan in de serverlog.'
        )}
      </div>
    );
  }
  const [payload, staff] = loaded;
  return <Inbox initial={payload} staff={staff} me={{ id: operator.id, email: operator.email }} canPlan={canPlan} openLead={openLead} />;
}
