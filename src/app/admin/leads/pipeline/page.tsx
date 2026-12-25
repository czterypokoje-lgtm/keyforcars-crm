import { notFound } from 'next/navigation';
import { INBOX_V2, installServes } from '@/config/install';
import { requireOfficeUser } from '@/lib/crmSession';
import { listOfficeStaff } from '@/lib/inbox/queueData';
import { loadPipeline } from '@/lib/leadPipelineData';
import { CRM_PREVIEW } from '@/lib/supabase/env';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { SAMPLE_STAFF } from '../../gesprekken/_v2/sample';
import styles from '../../gesprekken/_v2/inbox.module.css';
import { PipelineBoard } from './PipelineBoard';
import { samplePipeline } from './sample';

export const dynamic = 'force-dynamic';

/**
 * The lead pipeline (CRM_INBOX=v2): the same leads as the list, standing in
 * the column their status and their job put them in. Moving a card is the same
 * PATCH the list's buttons send; nothing here writes a lead any other way.
 */
export default async function PipelinePage() {
  const operator = await requireOfficeUser('/admin/leads/pipeline');
  if (!INBOX_V2) notFound();
  const canPlan = installServes('/admin/jobs');

  if (CRM_PREVIEW) {
    const { cards, now } = samplePipeline();
    return (
      <>
        <p className={`${styles.tokens} ${styles.demo}`} role="note">Voorbeeldgegevens. Er is geen database gekoppeld, er wordt niets opgeslagen.</p>
        <PipelineBoard initial={cards} now={now} staff={SAMPLE_STAFF} me={operator.id} canPlan={canPlan} demo />
      </>
    );
  }

  const loaded = await Promise.all([loadPipeline(await createSupabaseServerClient()), listOfficeStaff()]).catch((e: unknown) => {
    console.error('[pipeline] load failed:', e instanceof Error ? e.message : e);
    return null;
  });
  if (!loaded) {
    return (
      <div className={`${styles.tokens} ${styles.notice}`} role="alert">
        <b>Kon de pipeline niet laden</b>
        Probeer het opnieuw. Blijft dit zo, kijk dan in de serverlog.
      </div>
    );
  }
  const [{ cards, now }, staff] = loaded;
  return <PipelineBoard initial={cards} now={now} staff={staff} me={operator.id} canPlan={canPlan} />;
}
