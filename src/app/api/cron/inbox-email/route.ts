import { timingSafeEqual } from 'node:crypto';
import { NextResponse, after } from 'next/server';
import { beat, drainEmailEvents, intakeHealth, reconcileReceived } from '@/lib/inbox/emailIntake';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * The safety net behind the Resend webhook (0152), in three steps:
 *   1. reconcile  list what Resend received (default: last 72 hours, ?hours=
 *                 up to 720 = Resend's 30-day retention) and record every mail
 *                 we have no event for;
 *   2. drain      process everything due: new, failed-and-waiting, lease expired;
 *   3. health     counts; Telegram for a mail still failing or given up, for a
 *                 webhook that stopped delivering, for missing configuration,
 *                 and (from the daily run) for a 10-minute run that is not running.
 *   Each caller leaves a heartbeat in inbox_email_monitor (cron:<caller>).
 *
 * Called every 10 minutes by pg_cron (inbox_email_tick, POST) and once a day by
 * vercel.json (GET). Both send `Authorization: Bearer <CRON_SECRET>`.
 * Answers 500 when a step failed, so a broken setup shows up in the logs.
 */
/* Constant-time, so the secret cannot be guessed byte by byte from response times. */
function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function run(request: Request) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: 'CRON_SECRET not configured' }, { status: 503 });
  if (!sameSecret(request.headers.get('authorization') ?? '', `Bearer ${process.env.CRON_SECRET}`)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (!process.env.RESEND_API_KEY) return NextResponse.json({ error: 'RESEND_API_KEY not configured' }, { status: 503 });

  /* pg_cron says who it is; Vercel's cron is a GET with its own user agent; anything else is a person. */
  const caller =
    request.headers.get('x-inbox-caller') === 'pg_cron' ? 'pg_cron' : /vercel-cron/i.test(request.headers.get('user-agent') ?? '') ? 'vercel' : 'manual';
  const asked = Number(new URL(request.url).searchParams.get('hours') ?? '');
  const hours = Number.isFinite(asked) && asked > 0 ? Math.min(720, asked) : 72;
  const result: Record<string, unknown> = { hours, caller };
  let ok = true;

  try {
    result.reconcile = await reconcileReceived({ hours });
  } catch (error) {
    ok = false;
    result.reconcileError = error instanceof Error ? error.message : String(error);
    console.error('[inbox-mail cron] reconcile failed', error);
  }
  try {
    result.processed = await drainEmailEvents({ budgetMs: 200_000, schedule: (task) => after(task) });
  } catch (error) {
    ok = false;
    result.drainError = error instanceof Error ? error.message : String(error);
    console.error('[inbox-mail cron] drain failed', error);
  }
  try {
    result.health = await intakeHealth({ caller });
  } catch (error) {
    ok = false;
    result.healthError = error instanceof Error ? error.message : String(error);
  }
  await beat(`cron:${caller}`, ok, result);
  return NextResponse.json(result, { status: ok ? 200 : 500, headers: { 'Cache-Control': 'no-store' } });
}

export const GET = run;
export const POST = run;
