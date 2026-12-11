import { fitmentVerdict, norm } from './kfcChat/fitment.ts';

/*
 * Which articles belong to this car, from kfc_article_fitments (0134). The
 * rule is the chat's (fitmentVerdict): "fits" only when a listed model's years
 * cover the car; the model listed but the years open or unknown is "check".
 * Pure, so the agenda's suggestions are tested without a database.
 */
export interface FitmentRow { article_code: string; make: string; model: string; year_from: number | null; year_to: number | null }
export type PartVerdict = 'fits' | 'check';

/** The RDW's trade name plus its first word: "ASTRA SPORTS TOURER" is listed as "Astra J". */
export function modelAliases(names: string[]): string[] {
  const first = names[0]?.trim().split(/\s+/)[0] ?? '';
  return [...new Set(first.length >= 3 ? [...names, first] : names)].filter(Boolean);
}

export function matchFitments(car: { make: string; year: number }, models: string[], rows: FitmentRow[]): Map<string, PartVerdict> {
  const make = norm(car.make);
  const byArticle = new Map<string, { make: string; model: string; from: number; to: number }[]>();
  for (const row of rows) {
    if (norm(row.make) !== make) continue;
    const list = byArticle.get(row.article_code) ?? [];
    list.push({ make: row.make, model: row.model, from: row.year_from ?? 0, to: row.year_to ?? 9999 });
    byArticle.set(row.article_code, list);
  }
  const out = new Map<string, PartVerdict>();
  for (const [code, fitment] of byArticle) {
    // With the make listed, "unknown" only comes from a matching model whose years cannot settle it.
    const verdicts = models.map((model) => fitmentVerdict({ make: car.make, model, year: car.year }, fitment, {}));
    if (verdicts.includes('fits')) out.set(code, 'fits');
    else if (verdicts.includes('unknown')) out.set(code, 'check');
  }
  return out;
}
