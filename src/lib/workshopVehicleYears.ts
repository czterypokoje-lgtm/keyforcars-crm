import { carKey, makeKey } from './workshopPriceRule.ts';

/*
 * Build years per model generation, for the KeyForCars price grid: the ranges
 * a model row offers ready-made under "Bouwjaren", because a new generation is
 * where the key (and so the price) usually changes.
 *
 * A guide, not a registry. Written from general knowledge of the European
 * model lines, then checked against published sources (mostly Wikipedia) in
 * November 2026: a sample of 100 models over all their generations (1990-2023
 * matched except one model), and every model the list had as still on sale or
 * ended since 2022 for what changed in 2024-2026 (about 80 corrections; some
 * thirty models could not be settled from a source and were left as they
 * were). Models that ended before 2022 were not checked beyond the sample.
 *
 * A range starts in the first year in which most cars sold were the new
 * generation, so a model launched in the autumn starts the year after. In a
 * changeover year a car can still be the old model: the office sees the years
 * on the row it prices and can add its own range next to these.
 *
 * Notation per model: years separated by spaces. "2013" opens a range that
 * runs until the year before the next one (or until now); "2005-2014" is a
 * closed range.
 */
const YEARS: Record<string, Record<string, string>> = {
  Abarth: { '124 Spider': '2016-2019', '500': '2008-2024', '595': '2012-2024', 'Grande Punto': '2007-2010', 'Punto Evo': '2010-2013' },
  'Alfa Romeo': {
    '147': '2001-2010', '156': '1997-2007', '159': '2006-2011', '166': '1999-2007', Brera: '2006-2010', Giulia: '2016', Giulietta: '2010-2020',
    GT: '2004-2010', MiTo: '2008-2018', Spider: '1995 2006-2010', Stelvio: '2017', Tonale: '2022',
  },
  'Aston Martin': {
    DB7: '1994-2004', DB9: '2004-2016', DB11: '2016-2023', DBS: '2008-2012 2018-2024', DBX: '2020', Rapide: '2010-2020',
    Vanquish: '2001-2007 2012-2018 2024', Vantage: '2005 2018',
  },
  Audi: {
    '80': '1987 1992-1995', '100': '1991-1994', A1: '2010 2019', A2: '2000-2005', A3: '1997 2003 2013 2020', A4: '1995 2001 2005 2008 2016-2025',
    A5: '2008 2017 2025', A6: '1994 1997 2004 2011 2018 2025', A7: '2011 2018-2025', A8: '1994 2003 2010 2018-2026', Allroad: '2000 2006 2012 2019-2025',
    Cabriolet: '1991-2000', 'e-tron': '2019-2023', 'e-tron GT': '2021', Q2: '2016-2026', Q3: '2011 2019 2026', 'Q4 e-tron': '2021', Q5: '2009 2017 2025',
    Q7: '2006 2015-2026', Q8: '2018', R8: '2007 2015-2024', TT: '1999 2007 2015-2023',
  },
  BMW: {
    '1 Serie': '2004 2012 2020 2025', '2 Serie': '2014 2022', '2 Serie Active Tourer': '2015 2022', '2 Serie Gran Coupé': '2020 2025',
    '3 Serie': '1991 1998 2005 2012 2019', '4 Serie': '2014 2021', '5 Serie': '1996 2004 2010 2017 2024', '6 Serie': '2004 2011-2018',
    '7 Serie': '1995 2002 2009 2016 2023', '8 Serie': '1990-1999 2019-2026', i3: '2014-2022', i4: '2022', i5: '2024', i7: '2023', i8: '2014-2020',
    iX: '2022', iX1: '2023', iX2: '2024', iX3: '2021 2026', X1: '2010 2016 2023', X2: '2018 2024', X3: '2004 2011 2018 2025', X4: '2014 2018-2025',
    X5: '2000 2007 2014 2019', X6: '2008 2015 2020', X7: '2019', XM: '2023', Z1: '1989-1991', Z3: '1996-2002', Z4: '2003 2009-2016 2019-2026', Z8: '2000-2003',
  },
  Chevrolet: {
    Aveo: '2006 2011-2015', Captiva: '2006-2015', Cruze: '2009-2015', Epica: '2006-2011', Evanda: '2004-2006', Kalos: '2005-2008',
    Lacetti: '2004-2009', Matiz: '2005-2010', Nubira: '2004-2009', Orlando: '2011-2014', Spark: '2010-2015', Tacuma: '2004-2008', Trax: '2013-2014',
  },
  Chrysler: { '300C': '2004-2011', 'Grand Voyager': '1996 2001 2008-2011', 'PT Cruiser': '2000-2010', Sebring: '2001 2007-2010', Voyager: '1996 2001-2008' },
  'Citroën': {
    AX: '1986-1998', Berlingo: '1996 2008 2019', 'C-Crosser': '2007-2012', 'C-Elysée': '2013-2020', 'C-Zero': '2011-2020', C1: '2005 2014-2022',
    C2: '2004-2010', C3: '2002 2010 2017 2024', 'C3 Aircross': '2018 2025', 'C3 Picasso': '2009-2017', C4: '2005 2011-2018 2021',
    'C4 Aircross': '2012-2017', 'C4 Cactus': '2014-2020', 'C4 Picasso': '2007 2013-2018', 'C4 Spacetourer': '2018-2022', C5: '2001 2008-2017',
    'C5 Aircross': '2019 2026', 'C5 X': '2022-2025', C6: '2006-2012', C8: '2002-2014', DS3: '2010-2016', DS4: '2011-2015', DS5: '2012-2015',
    Jumper: '1994 2006', Jumpy: '1995 2007 2016', Nemo: '2008-2017', Saxo: '1996-2003', Xantia: '1993-2001', Xsara: '1997-2004',
    'Xsara Picasso': '2000-2010', ZX: '1991-1998',
  },
  Cupra: { Ateca: '2019-2026', Born: '2022', Formentor: '2021', Leon: '2021', Tavascan: '2024', Terramar: '2025' },
  Dacia: { Dokker: '2013-2021', Duster: '2010 2018 2024', Jogger: '2022', Lodgy: '2012-2022', Logan: '2005 2013-2020', Sandero: '2008 2013 2021', Spring: '2021' },
  Daewoo: {
    Espero: '1995-1999', Kalos: '2002-2004', Lanos: '1997-2003', Leganza: '1997-2002', Matiz: '1998-2004', Nexia: '1995-1997',
    Nubira: '1997-2004', Tacuma: '2000-2004',
  },
  Daihatsu: {
    Charade: '1993-2000 2011-2012', Copen: '2004-2011', Cuore: '1995 1999 2003 2007-2012', Materia: '2007-2011', Sirion: '1998 2005-2012',
    Terios: '1997 2006-2012', Trevis: '2006-2010', YRV: '2001-2005',
  },
  Dodge: { Caliber: '2006-2011', Journey: '2008-2011', Nitro: '2007-2011' },
  DS: { 'DS 3': '2015-2019', 'DS 3 Crossback': '2019', 'DS 4': '2015-2018 2021', 'DS 5': '2015-2018', 'DS 7': '2018-2026', 'DS 9': '2021-2024' },
  Fiat: {
    '124 Spider': '2016-2019', '500': '2007-2024 2026', '500C': '2009-2024', '500e': '2020', '500L': '2013-2022', '500X': '2015-2024', Barchetta: '1995-2005',
    Brava: '1995-2001', Bravo: '1995-2001 2007-2014', Croma: '2005-2010', Doblo: '2001 2010 2022', Ducato: '1994 2006', Fiorino: '2008-2024',
    Freemont: '2011-2016', 'Grande Punto': '2006-2009', Idea: '2004-2012', Marea: '1996-2002', Multipla: '1999-2010', Panda: '1980 2004 2012',
    Punto: '1994 1999-2010 2012-2018', 'Punto Evo': '2010-2012', Qubo: '2008-2019', Scudo: '1996 2007-2016 2022', Sedici: '2006-2014',
    Seicento: '1998-2010', Stilo: '2002-2007', Talento: '2016-2020', Tipo: '1988-1995 2016-2026', Ulysse: '1994 2002-2010 2022',
  },
  Ford: {
    'B-Max': '2012-2017', 'C-Max': '2004 2011-2019', Cougar: '1998-2002', EcoSport: '2014-2023', Edge: '2016-2020', Escort: '1991-2000',
    Fiesta: '1996 2002 2009 2018-2023', Focus: '1999 2005 2011 2018-2025', Fusion: '2002-2012', Galaxy: '1995 2006 2015-2023', 'Grand C-Max': '2011-2019',
    KA: '1997 2009-2016', 'KA+': '2016-2020', Kuga: '2008 2013 2020', Mondeo: '1993 2001 2007 2015-2022', Mustang: '2015 2024',
    'Mustang Mach-E': '2021', Puma: '1997-2002 2020', Ranger: '1999 2007 2012 2023', 'S-Max': '2006 2015-2023', Scorpio: '1985-1998',
    Sierra: '1982-1993', Streetka: '2003-2005', 'Tourneo Connect': '2002 2014 2022', 'Tourneo Custom': '2013 2023', Transit: '1986 2000 2006 2014',
    'Transit Connect': '2002 2014 2024', 'Transit Courier': '2014 2023', 'Transit Custom': '2013 2023',
  },
  Honda: {
    Accord: '1993 1998 2003 2008-2015', Civic: '1992 1996 2001 2006 2012 2017 2022', 'CR-V': '1997 2002 2007 2013 2019 2023', 'CR-Z': '2010-2016',
    e: '2020-2023', 'FR-V': '2005-2009', 'HR-V': '1999-2006 2015 2022', Insight: '2000-2006 2009-2014', Jazz: '2002 2009 2015 2020',
    Prelude: '1992 1997-2001', S2000: '1999-2009', Stream: '2001-2006', 'ZR-V': '2023',
  },
  Hyundai: {
    Accent: '1995 2000 2006-2011', Atos: '1998-2008', Bayon: '2021', Coupe: '1996 2002-2009', Getz: '2002-2009', Grandeur: '2005-2011',
    'H-1': '1998 2008-2018', i10: '2008 2014 2020-2025', i20: '2009 2015 2021', i30: '2007 2012 2017', i40: '2011-2019', Ioniq: '2016-2022',
    'Ioniq 5': '2021', 'Ioniq 6': '2023', ix20: '2010-2019', ix35: '2010-2015', Kona: '2018 2023', Matrix: '2001-2010',
    'Santa Fe': '2001 2006 2012 2018 2024', Sonata: '1999 2005-2010', Terracan: '2001-2007', Trajet: '2000-2008', Tucson: '2004-2010 2015 2021',
  },
  Infiniti: {
    EX: '2008-2013', FX: '2008-2013', G37: '2008-2013', M: '2010-2013', Q30: '2016-2019', Q50: '2014-2019', Q60: '2014-2019', Q70: '2014-2019',
    QX30: '2016-2019', QX50: '2014-2017', QX70: '2014-2017',
  },
  Isuzu: { 'D-Max': '2003 2012 2021' },
  Iveco: { Daily: '1990 2000 2006 2011 2014', 'S-Way': '2019', Stralis: '2002-2019' },
  Jaguar: {
    'E-Pace': '2018-2024', 'F-Pace': '2016-2025', 'F-Type': '2013-2024', 'I-Pace': '2018-2024', 'S-Type': '1999-2007', 'X-Type': '2001-2009', XE: '2015-2024',
    XF: '2008 2016-2024', XJ: '1995 2003 2010-2019', XK: '1996 2006-2014',
  },
  Jeep: {
    Avenger: '2023', Cherokee: '1984 2002 2008 2014-2023', Commander: '2006-2010', Compass: '2007 2017 2026', 'Grand Cherokee': '1993 1999 2005 2011 2022',
    Patriot: '2007-2017', Renegade: '2015-2025', Wrangler: '1987 1997 2007 2018',
  },
  Kia: {
    Carens: '2000 2006 2013-2019', Carnival: '1999 2006-2014', "Cee'd": '2007 2012-2018', Ceed: '2018', Cerato: '2004-2009', EV3: '2025', EV6: '2021',
    EV9: '2023', Magentis: '2001 2006-2010', Niro: '2016 2022', Optima: '2012 2016-2020', Picanto: '2004 2011 2017', Pride: '1991-2000',
    ProCeed: '2008 2013 2019-2024', Rio: '2000 2005 2011 2017-2023', Shuma: '1998-2004', Sorento: '2003 2010 2015 2021', Soul: '2009 2014 2019-2024',
    Sportage: '1995 2005 2010 2016 2022', Stinger: '2018-2023', Stonic: '2018', Venga: '2010-2019', XCeed: '2019',
  },
  Lancia: {
    Delta: '1993-1999 2008-2014', Flavia: '2012-2014', Musa: '2004-2012', Phedra: '2002-2010', Thesis: '2002-2009', Voyager: '2011-2015',
    Ypsilon: '1996 2003 2011 2024',
  },
  'Land Rover': {
    Defender: '1990-2016 2020', Discovery: '1989 1999 2005 2010 2017', 'Discovery Sport': '2015-2026', Freelander: '1998 2007-2014',
    'Range Rover': '1995 2002 2013 2022', 'Range Rover Evoque': '2011 2019', 'Range Rover Sport': '2005 2014 2023', 'Range Rover Velar': '2017',
  },
  Lexus: {
    CT: '2011-2022', ES: '2019', GS: '1998 2005 2012-2020', IS: '1999 2006 2013-2021', LC: '2017-2024', NX: '2015 2022', RC: '2015-2024',
    RX: '2000 2003 2009 2016 2023', RZ: '2023', UX: '2019',
  },
  Maserati: {
    Ghibli: '2014-2023', GranCabrio: '2010-2019 2024', GranTurismo: '2008-2019 2023', Grecale: '2022', Levante: '2016-2024', MC20: '2021',
    Quattroporte: '2004 2013-2023',
  },
  Mazda: {
    '2': '2003 2008 2015', '3': '2004 2009 2014 2019', '5': '2005 2011-2015', '6': '2002 2008 2013-2024', 'CX-3': '2015-2021', 'CX-5': '2012 2017 2026',
    'CX-7': '2007-2012', 'CX-30': '2019', 'CX-60': '2022', 'MX-5': '1990 1998 2005 2015', 'MX-30': '2020-2025', Premacy: '1999-2005', 'RX-8': '2003-2012',
    Tribute: '2001-2008',
  },
  'Mercedes-Benz': {
    'A-Klasse': '1998 2005 2013 2018', 'AMG GT': '2015 2023', 'B-Klasse': '2005 2012 2019-2026', 'C-Klasse': '1993 2000 2007 2014 2021', Citan: '2012 2022-2026',
    CLA: '2013 2019 2025', CLC: '2008-2011', CLK: '1997 2002-2010', CLS: '2005 2011 2018-2023', 'E-Klasse': '1995 2002 2009 2016 2024', EQA: '2021-2026',
    EQB: '2022-2026', EQC: '2019-2024', EQE: '2022', EQS: '2021', EQV: '2020', 'G-Klasse': '1990 2018', GL: '2006 2013-2015', GLA: '2014 2020', GLB: '2020 2026',
    GLC: '2015 2023', GLE: '2015 2019', GLK: '2009-2015', GLS: '2016 2020', ML: '1998 2005 2012-2015', 'R-Klasse': '2006-2013',
    'S-Klasse': '1991 1999 2006 2014 2021', SL: '1989 2002 2012 2022', SLC: '2016-2020', SLK: '1996 2004 2011-2016', SLR: '2004-2009', SLS: '2010-2014',
    Sprinter: '1995 2006 2018', 'V-Klasse': '1996-2003 2014', Vaneo: '2002-2005', Viano: '2004-2014', Vito: '1996 2004 2015',
  },
  MG: { EHS: '2021', HS: '2024', 'Marvel R': '2021-2026', MG3: '2024', MG4: '2022', MG5: '2021', ZS: '2019 2025' },
  Mini: {
    Cabrio: '2004 2009 2016 2025', Clubman: '2008 2015-2024', Cooper: '2001 2007 2014 2024', 'Cooper S': '2002 2007 2014 2024',
    Countryman: '2010 2017 2024', 'Coupé': '2011-2015', Electric: '2020 2024', One: '2001 2007 2014-2023', Paceman: '2013-2016', Roadster: '2012-2015',
  },
  Mitsubishi: {
    ASX: '2010 2023', Carisma: '1995-2004', Colt: '1996 2004-2012 2023-2025', 'Eclipse Cross': '2018 2026', Grandis: '2004-2011', 'i-MiEV': '2011-2020',
    L200: '1996 2006 2015-2021', Lancer: '1996 2003 2008-2016', Outlander: '2003 2007 2013-2021 2025', Pajero: '1991 2000 2007-2018',
    'Pajero Pinin': '1999-2006', 'Space Star': '1998-2005 2013-2024',
  },
  Nissan: {
    '350Z': '2003-2009', '370Z': '2009-2020', Almera: '1995 2000-2006', 'Almera Tino': '2000-2006', Ariya: '2022', Cube: '2009-2011', 'GT-R': '2009-2022',
    Interstar: '2002-2010 2022 2025', Juke: '2011 2020', Leaf: '2011 2018-2024 2026', Micra: '1993 2003 2011 2017-2023 2026', Murano: '2005 2008-2014',
    Navara: '1998 2005 2016-2022', Note: '2006 2013-2017', NV200: '2010-2019', NV300: '2016-2021', NV400: '2011-2021', Pathfinder: '1997 2005-2014',
    Pixo: '2009-2013', Primastar: '2002-2016 2022', Primera: '1990 1996 2002-2008', Pulsar: '2015-2018', Qashqai: '2007 2014 2021',
    'Qashqai+2': '2009-2014', Terrano: '1993-2006', Tiida: '2007-2011', 'X-Trail': '2001 2007 2014 2022',
  },
  Opel: {
    Adam: '2013-2019', Agila: '2000 2008-2014', Ampera: '2012-2015', Antara: '2007-2015', Astra: '1992 1998 2004 2010 2016 2022',
    'Astra GTC': '2005 2012-2018', Cascada: '2013-2019', Combo: '1994 2002 2012 2019', Corsa: '1993 2001 2007 2015 2020', Crossland: '2017-2024',
    Frontera: '1992-2004 2025', Grandland: '2018 2025', Insignia: '2009 2017-2022', Kadett: '1985-1991', Karl: '2015-2019', Meriva: '2003 2010-2017',
    Mokka: '2013 2021', Movano: '1999 2010 2022', Omega: '1994-2003', Signum: '2003-2008', Tigra: '1995-2000 2004-2009', Vectra: '1996 2002-2008',
    Vivaro: '2001 2015 2019', Zafira: '1999 2005 2012-2019',
  },
  Peugeot: {
    '106': '1991-2003', '107': '2005-2014', '108': '2014-2021', '205': '1983-1998', '206': '1998-2012', '207': '2006-2014', '208': '2012 2020',
    '301': '2013-2021', '306': '1993-2002', '307': '2001-2008', '308': '2008 2014 2022', '405': '1987-1997', '406': '1996-2004', '407': '2004-2011',
    '408': '2023', '508': '2011 2019-2025', '605': '1989-1999', '607': '2000-2010', '806': '1994-2002', '807': '2002-2014', '1007': '2005-2009',
    '2008': '2013 2020', '3008': '2009 2017 2024', '4007': '2007-2012', '4008': '2012-2017', '5008': '2010 2017 2024', Bipper: '2008-2018',
    Boxer: '1994 2006', Expert: '1995 2007 2016', iOn: '2011-2020', Partner: '1996 2008 2019', RCZ: '2010-2015', Rifter: '2018', Traveller: '2016',
  },
  Polestar: { 'Polestar 2': '2020', 'Polestar 3': '2024', 'Polestar 4': '2024' },
  Porsche: {
    '718 Boxster': '2016-2024', '718 Cayman': '2016-2024', '911': '1989 1994 1998 2005 2012 2019', Boxster: '1996 2005 2012-2016', Cayenne: '2003 2010 2018',
    Cayman: '2006 2013-2016', Macan: '2014 2024', Panamera: '2010 2017 2024', Taycan: '2020',
  },
  Renault: {
    Arkana: '2021-2025', Austral: '2022', Avantime: '2001-2003', Captur: '2013 2020', Clio: '1991 1998 2006 2013 2020 2026', Espace: '1997 2003 2015 2023',
    Fluence: '2010-2016', 'Grand Modus': '2008-2012', 'Grand Scenic': '2004 2009 2016-2022', Kadjar: '2015-2022', Kangoo: '1998 2008 2021',
    Koleos: '2008-2015 2017-2023', Laguna: '1994 2001 2008-2015', Latitude: '2011-2015', Master: '1998 2010 2024', Megane: '1996 2003 2009 2016-2024',
    'Megane E-Tech': '2022', Modus: '2004-2012', Safrane: '1992-2000', Scenic: '1997 2003 2009 2016-2022 2024', Talisman: '2016-2022',
    Trafic: '1981 2001 2015', Twingo: '1993 2008 2015-2024 2026', Twizy: '2012-2023', 'Vel Satis': '2002-2009', Wind: '2010-2013', Zoe: '2013-2024',
  },
  Rover: { '25': '1999-2005', '45': '1999-2005', '75': '1999-2005', '200': '1989 1996-1999', '400': '1990 1995-1999', '600': '1993-1999' },
  Saab: { '9-3': '1998 2003-2012', '9-5': '1998 2010-2012', '9-7X': '2005-2009', '900': '1979 1994-1998', '9000': '1985-1998' },
  Seat: {
    Alhambra: '1996 2011-2020', Altea: '2004-2015', 'Altea XL': '2007-2015', Arona: '2018', Arosa: '1997-2004', Ateca: '2016-2026', Cordoba: '1994 2003-2009',
    Exeo: '2009-2013', Ibiza: '1993 2002 2008 2017', Inca: '1996-2003', Leon: '2000 2005 2013 2020', Mii: '2012-2021', Tarraco: '2019-2024',
    Toledo: '1991 1999 2005-2009 2013-2019',
  },
  Skoda: {
    Citigo: '2012-2020', Enyaq: '2021', Fabia: '2000 2007 2015 2022', Felicia: '1995-2001', Kamiq: '2020', Karoq: '2018', Kodiaq: '2017 2024',
    Octavia: '1997 2004 2013 2020', Rapid: '2013-2019', Roomster: '2006-2015', Scala: '2019', Superb: '2002 2008 2015 2024', Yeti: '2009-2017',
  },
  Smart: { '#1': '2023', '#3': '2024', Forfour: '2004-2006 2015-2021', Fortwo: '1998 2007 2015-2024', Roadster: '2003-2005' },
  SsangYong: { Korando: '1997-2006 2011 2019', Musso: '1995-2005 2018', Rexton: '2002 2017', Tivoli: '2015' },
  Subaru: {
    BRZ: '2012-2020', Forester: '1997 2002 2008 2013 2019 2025', Impreza: '1993 2001 2007 2012 2017 2024', Legacy: '1994 1999 2004 2009-2014',
    Levorg: '2015-2021', Outback: '2000 2004 2009 2015 2021-2026', Solterra: '2022', XV: '2012 2018-2023',
  },
  Suzuki: {
    Across: '2021', Alto: '1995 2002 2009-2014', Baleno: '1995-2002 2016-2020', Celerio: '2015-2019', 'Grand Vitara': '1998 2005-2015',
    Ignis: '2000-2008 2017-2024', Jimny: '1998 2019-2024', 'S-Cross': '2013 2022', Splash: '2008-2015', Swift: '1990-2003 2005 2010 2017 2024', SX4: '2006-2014',
    Vitara: '1988-1998 2015', 'Wagon R': '1997 2000-2008',
  },
  Tesla: { 'Model 3': '2019', 'Model S': '2013-2025', 'Model X': '2016-2025', 'Model Y': '2021' },
  Toyota: {
    Auris: '2007 2013-2018', Avensis: '1998 2003 2009-2018', 'Avensis Verso': '2001-2009', Aygo: '2005 2014-2021', 'Aygo X': '2022', bZ4X: '2022',
    'C-HR': '2017 2024', Camry: '2019-2024', Carina: '1992-1997', Celica: '1994 1999-2006', Corolla: '1992 1997 2002 2007-2010 2019', 'Corolla Cross': '2022',
    'Corolla Verso': '2002 2004-2009', GT86: '2012-2020', Highlander: '2021', Hilux: '1998 2005 2016 2026', iQ: '2009-2015', MR2: '1990-1999 2000-2007',
    Paseo: '1996-1999', Picnic: '1996-2001', Previa: '1990 2000-2006', Prius: '2000 2004 2009 2016 2023', 'Prius+': '2012-2021', Proace: '2013 2016',
    'Proace City': '2020', RAV4: '1994 2000 2006 2013 2019 2026', Starlet: '1990 1996-1999', Supra: '1993-2002 2019-2026', 'Urban Cruiser': '2009-2014',
    Verso: '2009-2018', 'Verso-S': '2011-2016', Yaris: '1999 2006 2012 2020', 'Yaris Cross': '2021', 'Yaris Verso': '2000-2005',
  },
  Volkswagen: {
    Amarok: '2010 2023', Arteon: '2017-2024', Beetle: '2012-2019', Bora: '1999-2005', Caddy: '1996 2004 2021', California: '2004 2016 2024',
    Caravelle: '1991 2004 2016 2025', Corrado: '1989-1995', Crafter: '2006 2017', Eos: '2006-2015', Fox: '2005-2011', Golf: '1992 1998 2004 2009 2013 2020',
    'Golf Plus': '2005-2014', 'Golf Sportsvan': '2014-2020', 'ID. Buzz': '2022', 'ID.3': '2020', 'ID.4': '2021', 'ID.5': '2022-2026', 'ID.7': '2023',
    Jetta: '2006 2011-2018', LT: '1996-2006', Lupo: '1999-2005', Multivan: '2004 2016 2022', 'New Beetle': '1999-2010', Passat: '1997 2005 2011 2015 2024',
    'Passat CC': '2008-2016', Phaeton: '2002-2016', Polo: '1995 2002 2010 2018', Scirocco: '2008-2017', Sharan: '1995 2011-2022', 'T-Cross': '2019',
    'T-Roc': '2018 2026', Taigo: '2022', Tiguan: '2008 2016 2024', 'Tiguan Allspace': '2018-2024', Touareg: '2003 2010 2018-2026', Touran: '2003 2016',
    Transporter: '1991 2004 2016 2025', 'Up!': '2012-2023', Vento: '1992-1998',
  },
  Volvo: {
    '240': '1974-1993', '440': '1988-1996', '460': '1990-1996', '480': '1986-1995', '740': '1984-1992', '850': '1992-1997', '940': '1990-1998',
    '960': '1990-1997', C30: '2007-2013', C40: '2021', C70: '1997 2006-2013', EX30: '2024', S40: '1996 2004-2012', S60: '2001 2010 2019-2024',
    S70: '1997-2000', S80: '1998 2006-2016', S90: '1997-1998 2016', V40: '1996-2004 2012-2019', V50: '2004-2012', V60: '2011 2018',
    V70: '1997 2000 2008-2016', V90: '1997-1998 2016-2025', XC40: '2018', XC60: '2009 2017', XC70: '2000 2008-2016', XC90: '2003 2015',
  },
};

export type YearRange = [from: number, to: number | null];

/** "1998 2004-2008 2013" -> [[1998, 2003], [2004, 2008], [2013, null]]. */
export function readRanges(notation: string): YearRange[] {
  const parts = notation.trim().split(/\s+/).map((part) => part.split('-').map(Number));
  return parts.map(([from, to], i) => [from, to ?? (parts[i + 1] ? parts[i + 1][0] - 1 : null)]);
}

const BY_CAR = new Map<string, YearRange[]>();
for (const [make, models] of Object.entries(YEARS)) {
  for (const [model, notation] of Object.entries(models)) BY_CAR.set(`${makeKey(make)}|${carKey(model)}`, readRanges(notation));
}

/** The ready-made ranges of build years for a model, oldest first; none when the model is not listed. */
export const generationYears = (make: string, model: string): YearRange[] => BY_CAR.get(`${makeKey(make)}|${carKey(model)}`) ?? [];

/** For the tests: every make and model the list names. */
export const LISTED_YEARS: { make: string; model: string; ranges: YearRange[] }[] = Object.entries(YEARS)
  .flatMap(([make, models]) => Object.entries(models).map(([model, notation]) => ({ make, model, ranges: readRanges(notation) })));
