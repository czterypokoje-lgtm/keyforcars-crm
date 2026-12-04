-- KeyForCars: link the barcodes of the NEW drawer labels (cabinet photos of 2026-12-04) to their article.
-- These 42 codes were not in the list of 2026-11-21 (drawer-barcodes.sql). The numbers were read by eye from
-- the photos (the bars were too fine to decode), so check each drawer once with the scanner afterwards.
-- CHRC01 is added too: the November list has 3922437624458 for it, which is not a valid EAN; the label reads 3922423624458.
-- Not readable in the photos, link these by scanning: CRRC13, FDCC03, FDRC15, FDRC20, FDRC21, FDRC22, FDRC23, FDRC24, FDRC25.
-- Run once in Supabase → SQL editor of the KeyForCars project. Safe to run again (already linked ones are skipped):
-- a barcode already on the article is skipped, one used by another article is refused.
with m(code, ean) as (values
  ('ALRC07','3921341856091'),
  ('AURC09','3921341853972'),
  ('AURC10','3921341854108'),
  ('AURC11','3921341854880'),
  ('AURC12','3921341855850'),
  ('AURC13','3921341856244'),
  ('AURC14','3921341856440'),
  ('AURC15','3921341856482'),
  ('BMCC01','3921341855653'),
  ('BMRC18','3921341853867'),
  ('BMRC19','3921341853868'),
  ('BMRC20','3921341853913'),
  ('BMRC21','3921341853914'),
  ('BMRC22','3921341854134'),
  ('BMRC23','3921341854667'),
  ('BMRC24','3921341854684'),
  ('BMRC25','3921341855069'),
  ('BMRC26','3921341855080'),
  ('BMRC27','3921341855084'),
  ('BMRC28','3921341856149'),
  ('BMRC29','3921341856177'),
  ('BYRC01','3921341856276'),
  ('CDRC02','3921341855872'),
  ('CERC02','3921341855858'),
  ('CHCC01','3927001079422'),
  ('CHRC01','3922423624458'),
  ('CRRC14','3921341854407'),
  ('CRRC15','3921341854408'),
  ('CRRC16','3921341854409'),
  ('CRRC17','3921341854655'),
  ('CRRC18','3921341854656'),
  ('CRRC19','3921341854952'),
  ('CRRC20','3921341854955'),
  ('CRRC21','3921341854956'),
  ('CRRC22','3921341855324'),
  ('CRRC23','3921341855369'),
  ('CRRC24','3921341856030'),
  ('CRRC25','3921341856095'),
  ('FDCC01','3926954653208'),
  ('FDRC16','3921341854105'),
  ('FDRC17','3921341854728'),
  ('FDRC18','3921341854804'),
  ('FDRC19','3921341854953')
),
hit as (
  select m.code, m.ean, min(a.code) as article, count(*) as n
    from m join public.kfc_articles a on upper(a.sku) = m.code or upper(a.code) = m.code
   group by m.code, m.ean
),
linked as (
  update public.kfc_articles a
     set ean = coalesce(a.ean, '{}') || h.ean
    from hit h
   where h.n = 1 and a.code = h.article
     and not (h.ean = any(coalesce(a.ean, '{}')))
     and not exists (select 1 from public.kfc_articles o
                      where o.code <> h.article and h.ean = any(coalesce(o.ean, '{}')))
  returning a.code
)
select m.code, m.ean, h.article,
       case when l.code is not null then 'linked'
            when h.code is null then 'NOT IN CATALOGUE'
            when h.n > 1 then 'SKIPPED: SKU on several articles'
            when exists (select 1 from public.kfc_articles x where x.code = h.article and m.ean = any(coalesce(x.ean, '{}'))) then 'already linked'
            else 'REFUSED: barcode on another article' end as result
  from m
  left join hit h on h.code = m.code
  left join linked l on l.code = h.article
 order by result, m.code;
