import { BRAND } from '@/config/install';
import { requireOfficeUser } from '@/lib/crmSession';
import { TEMPLATES } from '@/lib/reportBuilder/catalog';
import { decodeSpec, validateSpec, type ReportSpec } from '@/lib/reportBuilder/spec';
import { PreviewText } from '@/app/admin/PreviewLanguage';
import ReportBuilder from './ReportBuilder';

export const dynamic = 'force-dynamic';
export const metadata = { title: `Rapportbouwer | ${BRAND.name}` };

const FALLBACK: ReportSpec = { dataset: 'sales', group_by: ['article_code'], measures: [{ field: 'revenue_cents', agg: 'sum' }], filters: [], limit: 1000 };

/**
 * /admin/rapporten/bouwer — build a report from any field on any of the six
 * fact views (migration 0166), or start from one of the ten templates. The
 * spec lives in ?s= (ReportBuilder.tsx keeps it there as the user builds),
 * so this page only has to decode what is already in the URL, or fall back
 * to the first template. Office only, like every report that can show cost
 * or margin — searchParams is a Promise in this Next.js version.
 */
export default async function ReportBuilderPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireOfficeUser('/admin/rapporten/bouwer');
  const search = await searchParams;
  const s = typeof search.s === 'string' ? search.s : '';
  const decoded = s ? decodeSpec(s) : null;
  const candidate = decoded && 'spec' in decoded ? decoded.spec : TEMPLATES[0].spec;
  const validated = validateSpec(candidate);
  const initialSpec = 'spec' in validated ? validated.spec : FALLBACK;

  return (
    <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-5 pb-8">
      <header>
        <h1 className="text-3xl font-medium tracking-tight"><PreviewText>Rapportbouwer</PreviewText></h1>
        <p className="text-muted-foreground text-sm">
          <PreviewText>Stel een eigen rapport samen uit elk cijfer in het CRM, of begin bij een sjabloon. Elke keuze is een link die je kunt bewaren of delen.</PreviewText>
        </p>
      </header>
      <ReportBuilder initialSpec={initialSpec} />
    </div>
  );
}
