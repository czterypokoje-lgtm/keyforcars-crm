const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

export function sameMake(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  return s.length >= 4 && l.length - s.length <= 6 && l.startsWith(s); // "mercedes" / "mercedesbenz", not a sentence that starts with a make
}

/**
 * The names a model may go by. The RDW gives the type ("320I", "A 180",
 * "3ER REIHE"); the catalogue lists the family ("3-serie", "A-Klasse").
 */
export function modelNames(make: string, model: string): string[] {
  const names = [model];
  const mk = fold(make);
  const m = model.trim().toUpperCase();
  if (mk === 'bmw') {
    const series = /^(\d)(?:\d{2}|ER\b|-SERIE|\s?SERIE)/.exec(m);
    if (series) names.push(`${series[1]}-serie`);
    const x = /^([XZ]\d)\b/.exec(m);
    if (x) names.push(x[1]);
  }
  if (sameMake(mk, 'mercedes')) {
    const cls = /^([A-Z]{1,3})[\s-]?\d{2,3}/.exec(m) ?? /^([A-Z]{1,3})[\s-]?(?:KLASSE|CLASS)/.exec(m);
    if (cls) names.push(`${cls[1]}-Klasse`);
  }
  return [...new Set(names)];
}
