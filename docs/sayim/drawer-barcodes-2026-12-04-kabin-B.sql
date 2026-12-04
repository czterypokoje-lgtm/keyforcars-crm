-- KeyForCars: link the barcodes of the NEW drawer labels of the SECOND cabinet (photos of 2026-12-04, FTRC01 to MERC05).
-- These 69 codes were not in the list of 2026-11-21 (drawer-barcodes.sql). Read by eye from the photos:
-- numbers that are real EAN-13 were kept only when their check digit agrees; the shop's own running numbers
-- (3921341...) have no check digit, so check each of those drawers once with the scanner afterwards.
-- Not readable in the photos, link these by scanning: HNRC17, HYRC18, HYRC22, HYRC26, HYRC27, HYRC29, KIRC04, KIRC13, KIRC15, KIRC16, KIRC17, KIRC18, LRRC01, LRRC06, LRRC08, LRRC09, LRRC10, LRRC11, MARC01, MARC04, MARC07, MARC09, MARC10, MARC11, MARC12, MARC13, MERC02, and the CC drawer at B-18-1.
-- Run once in Supabase -> SQL editor of the KeyForCars project. Safe to run again (already linked ones are skipped):
-- a barcode already on the article is skipped, one used by another article is refused.
with m(code, ean) as (values
  ('FTRC15','3921341853746'),
  ('FTRC16','3921341853960'),
  ('FTRC17','3921341854402'),
  ('FTRC18','3921341854850'),
  ('FTRC19','3921341855852'),
  ('FTRC20','3921341855853'),
  ('FTRC21','3921341855981'),
  ('FTRC22','3921341856092'),
  ('FTRC23','3921341856268'),
  ('FTRC24','3921341856450'),
  ('FTRC25','3921341856521'),
  ('GERC01','3921341854473'),
  ('GERC02','3921341854478'),
  ('HNRC18','3921341854925'),
  ('HNRC19','3921341855068'),
  ('HNRC20','3921341855112'),
  ('HNRC21','3921341855529'),
  ('HNRC22','3921341855891'),
  ('HYRC03','3929928175102'),
  ('HYRC04','3927362621698'),
  ('HYRC05','3927991767170'),
  ('HYRC06','3926899989844'),
  ('HYRC07','3921144616469'),
  ('HYRC08','3921571860589'),
  ('HYRC09','3928268612070'),
  ('HYRC10','3927178650882'),
  ('HYRC11','3925083528715'),
  ('HYRC12','3926951848294'),
  ('HYRC13','3922134481210'),
  ('HYRC14','3925232454810'),
  ('HYRC15','3927040156108'),
  ('HYRC16','3921341853926'),
  ('HYRC17','3921341853927'),
  ('HYRC19','3921341854663'),
  ('HYRC20','3921341854932'),
  ('HYRC21','3921341854946'),
  ('HYRC23','3921341855090'),
  ('HYRC24','3921341855198'),
  ('HYRC25','3921341855199'),
  ('HYRC28','3921341856289'),
  ('HYRC30','3921341856453'),
  ('ISRC01','3924532646666'),
  ('IVRC01','3921424455238'),
  ('IVRC02','3921341853366'),
  ('JGRC01','3926782681602'),
  ('JGRC02','3925547475296'),
  ('KIRC01','3921833432073'),
  ('KIRC02','3926325721338'),
  ('KIRC03','3926040400303'),
  ('KIRC05','3928502807279'),
  ('KIRC06','3926588251771'),
  ('KIRC07','3929419299980'),
  ('KIRC08','3926694692338'),
  ('KIRC09','3923909526648'),
  ('KIRC10','3927608277207'),
  ('KIRC11','3929782532103'),
  ('KIRC12','3929671647970'),
  ('KIRC14','3921341855890'),
  ('LRRC02','3924830491906'),
  ('LRRC03','3929431108376'),
  ('LRRC04','3923666188523'),
  ('LRRC05','3928944637250'),
  ('LRRC07','3923729633182'),
  ('MARC02','3925257287851'),
  ('MARC03','3921214952497'),
  ('MARC05','3926482444743'),
  ('MARC06','3928535551842'),
  ('MARC08','3924074736696'),
  ('MERC01','3924343195087')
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
