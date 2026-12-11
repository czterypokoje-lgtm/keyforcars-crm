import { slugKey } from '../agentKnowledge.ts';

/*
 * Wat de teamassistent weet en wat hij mag leren — de pure helft.
 *
 * Geen database-import: tools.knowledge.ts doet de lees- en schrijfacties en
 * geeft rijen door, zodat tests/unit/assistant-knowledge.test.mjs dit met
 * gewoon Node kan nalopen (zoals agentKnowledge.ts).
 *
 * De regel van 0086 erachter: de assistent stelt een feit voor, het kantoor
 * bevestigt. Alles hieronder gaat over wat er niet in een voorstel mag staan
 * en over welke vijf rijen een vraag het beste beantwoorden.
 */

/** Rijen die de assistent zelf voorstelde. Een eigen prefix onder `kfc.`, zodat het kantoor ze apart ziet. */
export const ASSISTANT_KEY_PREFIX = 'kfc.assistant.';

/**
 * De sleutel van een voorgesteld feit: `kfc.assistant.<slug>`.
 * Dezelfde slug-regels als de rest van de tabel (agentKnowledge.slugKey geeft
 * `other.<slug>` terug voor een onderwerp dat het niet kent; de kop gaat eraf).
 */
export const assistantKey = (fact: string): string =>
  `${ASSISTANT_KEY_PREFIX}${slugKey('other', fact).slice('other.'.length) || 'item'}`;

/* ── wat een voorstel niet mag bevatten ───────────────────────────────── */

/*
 * Deze patronen weigeren, ze redigeren niet: redactExample() in
 * agentKnowledge.ts maakt een klantcitaat schoon, maar een *feit* met een
 * telefoonnummer erin hoort helemaal niet in de kennis van de assistent. Een
 * geredigeerd feit ("bel [phone] voor spoed") zou onbruikbaar zijn.
 */
const EMAIL = /[^\s@<>()]{1,64}@[^\s@<>()]{2,255}\.[a-z]{2,}/i;
/* Internationaal (+31 / 0031) of een Nederlands 0-nummer van tien cijfers. */
const PHONE = /(?:\+|00)\d[\d\s\-().]{7,18}\d|\b0\d(?:[\s-]?\d){8}\b/;
/* Landcode, controlegetal en nog elf tekens rekeningnummer: NL91ABNA0417164300, DE89 3704 ... */
const IBAN = /\b[a-z]{2}\d{2}(?:[ ]?[a-z0-9]){11,30}\b/i;
const CURRENCY = /€|\beur\b|\beuro'?s?\b/i;
/* "prijs", "tarief", "kost" zeggen pas iets over geld als er ook een getal staat. */
const PRICE_WORD = /\b(?:prijs|prijzen|tarief|tarieven|kost|kosten|kostte|bedrag)\b/i;
const SECRET = /\b(?:sk-[a-z0-9_-]{8,}|api[_ -]?keys?|secrets?|tokens?|wachtwoord|password|bearer|private[_ -]?key)\b/i;
/*
 * Een lange brij van letters én cijfers zonder spatie is geen feit maar een
 * sleutel of een hash. Streepjes doen niet mee: "sleutel-bijmaken-met-
 * afstandsbediening" is ook lang en gewoon Nederlands.
 */
const opaque = (fact: string): boolean => {
  const run = /[a-z0-9+/=]{32,}/i.exec(fact)?.[0];
  return !!run && /\d/.test(run) && /[a-z]/i.test(run);
};

export const FACT_MIN = 10;
export const FACT_MAX = 400;

export type FactCheck =
  | { ok: true; fact: string }
  | { ok: false; reason: string };

/**
 * Een feit zoals de assistent het wil onthouden, of de reden waarom niet.
 * De reden is Nederlands: hij komt woordelijk in het antwoord aan de monteur.
 */
export function checkFact(input: unknown): FactCheck {
  if (typeof input !== 'string') return { ok: false, reason: 'Ik kan alleen tekst onthouden.' };
  const fact = input.replace(/\s+/g, ' ').trim();
  if (fact.length < FACT_MIN) return { ok: false, reason: `Dit is te kort om als feit te onthouden (minimaal ${FACT_MIN} tekens).` };
  if (fact.length > FACT_MAX) return { ok: false, reason: `Dit is te lang om als feit te onthouden (maximaal ${FACT_MAX} tekens).` };
  if (EMAIL.test(fact)) return { ok: false, reason: 'Hier staat een e-mailadres in. Contactgegevens horen bij de klant of de leverancier, niet in de kennis van de assistent.' };
  /* Eerst het rekeningnummer: de cijfergroepen van een IBAN hebben ook de vorm van een 06-nummer. */
  if (IBAN.test(fact)) return { ok: false, reason: 'Hier staat een rekeningnummer in. Dat hoort bij de klant of de leverancier, niet in de kennis van de assistent.' };
  if (PHONE.test(fact)) return { ok: false, reason: 'Hier staat een telefoonnummer in. Contactgegevens horen bij de klant of de leverancier, niet in de kennis van de assistent.' };
  if (CURRENCY.test(fact) || (PRICE_WORD.test(fact) && /\d/.test(fact))) {
    return { ok: false, reason: 'Prijzen staan in de prijslijst (/admin/agenda/prijzen), niet in de kennis van de assistent.' };
  }
  if (SECRET.test(fact) || opaque(fact)) return { ok: false, reason: 'Dit lijkt op een wachtwoord of een sleutel. Dat hoort hier niet in.' };
  return { ok: true, fact };
}

/* ── welke rijen een vraag beantwoorden ──────────────────────────────── */

/** De woorden van een vraag: twee tekens of meer, maximaal twaalf. */
export function queryTerms(query: unknown): string[] {
  if (typeof query !== 'string') return [];
  const seen = new Set(
    query.slice(0, 200).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .split(/[^a-z0-9]+/).filter((w) => w.length >= 2)
  );
  return [...seen].slice(0, 12);
}

export interface Rankable {
  /** Stabiel en uniek: de laatste tie-break, zodat dezelfde vraag altijd dezelfde vijf rijen geeft. */
  key: string;
  /** Alles waarin gezocht mag worden, als één tekst. */
  text: string;
  /** Een bevestigde rij gaat voor een voorstel met dezelfde score. */
  confirmed?: boolean;
}

/**
 * De rijen die de vraag het best beantwoorden, hoogste score eerst.
 * Score = het aantal woorden uit de vraag dat erin staat (een heel woord
 * weegt dubbel). Gelijk? Dan bevestigd voor voorstel, en daarna de sleutel.
 * Rijen zonder enige treffer blijven staan als niets treft: de databank deed
 * het zoeken, dit zet alleen de volgorde.
 */
export function rankHits<T extends Rankable>(rows: readonly T[], query: unknown, limit = 5): T[] {
  const terms = queryTerms(query);
  const score = (row: T): number => {
    if (!terms.length) return 0;
    const hay = ` ${row.text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ')} `;
    return terms.reduce((sum, t) => sum + (hay.includes(` ${t} `) ? 2 : hay.includes(t) ? 1 : 0), 0);
  };
  return [...rows]
    .map((row) => ({ row, s: score(row) }))
    .sort((a, b) => b.s - a.s
      || Number(!!b.row.confirmed) - Number(!!a.row.confirmed)
      || a.row.key.localeCompare(b.row.key))
    .slice(0, Math.max(1, limit))
    .map((hit) => hit.row);
}

/* ── handleidingen in stukken ────────────────────────────────────────── */

export const DOC_CHUNK = 1500;

/**
 * Een handleiding in stukken van ongeveer `size` tekens, op een witregel
 * gesplitst zodat een alinea heel blijft. Een alinea die zelf te lang is wordt
 * hard geknipt. Gebruikt door scripts/kfc-seed-assistant-docs.mjs.
 */
export function chunkDoc(body: string, size = DOC_CHUNK): string[] {
  const chunks: string[] = [];
  let current = '';
  const push = () => { if (current.trim()) chunks.push(current.trim()); current = ''; };
  for (const para of String(body ?? '').split(/\n{2,}/)) {
    let block = para.trim();
    if (!block) continue;
    while (block.length > size) {
      push();
      chunks.push(block.slice(0, size).trim());
      block = block.slice(size);
    }
    if (current && current.length + block.length + 2 > size) push();
    current = current ? `${current}\n\n${block}` : block;
  }
  push();
  return chunks;
}

/** De sleutel van een stuk handleiding: 'inkoopfacturen-3' voor docs/inkoopfacturen.md. */
export const docSlug = (file: string, index: number): string =>
  `${file.replace(/^.*\//, '').replace(/\.md$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'doc'}-${index + 1}`;

/** De kop van een stuk: de eerste markdown-kop erin, anders de bestandsnaam. */
export function docTitle(file: string, chunk: string): string {
  const heading = /^#{1,4}\s+(.+)$/m.exec(chunk)?.[1]?.trim();
  return (heading || file.replace(/^.*\//, '').replace(/\.md$/i, '')).slice(0, 200);
}
