import 'server-only';
import { amsterdamToday } from '@/lib/amsterdamTime';
import { fetchAll } from '@/lib/kfcInventory';
import { allProfiles } from '@/lib/productProfiles';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { listExternalEventLines } from '@/lib/workshopAgenda';
import type { FitmentRow } from '@/lib/workshopFitment';
import { lookupPlatesRdw } from '@/lib/workshopPlates';
import { articleStyle, linePlates, workshopUsage, type UsageArticle, type WorkshopUsage } from '@/lib/workshopUsage';

/*
 * The database and the RDW for the calendar history's parts suggestion
 * (src/lib/workshopUsage.ts holds the rule). Reads only: the calendar lines
 * (0147), the vehicle lists and articles the agenda form suggests from (0134),
 * and the free stock of the articles that come out.
 */

const db = () => createSupabaseAdminClient();

export interface UsageArticleInfo { sku: string; name: string; available: number | null }
export interface LoadedUsage extends WorkshopUsage {
  today: string;
  /** Calendar lines read; 0 means the export was never loaded. */
  lines: number;
  /** Kentekens in those lines: asked at the RDW, known there, and in a group the RDW did not answer for. */
  plates: { asked: number; found: number; unanswered: number };
  /** Rows in kfc_article_fitments; 0 means there is nothing to suggest from. */
  fitments: number;
  /** Name, SKU and free stock of every article in `groups` and `articles`. */
  info: Record<string, UsageArticleInfo>;
}

type ArticleRow = { code: string; sku: string; name: string; category: string };

export async function loadWorkshopUsage(): Promise<LoadedUsage> {
  const today = amsterdamToday();
  const [lines, fitments, rows] = await Promise.all([
    listExternalEventLines(),
    fetchAll<FitmentRow>((from, to) => db().from('kfc_article_fitments')
      .select('article_code, make, model, year_from, year_to').order('id').range(from, to)),
    fetchAll<ArticleRow>((from, to) => db().from('kfc_articles').select('code, sku, name, category').order('code').range(from, to)),
  ]);
  const plates = await lookupPlatesRdw(lines.flatMap((line) => linePlates(line.title)), process.env.RDW_APP_TOKEN?.trim() || undefined, fetch);

  const profiles = new Map(allProfiles().map((profile) => [profile.sku.trim().toUpperCase(), profile]));
  const articles: UsageArticle[] = rows.map((row) => {
    const profile = profiles.get(row.sku.trim().toUpperCase());
    return { code: row.code, name: row.name, category: row.category, style: articleStyle(row, profile ? { kind: profile.facts.kind, specs: profile.specs } : null) };
  });
  const usage = workshopUsage(lines, today, plates.cars, fitments, articles);

  const codes = [...new Set([...usage.groups.flatMap((group) => group.articles), ...usage.articles.map((article) => article.code)])];
  const available = new Map<string, number>();
  for (let at = 0; at < codes.length; at += 200) {
    const { data, error } = await db().from('kfc_stock_position').select('article_code, available').in('article_code', codes.slice(at, at + 200));
    if (error) throw new Error(`kfc_stock_position: ${error.message}`);
    for (const row of data as { article_code: string; available: number }[]) available.set(row.article_code, Number(row.available));
  }
  const byCode = new Map(rows.map((row) => [row.code, row]));
  const info: Record<string, UsageArticleInfo> = {};
  for (const code of codes) {
    const row = byCode.get(code);
    info[code] = { sku: row?.sku ?? '', name: row?.name ?? code, available: available.get(code) ?? null };
  }
  return {
    ...usage, today, lines: lines.length, fitments: fitments.length, info,
    plates: { asked: plates.asked, found: plates.cars.size, unanswered: plates.unanswered },
  };
}
