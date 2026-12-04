-- KeyForCars: stok sayımı ve ürün kartlarının yedeği (veritabanı içinde kopya).
-- Supabase → SQL Editor (KeyForCars projesi, lzdwxkhlscsitstxdgar). İstediğiniz kadar çalıştırabilirsiniz:
-- her çalıştırma saatli yeni bir kopya açar, hiçbir canlı tabloyu değiştirmez.
--
-- Kopyalar ayrı bir "yedek" şemasına gider: yedek.kfc_stock_levels_20261124_2115 gibi.
-- Bu şema uygulamaya ve internete açık değil (anon/authenticated erişemez).
--
-- Geri yükleme gerekirse (ÖNCE bana/teknik kişiye danışın), örnek:
--   select * from yedek.kfc_stock_levels_20261124_2115;   -- yedekteki stok
-- Tamamen silmek için:  drop schema yedek cascade;

create schema if not exists yedek;
revoke all on schema yedek from public, anon, authenticated;

do $do$
declare
  v_suffix text := to_char(now() at time zone 'Europe/Amsterdam', 'YYYYMMDD_HH24MI');
  v_table text;
begin
  foreach v_table in array array[
    'kfc_locations', 'kfc_stock_levels', 'kfc_stock_moves', 'kfc_count_batches', 'kfc_count_photos',
    'kfc_articles', 'kfc_categories', 'kfc_article_specs', 'kfc_article_fitments'
  ] loop
    if to_regclass('public.' || v_table) is null then
      raise notice 'Tablo yok, atlandı: %', v_table;
      continue;
    end if;
    if to_regclass('yedek.' || v_table || '_' || v_suffix) is not null then
      raise exception 'Bu dakikanın yedeği zaten var (yedek.%_%). Bir dakika sonra tekrar deneyin.', v_table, v_suffix;
    end if;
    execute format('create table yedek.%I as table public.%I', v_table || '_' || v_suffix, v_table);
    execute format('revoke all on yedek.%I from public, anon, authenticated', v_table || '_' || v_suffix);
  end loop;
end
$do$;

-- Kontrol: bu yedekte ne var (canlı ile yan yana, sayılar aynı olmalı).
select y.relname as yedek_tablo,
       (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from yedek.%I', y.relname), false, true, '')))[1]::text::int as yedek_satir,
       (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', regexp_replace(y.relname, '_\d{8}_\d{4}$', '')), false, true, '')))[1]::text::int as canli_satir
  from pg_class y
  join pg_namespace n on n.oid = y.relnamespace and n.nspname = 'yedek'
 where y.relkind = 'r'
   and substring(y.relname from '\d{8}_\d{4}$') = (   -- en son alınan yedek
         select max(substring(c.relname from '\d{8}_\d{4}$')) from pg_class c
           join pg_namespace s on s.oid = c.relnamespace and s.nspname = 'yedek' where c.relkind = 'r')
 order by 1;
