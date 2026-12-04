/*
 * Reads a free-text calendar line the way KeyForCars wrote them in Google
 * Calendar, so the agenda can show the parts separately instead of one long
 * title:
 *
 *   "(R) Ford Transit Custom (VHD-65-G) - remote kijken waarom niet werkt / 0624869647 *laat auto dag staan*"
 *   "15 uur seat alhambra 2009 95-kjk-5 135,- 0634891465"
 *
 * It only lifts out what is unmistakable: phone numbers, Dutch licence plates,
 * a price, a time, a year, text between *stars*, a "(R)" marker and, when the
 * line names it, the car. Everything else stays as written in `work`. Nothing
 * is guessed, and the caller always keeps the original text to show next to it.
 *
 * Pure: no imports, used by the browser and by the unit test.
 */

export interface AgendaEntryParts {
  /** The marker in front, without brackets: "(R/M)" gives "R/M". */
  code: string | null;
  car: string | null;
  year: number | null;
  /** Upper case with dashes, e.g. "VHD-65-G". */
  plates: string[];
  /** As a Dutch national number without spaces, e.g. "0624869647". */
  phones: string[];
  /** "€ 135" or "€ 250 ex btw". */
  price: string | null;
  /** "15:00", when the line itself says a time. */
  time: string | null;
  /** Text between *stars*: the things staff must not miss. */
  notes: string[];
  /** What is left: the job, names, remarks. */
  work: string | null;
}

/** Every Dutch plate layout ("sidecode"), as letters (L) and digits (D) without dashes. */
const PLATE_SHAPES = new Set([
  'LLDDDD', 'DDDDLL', 'DDLLDD', 'LLDDLL', 'LLLLDD', 'DDLLLL', 'DDLLLD', 'DLLLDD',
  'LLDDDL', 'LDDDLL', 'LLLDDL', 'LDDLLL', 'DLLDDD', 'DDDLLD',
]);
const shapeOf = (plate: string) => plate.replace(/[A-Z]/g, 'L').replace(/[0-9]/g, 'D');

/** Makes as staff type them -> how to show them. Longest first, so "land rover" wins over a later word. */
const MAKES: [string, string][] = ([
  ['alfa romeo', 'Alfa Romeo'], ['land rover', 'Land Rover'], ['range rover', 'Range Rover'], ['mercedes-benz', 'Mercedes'],
  ['volkswagen', 'Volkswagen'], ['mitsubishi', 'Mitsubishi'], ['chevrolet', 'Chevrolet'], ['mercedes', 'Mercedes'], ['daihatsu', 'Daihatsu'],
  ['chrysler', 'Chrysler'], ['infiniti', 'Infiniti'], ['infinity', 'Infiniti'], ['peugeot', 'Peugeot'], ['renault', 'Renault'], ['citroen', 'Citroën'],
  ['citroën', 'Citroën'], ['hyundai', 'Hyundai'], ['porsche', 'Porsche'], ['toyota', 'Toyota'], ['nissan', 'Nissan'], ['suzuki', 'Suzuki'],
  ['subaru', 'Subaru'], ['jaguar', 'Jaguar'], ['abarth', 'Abarth'], ['lancia', 'Lancia'], ['tesla', 'Tesla'], ['volvo', 'Volvo'], ['skoda', 'Skoda'],
  ['mazda', 'Mazda'], ['honda', 'Honda'], ['dacia', 'Dacia'], ['lexus', 'Lexus'], ['dodge', 'Dodge'], ['iveco', 'Iveco'], ['smart', 'Smart'],
  ['opel', 'Opel'], ['ford', 'Ford'], ['fiat', 'Fiat'], ['seat', 'Seat'], ['audi', 'Audi'], ['mini', 'Mini'], ['jeep', 'Jeep'], ['saab', 'Saab'],
  ['bmw', 'BMW'], ['kia', 'Kia'], ['vw', 'VW'], ['mg', 'MG'], ['ds', 'DS'],
] as [string, string][]).sort((a, b) => b[0].length - a[0].length);

/** Words that follow a make but are the job, not the model. */
const NOT_A_MODEL = new Set([
  'sleutel', 'sleutels', 'sleutelkaart', 'kaart', 'met', 'zonder', 'ab', 'bij', 'bijmaken', 'keyless', 'uur', 'inleren', 'inlezen', 'programmeren',
  'contactslot', 'stuurslot', 'stuurkolom', 'reparatie', 'repareren', 'rep', 'behuizing', 'kenteken', 'of', 'en', 'de', 'het', 'een', 'nakijken',
  'probleem', 'remote', 'remotes', 'werkt', 'werken', 'niet', 'klant', 'komt', 'via', 'maken', 'extra', 'nieuwe', 'nieuw', 'afspraak', 'tpms',
  'bezuiging', 'module', 'revisie', 'diagnose', 'emulator', 'slot', 'sloten', 'deurslot', 'alle', 'kwijt', 'origineel', 'imitatie', 'laat',
  'auto', 'staan', 'mail', 'garage', 'dealer', 'occasion', 'autobedrijf', 'bedrijfswagens', 'tel', 'vandaag', 'morgen', 'koppelen', 'coderen',
  'testen', 'kijken', 'waterschade', 'lishi', 'pin', 'pincode', 'code', 'vin', 'max', 'ex', 'incl', 'btw', 'x', 'heeft', 'is', 'was', 'wil', 'wilt',
]);

const TIME = /(?<![\d:.,-])(\d{1,2})(?:[.:](\d{2}))?\s*uur\b|^(\d{1,2})[:.](\d{2})(?![\d:.,-])/i;
const PHONE = /(?<![\d-])(?:\+31|0031|0)[\s-]?[1-9](?:[\s-]?\d){8}(?![\d-])/g;
const PLATE = /(?<![A-Za-z0-9-])\(?([A-Za-z0-9]{1,3})-([A-Za-z0-9]{2,3})-([A-Za-z0-9]{1,3})\)?(?![A-Za-z0-9-])/g;
const PRICE = /€\s*(\d{2,4}(?:[.,]\d{2})?)(?:\s*,-)?|(?<![\d.,-])(\d{2,4}(?:[.,]\d{2})?)\s*,-/;
const YEAR = /(?<![\d-])(19[89]\d|20[0-3]\d)(?![\d-])/;
/** Numbers that are a model for this make, not a year or a price. */
const NUMBER_MODELS: Record<string, RegExp> = {
  Peugeot: /^(?:10[4-8]|20[5-8]|30[1-9]|40[3-8]|50[4-8]|60[4-7]|80[6-7]|100[78]|[2345]008|4007|4008)$/,
  Fiat: /^(?:500|600)$/, Mazda: /^[23568]$/, BMW: /^[1-8]$/, Saab: /^9$/, Alfa: /^1[45][5-9]$/,
};

const pad = (n: number) => String(n).padStart(2, '0');
const tidy = (s: string) => s
  .replace(/\(\s*\)/g, ' ')
  .replace(/\s+/g, ' ')
  .replace(/(?:\s*[\/,;]\s*){2,}/g, ' / ')
  .replace(/^[\s\/,;.:–-]+|[\s\/,;:–-]+$/g, '')
  .trim();
const capital = (word: string) => (/[A-Z]/.test(word) ? word : word.replace(/^\p{L}/u, (c) => c.toUpperCase()));

/** The car at the start of a "Car (PLATE) - job" line: a few words, starting with a letter. */
function leadingCar(left: string): string | null {
  const words = left.split(' ').filter(Boolean);
  if (!words.length || words.length > 5 || !/^\p{L}/u.test(words[0])) return null;
  if (words.some((w) => NOT_A_MODEL.has(w.toLowerCase()))) return null;
  return words.map(capital).join(' ');
}

/** A make named anywhere in the line, plus the model words right after it. */
function namedCar(text: string): { car: string; start: number; end: number } | null {
  const lower = text.toLowerCase();
  for (const [typed, shown] of MAKES) {
    const at = lower.search(new RegExp(`(?<![\\p{L}\\d])${typed.replace(/[-]/g, '[- ]?')}(?![\\p{L}\\d])`, 'u'));
    if (at < 0) continue;
    const makeEnd = at + lower.slice(at).match(new RegExp(`^${typed.replace(/[-]/g, '[- ]?')}`))![0].length;
    const model: string[] = [];
    let end = makeEnd;
    const rest = /^(\s+)(\S+)(?:(\s+)(\S+))?/.exec(text.slice(makeEnd));
    const first = rest?.[2]?.replace(/[.,;:]+$/, '') ?? '';
    const second = rest?.[4]?.replace(/[.,;:]+$/, '') ?? '';
    const isWord = (w: string) => /^[\p{L}\d+-]{1,14}$/u.test(w) && !NOT_A_MODEL.has(w.toLowerCase());
    const firstOk = isWord(first) && (/\p{L}/u.test(first) ? true : (NUMBER_MODELS[shown.split(' ')[0]]?.test(first) ?? false));
    if (rest && firstOk) {
      model.push(capital(first));
      end = makeEnd + rest[1].length + rest[2].length;
      // A second word only when it has a letter ("Transit Custom", "3 serie"); a bare number there is a price or a year.
      if (second && isWord(second) && /\p{L}/u.test(second) && !/^\d/.test(second)) {
        model.push(capital(second));
        end += rest[3].length + rest[4].length;
      }
    }
    return { car: [shown, ...model].join(' '), start: at, end };
  }
  return null;
}

export function parseAgendaEntry(title: string): AgendaEntryParts {
  let s = String(title ?? '').replace(/\s+/g, ' ').trim();
  const parts: AgendaEntryParts = { code: null, car: null, year: null, plates: [], phones: [], price: null, time: null, notes: [], work: null };

  // Text between *stars*: a time ("*10:00*") or a note ("*laat auto dag staan*").
  s = s.replace(/\*([^*]{1,200})\*/g, (_, inner: string) => {
    const text = inner.trim();
    const clock = /^(\d{1,2})[:.](\d{2})$/.exec(text);
    if (clock && +clock[1] < 24 && +clock[2] < 60) { parts.time ??= `${pad(+clock[1])}:${clock[2]}`; return ' '; }
    if (text) parts.notes.push(text);
    return ' ';
  });

  const code = /^\(([A-Z]{1,2}(?:\/[A-Z]{1,2})?)\)\s*/.exec(s);
  if (code) { parts.code = code[1]; s = s.slice(code[0].length); }

  s = s.replace(PHONE, (match) => {
    const digits = match.replace(/\D/g, '').replace(/^0031/, '0').replace(/^31/, '0');
    if (!parts.phones.includes(digits)) parts.phones.push(digits);
    return ' ';
  });

  s = s.replace(PLATE, (match, a: string, b: string, c: string) => {
    const plate = `${a}${b}${c}`.toUpperCase();
    if (plate.length !== 6 || !PLATE_SHAPES.has(shapeOf(plate))) return match;
    const shown = `${a}-${b}-${c}`.toUpperCase();
    if (!parts.plates.includes(shown)) parts.plates.push(shown);
    return ' ';
  });
  s = s.replace(/\bkenteken\b\s*:?/gi, ' ');

  const price = PRICE.exec(s);
  if (price) {
    const after = s.slice(price.index + price[0].length);
    const vat = /^\s*(ex|excl\.?|incl\.?)(?:\s*btw)?(?![\p{L}])/iu.exec(after);
    parts.price = `€ ${(price[1] ?? price[2]).replace('.', ',')}${vat ? ` ${vat[1].toLowerCase().startsWith('ex') ? 'ex' : 'incl'} btw` : ''}`;
    s = `${s.slice(0, price.index)} ${after.slice(vat ? vat[0].length : 0)}`;
  }

  if (!parts.time) {
    const time = TIME.exec(s);
    const hour = time ? +(time[1] ?? time[3]) : NaN;
    const minute = time ? +(time[2] ?? time[4] ?? 0) : NaN;
    if (time && hour >= 6 && hour <= 21 && minute < 60) {
      parts.time = `${pad(hour)}:${pad(minute)}`;
      s = `${s.slice(0, time.index)} ${s.slice(time.index + time[0].length)}`;
    }
  }
  s = tidy(s);

  // "Car - job": the newer way of writing. Otherwise look for a make by name.
  const dash = s.indexOf(' - ');
  const lead = dash > 0 ? leadingCar(tidy(s.slice(0, dash))) : null;
  if (lead) {
    parts.car = lead;
    s = s.slice(dash + 3);
  } else {
    const named = namedCar(s);
    if (named) {
      parts.car = named.car;
      s = `${s.slice(0, named.start)} ${s.slice(named.end)}`;
    }
  }
  if (parts.car) {
    const inCar = YEAR.exec(parts.car);
    const year = inCar ?? YEAR.exec(s);
    // A year inside the car name stays there when it is the model ("Peugeot 2008"); elsewhere it is the build year.
    if (year && !inCar) {
      parts.year = +year[1];
      s = `${s.slice(0, year.index)} ${s.slice(year.index + year[0].length)}`;
    }
  }

  const work = tidy(s);
  parts.work = work || null;
  return parts;
}

export type AgendaEntryKind = 'job' | 'off' | 'note';
const TIME_OFF = /(?<![\p{L}])(vrij|vakantie|verlof|ziek|gesloten|dicht|afwezig|feestdag|kerst|pasen|pinksteren|hemelvaart|koningsdag)(?![\p{L}])|vakantie/iu;

/**
 * What a line is about, for its colour in the calendar: work on a car (a car, a
 * plate or a phone number is named), time off or a closed day, or any other note.
 */
export function agendaEntryKind(title: string): AgendaEntryKind {
  const p = parseAgendaEntry(title);
  if (p.car || p.plates.length || p.phones.length) return 'job';
  return TIME_OFF.test(title) ? 'off' : 'note';
}

/** A short line for a calendar tile: the car and the job, without phone numbers or plates. */
export function agendaEntryLabel(title: string, withTime = false): string {
  const p = parseAgendaEntry(title);
  const main = [p.car, p.work].filter(Boolean).join(' · ');
  if (!main) return title;
  return `${withTime && p.time ? `${p.time} ` : ''}${p.code ? `(${p.code}) ` : ''}${main}`;
}
