#!/usr/bin/env python3
"""KeyForCars stok sayımı: A4 sayım listesi (HTML, yazdırılır) + adet giriş dosyası (CSV, Excel).

Kaynaklar:
  - docs/sayim/raf-etiketleri-2026-11-21.csv  (922 çekmece, 21-11 fotoğraflarından)
  - kfc/main:src/data/keyforcars-stock.json    (1.704 ürün kartı, canlı CRM ile aynı kaynak)

Çalıştırma (repo kökünden):  python3 docs/sayim/build-sayim-listesi.py
Çıktı: docs/sayim/sayim-listesi-A4.html, docs/sayim/sayim-giris.csv
"""
import collections
import csv
import html
import json
import re
import subprocess
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent

items = json.loads(subprocess.check_output(['git', 'show', 'kfc/main:src/data/keyforcars-stock.json'], cwd=ROOT))
drawers = list(csv.DictReader(open(HERE / 'raf-etiketleri-2026-11-21.csv', encoding='utf-8'), delimiter=';'))

by_sku = collections.defaultdict(list)
for it in items:
    by_sku[it['sku'].strip().upper()].append(it)

TYPES = [('RK', 'Afstandsbedieningen (RK)'), ('RC', 'Sleutelbehuizingen (RC)'), ('KB', 'Sleutelbladen (KB)'),
         ('TK', 'Sleutels (TK)')]


def drawer_type(code):
    m = re.match(r'^[A-Z]{2}([A-Z]{2})\d', code)
    t = m.group(1) if m else ''
    return t if t in dict(TYPES) else 'OTHER'


rows = []  # dicts: section, group, code, crm, name, in_crm, note
seen_cards = set()

# Bölüm 1: çekmeceler, tür sırasıyla, kod sırasıyla
groups = collections.defaultdict(list)
for d in drawers:
    groups[drawer_type(d['code'].strip().upper())].append(d)
for key, label in TYPES + [('OTHER', 'Overige laden')]:
    for d in sorted(groups.get(key, []), key=lambda r: r['code'].upper()):
        code = d['code'].strip().upper()
        cards = by_sku.get(code, [])
        for c in cards:
            seen_cards.add(c['id'])
        note = ''
        if len(cards) > 1:
            note = 'Ortak SKU: ' + ', '.join(c['id'] for c in cards)
        if not cards and d['controleren'].strip():
            note = 'Barkodu kontrol et'
        rows.append({
            'section': 1, 'group': label, 'code': code,
            'crm': cards[0]['id'] if len(cards) == 1 else ('' if not cards else 'bkz. not'),
            'name': (cards[0]['name'] if cards else d['naam'].strip()) or '',
            'in_crm': bool(cards), 'note': note,
        })

# Bölüm 2: çekmecesi olmayan katalog ürünleri, kategori + SKU sırasıyla
rest = [it for it in items if it['id'] not in seen_cards]
for it in sorted(rest, key=lambda i: ((i.get('category') or 'zz Kategorisiz').lower(), i['sku'].upper(), i['id'])):
    sku = it['sku'].strip().upper()
    shared = len(by_sku.get(sku, [])) > 1
    rows.append({
        'section': 2, 'group': it.get('category') or 'Kategorisiz',
        'code': sku or it['id'], 'crm': it['id'], 'name': it['name'],
        'in_crm': True, 'note': 'Ortak SKU: CRM kodu ile gir' if shared else '',
    })

for n, r in enumerate(rows, 1):
    r['no'] = n

# ---------- CSV (Excel, ; ayraçlı, UTF-8 BOM) ----------
with open(HERE / 'sayim-giris.csv', 'w', encoding='utf-8-sig', newline='') as f:
    w = csv.writer(f, delimiter=';')
    w.writerow(['sira', 'bolum', 'grup', 'kod', 'crm_kodu', 'urun', 'crm_de_var', 'not', 'raf', 'bak', 'adet'])
    for r in rows:
        w.writerow([r['no'], 'Çekmece' if r['section'] == 1 else 'Çekmecesiz', r['group'], r['code'], r['crm'],
                    r['name'], 'ja' if r['in_crm'] else 'NEE', r['note'], '', '', ''])

# ---------- HTML (A4) ----------
counts = collections.Counter(r['section'] for r in rows)
not_in_crm = sum(1 for r in rows if not r['in_crm'])
today = date.today().strftime('%d-%m-%Y')


def esc(s):
    return html.escape(s or '')


body = []
current = None
for r in rows:
    key = (r['section'], r['group'])
    if key != current:
        if current is not None:
            body.append('</tbody></table>')
        if current is None or current[0] != r['section']:
            title = ('Bölüm 1 · Çekmeceler (etiketli laden)' if r['section'] == 1
                     else 'Bölüm 2 · Çekmecesi olmayan ürünler')
            body.append(f'<h2 class="section{" break" if r["section"] == 2 else ""}">{title}</h2>')
        size = sum(1 for x in rows if (x['section'], x['group']) == key)
        body.append(f'<table><colgroup><col class="no"><col class="ok"><col class="code"><col class="name"><col class="loc"><col class="qty"><col class="note"></colgroup><thead><tr class="grp"><th colspan="7">{esc(r["group"])} <span>({size})</span></th></tr>'
                    '<tr><th class="no">#</th><th class="ok">✓</th><th class="code">Kod</th><th class="name">Ürün</th>'
                    '<th class="loc">Raf / Göz</th><th class="qty">Adet</th><th class="note">Not</th></tr></thead><tbody>')
        current = key
    cls = '' if r['in_crm'] else ' class="missing"'
    crm = f'<small>{esc(r["crm"])}</small>' if r['crm'] and r['crm'] != r['code'] else ''
    note = esc(r['note'])
    if not r['in_crm']:
        note = ('CRM’de yok · ' + note).rstrip(' ·')
    body.append(f'<tr{cls}><td class="no">{r["no"]}</td><td class="ok"><span class="box"></span></td>'
                f'<td class="code"><b>{esc(r["code"])}</b>{crm}</td><td class="name"><span>{esc(r["name"])}</span></td>'
                f'<td class="loc"></td><td class="qty"></td><td class="note">{note}</td></tr>')
body.append('</tbody></table>')

page = f'''<!doctype html>
<html lang="tr"><head><meta charset="utf-8">
<title>KeyForCars stok sayımı · A4 sayım listesi</title>
<style>
@page {{ size: A4; margin: 11mm 9mm 13mm 9mm;
  @bottom-left {{ content: "KeyForCars stok sayımı · {today}"; font: 8pt system-ui, sans-serif; color: #555; }}
  @bottom-right {{ content: "Sayfa " counter(page) " / " counter(pages); font: 8pt system-ui, sans-serif; color: #555; }} }}
* {{ box-sizing: border-box; }}
body {{ font: 9pt/1.25 system-ui, -apple-system, "Segoe UI", sans-serif; color: #111; margin: 0; }}
.screen {{ max-width: 200mm; margin: 0 auto; padding: 8mm 0; }}
h1 {{ font-size: 15pt; margin: 0 0 2mm; }}
.meta {{ display: grid; grid-template-columns: repeat(4, 1fr); gap: 2mm; margin: 3mm 0; }}
.meta div {{ border: 0.3mm solid #999; padding: 1.5mm 2mm; min-height: 10mm; font-size: 8pt; color: #444; }}
.meta b {{ display: block; font-size: 11pt; color: #111; }}
.howto {{ border: 0.3mm solid #111; padding: 2mm 3mm; margin: 0 0 4mm; font-size: 8.5pt; }}
.howto ol {{ margin: 1mm 0 0; padding-left: 5mm; }}
.howto li {{ margin: 0.6mm 0; }}
h2.section {{ font-size: 12pt; margin: 5mm 0 2mm; border-bottom: 0.6mm solid #111; padding-bottom: 1mm; }}
h2.break {{ break-before: page; }}
table {{ width: 100%; border-collapse: collapse; margin: 0 0 3mm; table-layout: fixed; }}
thead {{ display: table-header-group; }}
tr {{ break-inside: avoid; }}
th, td {{ border: 0.25mm solid #9a9a9a; padding: 0.5mm 1.3mm; vertical-align: middle; height: 7.2mm; }}
thead th {{ background: #eee; font-size: 7.5pt; text-align: left; height: auto; }}
tr.grp th {{ background: #111; color: #fff; font-size: 9pt; }}
tr.grp th span {{ font-weight: 400; opacity: .8; }}
col.no {{ width: 9mm; }} col.ok {{ width: 6mm; }} col.code {{ width: 24mm; }} col.loc {{ width: 22mm; }} col.qty {{ width: 15mm; }} col.note {{ width: 27mm; }}
.no {{ text-align: right; color: #666; font-size: 7.5pt; }}
.ok {{ text-align: center; }}
.box {{ display: inline-block; width: 3.2mm; height: 3.2mm; border: 0.3mm solid #333; }}
td.code {{ line-height: 1.05; }}
.code b {{ font-size: 9pt; letter-spacing: .02em; }}
.code small {{ display: block; font-size: 6pt; color: #666; }}
.name {{ font-size: 7.6pt; line-height: 1.15; }}
td.name {{ display: table-cell; }}
td.name > span {{ line-height: 1.1; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }}
.qty {{ background: #fafafa; }}
.note {{ font-size: 6.8pt; color: #444; line-height: 1.1; }}
tr.missing td {{ background: #f1f1f1; }}
tr.missing .note {{ color: #000; font-weight: 600; }}
@media print {{ .screen {{ max-width: none; padding: 0; }} .noprint {{ display: none; }} }}
.noprint {{ background: #fff8d6; border: 1px solid #e0c64b; padding: 8px 12px; margin-bottom: 12px; font-size: 10pt; }}
</style></head><body><div class="screen">
<div class="noprint">Yazdırırken: <b>A4</b>, ölçek <b>%100</b>, kenar boşlukları <b>Varsayılan</b>, “Arka plan grafikleri” açık.
Toplam {len(rows)} satır, yaklaşık {round(len(rows) / 40)} sayfa.</div>
<h1>KeyForCars · Stok sayımı</h1>
<div class="meta">
  <div>Çekmece<b>{counts[1]}</b></div><div>Çekmecesiz ürün<b>{counts[2]}</b></div>
  <div>CRM’de olmayan çekmece<b>{not_in_crm}</b></div><div>Sayan / tarih<b>&nbsp;</b></div>
</div>
<div class="howto"><b>Nasıl sayılır</b>
<ol>
<li>Her satır bir ürün. Kaç adet varsa <b>Adet</b> sütununa yazın. Hiç yoksa <b>0</b> yazın, boş bırakmayın.</li>
<li><b>Raf / Göz</b>: ürünün durduğu yer (örnek <b>A-03 / B12</b>). Çekmecelerde raf numarası yeterli.</li>
<li>Bitince <b>✓</b> kutusunu işaretleyin. Aynı ürünü iki kişi saymasın; sayfaları kişilere paylaştırın.</li>
<li>Gri satırlar (<b>CRM’de yok</b>): sayın ve yazın; CRM’de kart açıldıktan sonra girilir.</li>
<li><b>Ortak SKU</b> notlu satırlar: aynı kodu taşıyan birden çok kart var; girerken küçük yazılan CRM kodunu (KFC-…) kullanın.</li>
<li>Listede olmayan bir ürün bulursanız son sayfadaki boş satırlara kod, ad, yer ve adedi yazın.</li>
</ol>
Adetler sayım bitince <b>sayim-giris.csv</b> dosyasına aynı sırayla (# numarası) bir kere girilir.</div>
{"".join(body)}
<h2 class="section break">Listede olmayan ürünler</h2>
<table><colgroup><col class="no"><col class="code"><col class="name"><col class="loc"><col class="qty"><col class="note"></colgroup><thead><tr><th class="no">#</th><th class="code">Kod</th><th class="name">Ürün</th><th class="loc">Raf / Göz</th><th class="qty">Adet</th><th class="note">Not</th></tr></thead><tbody>
{"".join('<tr><td class="no"></td><td class="code"></td><td class="name"></td><td class="loc"></td><td class="qty"></td><td class="note"></td></tr>' for _ in range(38))}
</tbody></table>
</div></body></html>'''

(HERE / 'sayim-listesi-A4.html').write_text(page, encoding='utf-8')
print(f'{len(rows)} satır: çekmece {counts[1]}, çekmecesiz {counts[2]}, CRM’de olmayan {not_in_crm}')
