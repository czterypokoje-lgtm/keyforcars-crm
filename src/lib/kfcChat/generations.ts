/*
 * Generation and chassis codes, with the years each was sold in Europe.
 *
 * Suppliers write the generation into a model name or a title ("Golf VI",
 * "3-serie E46", "Corsa C", "Megane III", "Micra K12") and often state no
 * years next to it. Without this table a Golf VI key was offered for a 2016
 * Golf "to be checked". With it, a part that names a generation is only shown
 * for cars from that generation's years.
 *
 * It is used to LEAVE OUT a part, never to confirm one: "fits" still comes
 * only from the supplier's own year range (lib/fitment.ts). Years are first
 * and last model year; judging adds a year of slack on both sides for
 * run-out models. A code that is not listed here is not judged at all, so a
 * gap in this table shows too much, never too little.
 *
 * Keys are lower case; model keys have everything but letters and digits
 * removed ("3-serie" -> "3serie", "A-Klasse" -> "aklasse").
 */

type Years = [first: number, last: number];
const NOW = 9999;

export const GENERATIONS: Record<string, Record<string, Record<string, Years>>> = {
  bmw: {
    '1serie': { e81: [2007, 2012], e82: [2007, 2013], e87: [2004, 2011], e88: [2008, 2013], f20: [2011, 2019], f21: [2012, 2019], f40: [2019, NOW] },
    '2serie': { f22: [2014, 2021], f23: [2015, 2021], f44: [2020, NOW], f45: [2014, 2021], f46: [2015, 2022], g42: [2021, NOW], u06: [2022, NOW] },
    '3serie': { e30: [1982, 1994], e36: [1990, 2000], e46: [1998, 2006], e90: [2005, 2012], e91: [2005, 2012], e92: [2006, 2013], e93: [2007, 2013], f30: [2012, 2019], f31: [2012, 2019], f34: [2013, 2020], g20: [2019, NOW], g21: [2019, NOW] },
    '4serie': { f32: [2013, 2020], f33: [2014, 2020], f36: [2014, 2021], g22: [2020, NOW], g23: [2021, NOW], g26: [2021, NOW] },
    '5serie': { e34: [1988, 1996], e39: [1995, 2004], e60: [2003, 2010], e61: [2004, 2010], f07: [2009, 2017], f10: [2010, 2017], f11: [2010, 2017], g30: [2017, 2023], g31: [2017, 2024], g60: [2023, NOW] },
    '6serie': { e63: [2003, 2010], e64: [2004, 2010], f06: [2012, 2018], f12: [2011, 2018], f13: [2011, 2017], g32: [2017, 2023] },
    '7serie': { e38: [1994, 2001], e65: [2001, 2008], e66: [2001, 2008], f01: [2008, 2015], f02: [2008, 2015], g11: [2015, 2022], g12: [2015, 2022], g70: [2022, NOW] },
    x1: { e84: [2009, 2015], f48: [2015, 2022], u11: [2022, NOW] },
    x2: { f39: [2018, 2023], u10: [2023, NOW] },
    x3: { e83: [2003, 2010], f25: [2010, 2017], g01: [2017, 2024] },
    x4: { f26: [2014, 2018], g02: [2018, NOW] },
    x5: { e53: [1999, 2006], e70: [2006, 2013], f15: [2013, 2018], g05: [2018, NOW] },
    x6: { e71: [2008, 2014], f16: [2014, 2019], g06: [2019, NOW] },
    z3: { e36: [1995, 2002] },
    z4: { e85: [2002, 2008], e86: [2006, 2008], e89: [2009, 2016], g29: [2018, NOW] },
  },
  mini: {
    cooper: { r50: [2001, 2006], r53: [2002, 2006], r56: [2006, 2013], f55: [2014, NOW], f56: [2014, NOW] },
    one: { r50: [2001, 2006], r56: [2006, 2013], f55: [2014, NOW], f56: [2014, NOW] },
    countryman: { r60: [2010, 2016], f60: [2017, 2023] },
    clubman: { r55: [2007, 2014], f54: [2015, 2023] },
  },
  mercedes: {
    aklasse: { w168: [1997, 2004], w169: [2004, 2012], w176: [2012, 2018], w177: [2018, NOW] },
    bklasse: { w245: [2005, 2011], w246: [2011, 2018], w247: [2018, NOW] },
    cklasse: { w202: [1993, 2000], w203: [2000, 2007], w204: [2007, 2014], w205: [2014, 2021], w206: [2021, NOW] },
    eklasse: { w124: [1984, 1996], w210: [1995, 2002], w211: [2002, 2009], w212: [2009, 2016], w213: [2016, 2023], w214: [2023, NOW] },
    sklasse: { w140: [1991, 1998], w220: [1998, 2005], w221: [2005, 2013], w222: [2013, 2020], w223: [2020, NOW] },
    clklasse: { c215: [1999, 2006], c216: [2006, 2014] },
    clkklasse: { c208: [1997, 2002], c209: [2002, 2010] },
    clsklasse: { c219: [2004, 2010], c218: [2010, 2018], c257: [2018, 2023] },
    claklasse: { c117: [2013, 2019], c118: [2019, NOW] },
    glaklasse: { x156: [2013, 2019], h247: [2020, NOW] },
    glcklasse: { x253: [2015, 2022], x254: [2022, NOW] },
    glkklasse: { x204: [2008, 2015] },
    mklasse: { w163: [1997, 2005], w164: [2005, 2011], w166: [2011, 2019] },
    rklasse: { w251: [2005, 2013] },
    slkklasse: { r170: [1996, 2004], r171: [2004, 2011], r172: [2011, 2020] },
    vito: { w638: [1996, 2003], w639: [2003, 2014], w447: [2014, NOW] },
    viano: { w639: [2003, 2014] },
    sprinter: { w901: [1995, 2006], w903: [1995, 2006], w906: [2006, 2018], w907: [2018, NOW] },
  },
  volkswagen: {
    golf: {
      ii: [1983, 1992], iii: [1991, 1998], iv: [1997, 2004], v: [2003, 2009], vi: [2008, 2013], vii: [2012, 2020], viii: [2019, NOW],
      mk2: [1983, 1992], mk3: [1991, 1998], mk4: [1997, 2004], mk5: [2003, 2009], mk6: [2008, 2013], mk7: [2012, 2020], mk8: [2019, NOW],
    },
    polo: { iii: [1994, 2001], iv: [2001, 2009], v: [2009, 2017], vi: [2017, NOW], '6n': [1994, 2001], '9n': [2001, 2009], '6r': [2009, 2014], '6c': [2014, 2017], aw: [2017, NOW] },
    passat: { b5: [1996, 2005], b6: [2005, 2010], b7: [2010, 2015], b8: [2014, 2023] },
    transporter: { t4: [1990, 2003], t5: [2003, 2015], t6: [2015, NOW] },
    touran: { i: [2003, 2015], ii: [2015, NOW] },
    tiguan: { i: [2007, 2016], ii: [2016, 2024] },
  },
  audi: {
    a3: { '8l': [1996, 2003], '8p': [2003, 2013], '8v': [2012, 2020], '8y': [2020, NOW] },
    a4: { b5: [1994, 2001], b6: [2000, 2005], b7: [2004, 2008], b8: [2008, 2016], b9: [2015, NOW] },
    a6: { c5: [1997, 2004], c6: [2004, 2011], c7: [2011, 2018], c8: [2018, NOW] },
    a1: { '8x': [2010, 2018], gb: [2018, NOW] },
    q5: { '8r': [2008, 2017], fy: [2017, NOW] },
    q7: { '4l': [2005, 2015], '4m': [2015, NOW] },
    tt: { '8n': [1998, 2006], '8j': [2006, 2014], '8s': [2014, 2023] },
  },
  seat: {
    leon: { '1m': [1999, 2006], '1p': [2005, 2012], '5f': [2012, 2020], i: [1999, 2006], ii: [2005, 2012], iii: [2012, 2020] },
    ibiza: { '6k': [1993, 2002], '6l': [2002, 2008], '6j': [2008, 2017], iii: [2002, 2008], iv: [2008, 2017], v: [2017, NOW] },
  },
  skoda: {
    octavia: { i: [1996, 2010], ii: [2004, 2013], iii: [2012, 2020], iv: [2019, NOW] },
    fabia: { i: [1999, 2007], ii: [2007, 2014], iii: [2014, 2021] },
    superb: { i: [2001, 2008], ii: [2008, 2015], iii: [2015, 2023] },
  },
  opel: {
    corsa: { b: [1993, 2000], c: [2000, 2006], d: [2006, 2014], e: [2014, 2019], f: [2019, NOW] },
    astra: { f: [1991, 1998], g: [1998, 2004], h: [2004, 2010], j: [2009, 2015], k: [2015, 2021], l: [2021, NOW] },
    meriva: { a: [2003, 2010], b: [2010, 2017] },
    vectra: { b: [1995, 2002], c: [2002, 2008] },
    zafira: { a: [1999, 2005], b: [2005, 2014], c: [2011, 2019] },
    insignia: { a: [2008, 2017], b: [2017, 2022] },
    vivaro: { a: [2001, 2014], b: [2014, 2019], c: [2019, NOW] },
    combo: { c: [2001, 2011], d: [2011, 2018], e: [2018, NOW] },
    movano: { a: [1998, 2010], b: [2010, 2021] },
  },
  renault: {
    clio: { i: [1990, 1998], ii: [1998, 2012], iii: [2005, 2014], iv: [2012, 2019], v: [2019, NOW] },
    megane: { i: [1995, 2003], ii: [2002, 2009], iii: [2008, 2016], iv: [2016, NOW] },
    scenic: { i: [1996, 2003], ii: [2003, 2009], iii: [2009, 2016], iv: [2016, 2022] },
    laguna: { i: [1994, 2001], ii: [2000, 2007], iii: [2007, 2015] },
    kangoo: { i: [1997, 2007], ii: [2007, 2021], iii: [2021, NOW] },
    trafic: { i: [1980, 2001], ii: [2001, 2014], iii: [2014, NOW] },
    master: { ii: [1997, 2010], iii: [2010, NOW] },
    twingo: { i: [1993, 2007], ii: [2007, 2014], iii: [2014, NOW] },
    espace: { iii: [1996, 2002], iv: [2002, 2014], v: [2015, 2023] },
  },
  nissan: {
    micra: { k11: [1992, 2003], k12: [2002, 2010], k13: [2010, 2017], k14: [2017, NOW] },
    note: { e11: [2004, 2013], e12: [2012, 2020] },
    almera: { n15: [1995, 2000], n16: [2000, 2006] },
    primera: { p11: [1996, 2002], p12: [2002, 2008] },
    xtrail: { t30: [2001, 2007], t31: [2007, 2014], t32: [2014, 2022] },
    qashqai: { j10: [2006, 2013], j11: [2013, 2021], j12: [2021, NOW] },
    juke: { f15: [2010, 2019], f16: [2019, NOW] },
    tiida: { c11: [2004, 2012] },
    pulsar: { c13: [2014, 2018] },
    navara: { d22: [1997, 2005], d40: [2005, 2015], d23: [2015, NOW] },
  },
  ford: {
    focus: { mk1: [1998, 2005], mk2: [2004, 2011], mk3: [2011, 2018], mk4: [2018, NOW], i: [1998, 2005], ii: [2004, 2011], iii: [2011, 2018], iv: [2018, NOW] },
    mondeo: { mk3: [2000, 2007], mk4: [2007, 2014], mk5: [2014, 2022], iii: [2000, 2007], iv: [2007, 2014], v: [2014, 2022] },
  },
  fiat: {
    panda: { '169': [2003, 2012], '312': [2012, NOW], '319': [2012, NOW] },
    punto: { '176': [1993, 1999], '188': [1999, 2010], '199': [2005, 2018] },
  },
};

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Mercedes is "Mercedes-Benz" at the RDW and in most of the catalogue. */
function makeTable(make: string) {
  const key = fold(make);
  return GENERATIONS[key.startsWith('mercedes') ? 'mercedes' : key];
}

/** A code that cannot be mistaken for a word or a button count: a letter followed by two or three digits (E46, W204, K12). */
const DISTINCT = /^[a-z]\d{2,3}$/;

/** The codes of this model that the text names. */
export function namedGenerations(text: string, make: string, model: string): string[] {
  const table = makeTable(make)?.[fold(model)];
  if (!table) return [];
  const lower = text.toLowerCase().replace(/\bmk\s+(\d)\b/g, 'mk$1');
  const found = new Set<string>();

  // Right after the model name: "golf vi", "golf mk4", "1-serie f20, f21", "megane ii / iii".
  const name = model.toLowerCase().trim();
  for (let at = lower.indexOf(name); name && at !== -1; at = lower.indexOf(name, at + name.length)) {
    if (at > 0 && /[a-z0-9]/.test(lower[at - 1])) continue;
    let rest = lower.slice(at + name.length);
    for (;;) {
      const gap = /^(?:\s+(?:en|and|of|or)\s+|[\s,/&+]+)/.exec(rest);
      if (!gap) break;
      const token = /^[a-z0-9]+/.exec(rest.slice(gap[0].length))?.[0] ?? '';
      if (!token || !(token in table)) break;
      found.add(token);
      rest = rest.slice(gap[0].length + token.length);
    }
  }

  // Anywhere, for codes that only mean one thing within a make: "BMW E46 sleutel".
  for (const code of Object.keys(table)) {
    if (DISTINCT.test(code) && new RegExp(`(^|[^a-z0-9])${code}([^a-z0-9]|$)`).test(lower)) found.add(code);
  }
  return [...found];
}

/**
 * false only when the text names one or more generations of this model that
 * are in the table and the car's year is outside all of them (with a year of
 * slack). No year, an unknown model or no named generation: true.
 */
export function generationAllows(text: string, make: string, model: string, year: number): boolean {
  if (!year) return true;
  const table = makeTable(make)?.[fold(model)];
  if (!table) return true;
  const named = namedGenerations(text, make, model);
  if (!named.length) return true;
  return named.some((code) => year >= table[code][0] - 1 && year <= (table[code][1] === NOW ? NOW : table[code][1] + 1));
}
