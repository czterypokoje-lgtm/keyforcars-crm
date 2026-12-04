-- KeyForCars: link the barcodes of the NEW drawer labels of the THIRD cabinet, top ten rows (photos of 2026-12-04, MERC06 to OPRC12).
-- These 21 codes were not in the list of 2026-11-21 (drawer-barcodes.sql). Read from enlarged crops of the photos.
-- The shop's own running numbers (3921341...) have no check digit; the other four were checked against theirs.
-- Run once in Supabase -> SQL editor of the KeyForCars project. Safe to run again (already linked ones are skipped):
-- a barcode already on the article is skipped, one used by another article is refused.
with m(code, ean) as (values
  ('MERC18','3921341854192'),
  ('MERC19','3921341854561'),
  ('MERC20','3921341855541'),
  ('MERC21','3921341855919'),
  ('MERC22','3921341856237'),
  ('MGRC01','3921341855723'),
  ('MGRC02','3921341855724'),
  ('MGRC03','3921341856135'),
  ('MICC02','3923305334182'),
  ('MIRC08','3921341853923'),
  ('MIRC09','3921341853924'),
  ('MIRC10','3921341854654'),
  ('MIRC11','3921341855194'),
  ('MIRC12','3921341855516'),
  ('NSCC02','3925180486154'),
  ('NSCC03','3926426811853'),
  ('NSRC17','3921341855497'),
  ('NSRC18','3921341856029'),
  ('OPCC01','3921341854724'),
  ('OPCC02','3921341854725'),
  ('OPRC11','3922934507479')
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
