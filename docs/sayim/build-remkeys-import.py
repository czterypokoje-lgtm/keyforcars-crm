#!/usr/bin/env python3
"""Çekmecesi olan ama CRM'de kartı olmayan ürünler için Artikelbeheer ▸ Import dosyası (remkeys.com verisinden).

Kaynaklar:
  - docs/sayim/raf-etiketleri-2026-11-21.csv   (922 çekmece; in_catalogus = NEE olanlar CRM'de yok)
  - kfc/main:src/data/keyforcars-profiles.json  (remkeys.com, keyforcars.nl, klapsleutels.nl ürün profilleri)

Çalıştırma (repo kökünden):  python3 docs/sayim/build-remkeys-import.py
Çıktı (docs/sayim/):
  remkeys-import-audi-vw.csv   Audi + VW grubu (VG, AU önekli çekmeceler)
  remkeys-import-diger.csv     remkeys'te bulunan diğer markalar
  remkeys-bulunamayan.csv      remkeys'te de olmayan çekmeceler (elle kart açılacak)
Import ekranı: SKU ile eşleştirir; SKU CRM'de yoksa yeni kart (KFC-1-…) açar, barkodu, özellikleri ve araçları ekler.
"""
import collections
import csv
import json
import re
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent

profiles = json.loads(subprocess.check_output(['git', 'show', 'kfc/main:src/data/keyforcars-profiles.json'], cwd=ROOT))
drawers = list(csv.DictReader(open(HERE / 'raf-etiketleri-2026-11-21.csv', encoding='utf-8'), delimiter=';'))

by_sku = collections.defaultdict(list)
for p in profiles:
    by_sku[p['sku'].strip().upper()].append(p)

VW_GROUP = {'AU', 'VG'}
PREFIX_BRAND = {'AU': 'Audi', 'VG': 'Volkswagen', 'SE': 'Seat', 'SK': 'Skoda', 'PO': 'Porsche', 'FD': 'Ford', 'OP': 'Opel',
                'RN': 'Renault', 'PC': 'Peugeot / Citroën', 'TY': 'Toyota', 'ME': 'Mercedes-Benz', 'BM': 'BMW', 'NS': 'Nissan',
                'VL': 'Volvo', 'FT': 'Fiat', 'KI': 'Kia', 'HY': 'Hyundai', 'AL': 'Alfa Romeo', 'BN': 'Bentley', 'BY': 'BYD',
                'JG': 'Jaguar', 'LR': 'Land Rover', 'MA': 'Mazda', 'MI': 'Mitsubishi', 'CR': 'Chrysler', 'HN': 'Honda'}
MAKES = ['Land Rover', 'Range Rover', 'Alfa Romeo', 'Mercedes-Benz', 'Mercedes', 'Aston Martin', 'Rolls Royce', 'Volkswagen',
         'VW', 'Audi', 'Seat', 'Cupra', 'Skoda', 'Škoda', 'Porsche', 'Bentley', 'Lamborghini', 'Ford', 'Opel', 'Vauxhall',
         'Renault', 'Dacia', 'Peugeot', 'Citroen', 'Citroën', 'DS', 'Toyota', 'Lexus', 'BMW', 'Mini', 'Nissan', 'Volvo',
         'Fiat', 'Kia', 'Hyundai', 'Jaguar', 'Mazda', 'Mitsubishi', 'Chrysler', 'Jeep', 'Dodge', 'Honda', 'BYD', 'Smart',
         'Iveco', 'MAN', 'DAF', 'Scania', 'Opel/Vauxhall', 'Suzuki', 'Subaru', 'Chevrolet', 'Chery', 'Rover', 'MG', 'Abarth',
         'Kawasaki', 'Kawaski', 'Lancia', 'Isuzu', 'Ssangyong', 'SsangYong', 'Infiniti', 'Saab', 'Tesla', 'Cadillac', 'Lincoln',
         'Maserati', 'Ferrari', 'Hummer', 'Daihatsu', 'Daewoo', 'Proton', 'Acura', 'Scion', 'Buick', 'GMC', 'Ram']
JUNK = re.compile(r'^(\d+\.\s|the |what |there |difference |product code|type:|anti-glare|[•✔–-])|:|\ufe0f|\.\s*$|\b(remove|insert|press|open|battery|please)\b', re.I)


def key_type(text):
    t = text.lower()
    for pattern, label in [(r'battery holder|batterij', 'Batterij'), (r'case|shell|housing|behuizing', 'Behuizing'), (r'emergency|keyblade|noodsleutel', 'Noodsleutel'),
                           (r'smart|keyless|kessy|proximity', 'Smart'), (r'flip|klap', 'Klapsleutel'),
                           (r'remote|btn|button|knop', 'Afstandsbediening'), (r'transponder', 'Transponder'),
                           (r'battery', 'Batterij')]:
        if re.search(pattern, t):
            return label
    return ''


def fitments(fits, brand=''):
    out = []
    for f in fits:
        vehicle = (f.get('vehicle') or f.get('text') or '').strip() if isinstance(f, dict) else str(f)
        if not vehicle or vehicle.startswith('⚠'):
            continue
        yf = f.get('from') if isinstance(f, dict) else None
        yt = f.get('to') if isinstance(f, dict) else None
        lead = re.match(r'^(\d{4})\s*[-–]\s*(\d{4})?\s+(.+)$', vehicle)  # "2015-2021 Volkswagen Golf"
        if lead:
            yf, yt, vehicle = yf or lead.group(1), yt or lead.group(2), lead.group(3)
        vehicle = re.sub(r'^Volkawagen\b', 'Volkswagen', vehicle)
        make = next((m for m in MAKES if vehicle.lower().startswith(m.lower() + ' ') or vehicle.lower() == m.lower()), None)
        if make:
            model = vehicle[len(make):].strip()
        elif brand and len(vehicle) <= 40 and not JUNK.search(vehicle) and not re.match(r'^\d{4}', vehicle):
            make, model = brand, vehicle  # "Punto Evo" bij een Fiat-artikel
        else:  # notlar, parça numaraları, uyarılar: araç değil
            continue
        make = {'VW': 'Volkswagen', 'Škoda': 'Skoda', 'Citroen': 'Citroën', 'Mercedes': 'Mercedes-Benz', 'Opel/Vauxhall': 'Opel',
                'Kawaski': 'Kawasaki', 'SsangYong': 'Ssangyong'}.get(make, make)
        out.append(f"{make}|{model}|{yf or ''}|{yt or ''}".replace(';', ','))
    return '; '.join(dict.fromkeys(out))


def spec(p, *names):
    for k, v in p.get('specs') or []:
        if k.strip().lower() in names:
            return str(v).strip()
    return ''


def profile_row(code, p, barcode, category, status, brand_hint=''):
    facts = p.get('facts') or {}
    name = (p.get('nameNl') or p.get('name') or '').strip()
    raw_buttons = f"{facts.get('buttons') or ''} {spec(p, 'buttons')}"
    m = re.search(r'\d+', raw_buttons) or re.search(r'(\d)\s*\+?\s*\d?\s*(?:btn|button|knop)', name, re.I)
    buttons = m.group(0) if m and m.re.pattern == r'\d+' else (m.group(1) if m else '')
    if buttons and not 0 < int(buttons) <= 12:
        buttons = ''
    blade = ', '.join(facts.get('blade') or []) or spec(p, 'key profile (silca)', 'blade')
    if blade.strip().lower() in ('unknown', 'none', 'n/a', '-', 'emergency keyblade'):
        blade = ""
    brand = (brand_hint or p.get('brand') or spec(p, 'brands', 'brand')).split(',')[0].strip()
    brand = BRAND_FIX.get(brand.lower(), brand)
    return [code, name, category, status, barcode, re.sub(r'^(Other|Universal|\?)$', '', brand),
            facts.get('kind') or key_type(name),
            ', '.join(facts.get('frequency') or []) or spec(p, 'frequency'),
            ', '.join(facts.get('chips') or []) or spec(p, 'transponder chip', 'chip'),
            str(buttons), blade,
            fitments(p.get('fits') or [], '' if brand in ('', 'Other', 'Universal', '?', 'Peugeot / Citroën') else brand), (p.get('links') or [{}])[0].get('url', '')]


BRAND_FIX = {'ren': 'Renault', 'dac': 'Dacia', 'bmw': 'BMW', 'citroen': 'Citroën', 'mercedes': 'Mercedes-Benz',
             'vw': 'Volkswagen', 'vag': 'Volkswagen'}


HEAD = ['sku', 'naam', 'categorie', 'status', 'ean', 'merk', 'sleuteltype', 'frequentie', 'chip', 'knoppen', 'baard',
        'voertuigen', 'bron']
vw, other, missing = [], [], []
for d in drawers:
    if d['in_catalogus'].strip().upper() != 'NEE':
        continue
    code = d['code'].strip().upper()
    found = by_sku.get(code)
    if not found:
        missing.append([code, d['barcode'].strip(), d['controleren'].strip()])
        continue
    p = found[0]
    barcode = d['barcode'].strip() if not d['controleren'].strip() else ''  # twijfelachtige barcode: later koppelen
    row = profile_row(code, p, barcode, 'Automerken', 'held', PREFIX_BRAND.get(code[:2], ''))
    (vw if code[:2] in VW_GROUP else other).append(row)


def write(name, rows, head=HEAD):
    with open(HERE / name, 'w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f, delimiter=';')
        w.writerow(head)
        w.writerows(rows)


write('remkeys-import-audi-vw.csv', vw)
write('remkeys-import-diger.csv', other)
write('remkeys-bulunamayan.csv', missing, ['code', 'barcode', 'controleren'])
# ---------- SQL: same rows straight into the CRM's own import function (kfc_apply_article_import, 0134) ----------
KEY_TYPES = [(r'smart|keyless|proximity', 'smart'), (r'klap|flip', 'flip'), (r'afstand|remote', 'remote'),
             (r'transponder', 'transponder'), (r'nood|emergency', 'emergency'), (r'behuizing|housing|shell|case', 'housing'),
             (r'baard|blade', 'blade'), (r'kaart|card', 'card'), (r'chip', 'chip'), (r'print|pcb', 'pcb'),
             (r'batterij|battery', 'battery'), (r'gereedschap|tool|machine', 'tool')]  # = KEY_TYPES in kfcProductMaster.ts


def sql_row(r):
    sku, name, category, status, ean, brand, ktype, freq, chip, buttons, blade, vehicles, _src = r
    specs = {}
    if brand: specs['brand'] = brand[:60]
    if freq: specs['frequency'] = freq[:40]
    if chip: specs['chip'] = chip[:60]
    if blade: specs['blade'] = blade[:40]
    if buttons.isdigit() and 0 <= int(buttons) <= 12: specs['buttons'] = int(buttons)
    kt = next((v for pat, v in KEY_TYPES if re.search(pat, ktype, re.I)), None) if ktype else None
    if kt: specs['key_type'] = kt
    fits = []
    for part in [x.strip() for x in vehicles.split(';') if x.strip()]:  # = parseFitments ("make|model|from|to")
        make, model, yf, yt = (part.split('|') + ['', '', '', ''])[:4]
        year = lambda s: int(s) if s.strip().isdigit() and 1950 <= int(s) <= 2100 else None
        f = {'make': make.strip()[:60], 'model': model.strip()[:80], 'year_from': year(yf), 'year_to': year(yt)}
        if f['year_from'] and f['year_to'] and f['year_to'] < f['year_from']: f['year_to'] = None
        if f['make']: fits.append(f)
    return {'action': 'create', 'after': {'name': name[:200], 'sku': sku, 'status': status, 'ean': [ean] if ean else []},
            'category_path': category, 'specs': specs, 'fitments': fits[:200]}


def make_sql(rows, title, checksum, fname, extra=''):
    all_rows = [sql_row(r) for r in rows]
    payload = json.dumps(all_rows, ensure_ascii=False)
    assert '$json$' not in payload
    skus = ', '.join("'" + r[0] + "'" for r in rows)
    sql = f"""-- KeyForCars: {len(all_rows)} kart — {title}.
-- Supabase → SQL Editor (KeyForCars projesi, lzdwxkhlscsitstxdgar). Bir kez çalıştırın; ya hepsi ya hiçbiri.
-- CRM'in kendi içe aktarma fonksiyonunu çağırır (Artikelbeheer ▸ Import ile aynı): kod KFC-1-… otomatik verilir,
-- barkod, özellikler (marka, tip, frekans, çip, tuş, baard) ve uyumlu araçlar yazılır, ürün geçmişine 'import' düşer.
-- Güvenlik: SKU'su CRM'de zaten olan satır atlanır; başka ürünün barkodu varsa o barkod eklenmez (kart yine açılır).
-- Tekrar çalıştırılırsa hiçbir şey değişmez (aynı içe aktarma numarası). Üretildi: docs/sayim/build-remkeys-import.py
begin;

do $do$
declare
  v_rows jsonb := $json${payload}$json$::jsonb;
  v_keep jsonb;
  v_result jsonb;
begin
  if (select string_agg(profile, ',') from public.crm_install) is distinct from 'keyforcars' then
    raise exception 'Bu veritabanı KeyForCars değil (crm_install). Durdu, hiçbir şey değişmedi.';
  end if;

  select coalesce(jsonb_agg(r), '[]'::jsonb) into v_keep
    from jsonb_array_elements(v_rows) r
   where not exists (select 1 from public.kfc_articles a where upper(a.sku) = upper(r -> 'after' ->> 'sku'));

  select coalesce(jsonb_agg(jsonb_set(r, '{{after,ean}}', coalesce((
           select jsonb_agg(e) from jsonb_array_elements_text(r -> 'after' -> 'ean') e
            where not exists (select 1 from public.kfc_articles a where a.tracking = 'quantity' and e = any(a.ean))), '[]'::jsonb))), '[]'::jsonb)
    into v_keep from jsonb_array_elements(v_keep) r;

  v_result := public.kfc_apply_article_import('{checksum}', '{fname}', 'KFC-1-', v_keep, null);
  raise notice 'Sonuç: %', v_result;
end
$do$;
{extra}
commit;

-- Kontrol: açılan kartlar (beklenen {len(all_rows)} satır)
select a.code, a.sku, a.name, a.ean, s.key_type, s.frequency, s.blade,
       (select count(*) from public.kfc_article_fitments f where f.article_code = a.code) as arac
  from public.kfc_articles a left join public.kfc_article_specs s on s.article_code = a.code
 where a.sku in ({skus})
 order by a.sku;
"""
    (HERE / fname).write_text(sql, encoding='utf-8')


make_sql(vw + other, f"çekmecesi olan, CRM'de olmayan; veriler remkeys.com'dan — Audi/VW {len(vw)}, diğer {len(other)}",
         'sql:remkeys-cekmeceler-2026-11-24', 'remkeys-import-cekmeceler.sql')

# Hiçbir kaynakta olmayan çekmeceler: koddan marka + tip, geçici ad. Sayımda okutulup sayılabilsin; ad sonra düzeltilir.
TYPE_NAME = {'RK': ('afstandsbediening', 'Afstandsbediening'), 'RC': ('behuizing', 'Behuizing'),
             'KB': ('sleutelblad', 'blade'), 'TK': ('transpondersleutel', 'Transponder'), 'TP': ('transponderchip', 'Transponder')}
placeholder = []
for code, barcode, check in missing:
    if code.startswith('TP'):  # transponderchips: TP15, TP48N1, TPX3 …
        word, ktype, brand = 'Transponderchip', 'chip', ''
    else:
        word, ktype = TYPE_NAME.get(code[2:4], ('artikel', ''))
        brand = PREFIX_BRAND.get(code[:2], '')
    name = f"{brand} {word} {code} · naam aanvullen".strip()
    placeholder.append([code, name, 'Automerken', 'held', '' if check else barcode, brand, ktype, '', '', '', '', '', ''])
make_sql(placeholder, "çekmecesi olan, hiçbir kaynakta olmayan; GEÇİCİ AD (· naam aanvullen), sayım için",
         'sql:cekmece-gecici-kartlar-2026-11-24', 'cekmece-gecici-kartlar.sql')

fit = lambda rows: sum(1 for r in rows if r[11])
print(f'Audi/VW: {len(vw)} (araçlı {fit(vw)}) · diğer: {len(other)} (araçlı {fit(other)}) · remkeys’te yok: {len(missing)}')

# ---------- Remkeys katalog: CRM'de ve çekmece listesinde olmayan bütün remkeys ürünleri ----------
# Durum 'on_demand' (Op bestelling): depoda olup olmadığı bilinmiyor. Sayımda bulunan, Bulk ekranında 'Voorraad' yapılır.
# Kategori 'Remkeys' (yoksa açılır). Fotoğraf: remkeys büyük görseli, yalnızca fotoğrafı boş kartlara.
stock = json.loads(subprocess.check_output(['git', 'show', 'kfc/main:src/data/keyforcars-stock.json'], cwd=ROOT))
taken = {i['sku'].strip().upper() for i in stock} | {d['code'].strip().upper() for d in drawers}
catalogue, seen = [], set()
for p in profiles:
    sku = p['sku'].strip().upper()
    if not sku or sku in taken or sku in seen or not any(l.get('shop') == 'remkeys.com' for l in p.get('links') or []):
        continue
    seen.add(sku)
    hint = PREFIX_BRAND.get(sku[:2], '') if re.match(r'^[A-Z]{4}\d', sku) else ''
    catalogue.append(profile_row(sku, p, '', 'Remkeys', 'on_demand', hint))
write('remkeys-katalog.csv', catalogue)

images = {p['sku'].strip().upper(): p.get('imageLarge') or p.get('image')
          for p in profiles if any(l.get('shop') == 'remkeys.com' for l in p.get('links') or [])
          and (p.get('imageLarge') or p.get('image'))}
drawer_skus = [r[0] for r in vw + other] + [r[0] for r in placeholder]


def image_sql(skus):
    rows = [{'sku': k, 'image': images[k]} for k in dict.fromkeys(skus) if k in images]
    img_json = json.dumps(rows, ensure_ascii=False)
    assert '$img$' not in img_json
    return f"""
-- Fotoğraf: remkeys görseli, yalnızca fotoğrafı boş olan kartlara.
update public.kfc_articles a set image = x.image
  from jsonb_to_recordset($img${img_json}$img$::jsonb) as x(sku text, image text)
 where upper(a.sku) = x.sku and coalesce(a.image, '') = '';
"""


for old in Path(HERE).glob('remkeys-katalog*.sql'):
    old.unlink()
PART = 1000
parts = [catalogue[i:i + PART] for i in range(0, len(catalogue), PART)]
for n, part in enumerate(parts, 1):
    skus = [r[0] for r in part] + (drawer_skus if n == 1 else [])
    make_sql(part, f"remkeys.com'daki, CRM'de olmayan ürünler, parça {n}/{len(parts)}; durum Op bestelling, kategori Remkeys",
             f'sql:remkeys-katalog-{n}-van-{len(parts)}-2026-11-24', f'remkeys-katalog-{n}-van-{len(parts)}.sql', image_sql(skus))
print(f'Remkeys katalog: {len(catalogue)} (araçlı {sum(1 for r in catalogue if r[11])}) in {len(parts)} parça')
