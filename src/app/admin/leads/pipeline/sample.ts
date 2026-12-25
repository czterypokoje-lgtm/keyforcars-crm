import type { PipelineCard } from '@/lib/leadPipelineData';
import { SAMPLE_ME, sampleInbox } from '../../gesprekken/_v2/sample';
import { stageOf } from '@/lib/leadPipeline';

/* Example cards for `next dev` with CRM_PREVIEW=1: the leads behind the example conversations, so both screens tell one story. */
export function samplePipeline(now = Date.now()): { cards: PipelineCard[]; now: number } {
  const { payload } = sampleInbox(now);
  const cards: PipelineCard[] = [];
  for (const c of payload.contacts) {
    if (!c.lead) continue;
    const stage = stageOf(c.lead.status, Boolean(c.job));
    if (!stage) continue;
    cards.push({
      id: c.lead.id,
      name: c.lead.name ?? c.name,
      phone: c.phone,
      brand: c.lead.brand,
      car: c.lead.car,
      kenteken: c.lead.kenteken,
      service: c.lead.service,
      stage,
      value: (stage === 'verkocht' ? c.lead.salePrice : null) ?? c.lead.quotedPrice,
      ownerId: c.assignedTo ?? (stage === 'verkocht' ? SAMPLE_ME : null),
      createdAt: c.lead.createdAt,
      hasJob: Boolean(c.job),
      job: c.job ? { id: c.job.id, date: c.job.date, slot: c.job.slot } : null,
      task: c.task ? { description: c.task.description, dueAt: c.task.dueAt } : null,
      channel: c.lastChannel === 'sms' || c.lastChannel === 'other' ? null : c.lastChannel === 'wabot' ? 'whatsapp' : c.lastChannel,
      waitingSince: c.bucket === 'wacht' ? c.waitingSince : null,
      hasConversation: true,
    });
  }
  return { cards, now };
}
