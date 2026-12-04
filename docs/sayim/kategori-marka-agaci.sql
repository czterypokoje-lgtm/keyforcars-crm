-- KeyForCars: categorieën per merk — Automerken ▸ <merk>, Motormerken ▸ <merk>.
-- Supabase → SQL Editor (KeyForCars-project, lzdwxkhlscsitstxdgar). Eén keer uitvoeren; alles of niets.
--
-- Waarom: de boom kwam 1-op-1 uit WooCommerce. Bijna alles stond in één bak "Automerken", een paar merken
-- hadden een eigen categorie op het hoogste niveau, 123 artikelen geen categorie, en de remkeys-kaarten in "Remkeys".
--
-- Wat het doet:
--   1. Merkcategorieën op het hoogste niveau (Alfa Romeo, Volvo, Kawasaki …) gaan onder Automerken of Motormerken.
--   2. Artikelen in Automerken, Remkeys, motormerken of zonder categorie krijgen hun merk:
--        a) uit de ladecode (AURK09 → Audi, VGRC10 → Volkswagen …),
--        b) anders uit het merk bij de specificaties,
--        c) anders uit een merknaam in de artikelnaam (niet "smart", "mini", "ds" e.d.: die zijn ook gewone woorden).
--      Zonder merk, op naam: Batterijen, Transponders, Accessoires, Gereedschap en software, Sloten,
--      Universele sleutels en afstandsbedieningen; wat daar niet in past blijft waar het stond.
--   3. Via kfc_bulk_update_articles (zoals de Bulk-editor): elke wijziging staat in de artikelgeschiedenis.
--   Batterijen, Transponders, Reparatie's en andere categorieën blijven zoals ze zijn. Voorraad, tellingen,
--   prijzen en barcodes worden niet aangeraakt. Nog een keer uitvoeren verandert niets meer.
begin;

create temp table _brand (key text primary key, brand text not null, moto boolean not null default false,
                          in_name boolean not null default true) on commit drop;
insert into _brand (key, brand, moto, in_name) values
  ('alfa romeo','Alfa Romeo',false,true), ('alfa','Alfa Romeo',false,false), ('audi','Audi',false,true),
  ('bentley','Bentley',false,true), ('bmw','BMW',false,true), ('byd','BYD',false,true), ('cadillac','Cadillac',false,true),
  ('chevrolet','Chevrolet',false,true), ('chery','Chery',false,true), ('chrysler','Chrysler',false,true),
  ('citroen','Peugeot / Citroën',false,true), ('citroën','Peugeot / Citroën',false,true), ('peugeot','Peugeot / Citroën',false,true),
  ('ds','Peugeot / Citroën',false,false), ('peugeot / citroën','Peugeot / Citroën',false,false), ('psa','Peugeot / Citroën',false,true),
  ('dacia','Dacia',false,true), ('dac','Dacia',false,false), ('daewoo','Daewoo',false,true), ('daihatsu','Daihatsu',false,true),
  ('dodge','Dodge',false,true), ('ferrari','Ferrari',false,true), ('fiat','Fiat',false,true), ('abarth','Fiat',false,true),
  ('ford','Ford',false,true), ('geely','Geely',false,true), ('honda','Honda',false,true), ('hummer','Hummer',false,true),
  ('hyundai','Hyundai',false,true), ('infiniti','Infiniti',false,true), ('isuzu','Isuzu',false,true), ('iveco','Iveco',false,true),
  ('jaguar','Jaguar',false,true), ('jeep','Jeep',false,true), ('kia','Kia',false,true), ('lamborghini','Lamborghini',false,true),
  ('lancia','Lancia',false,true), ('land rover','Land/Range Rover',false,true), ('range rover','Land/Range Rover',false,true),
  ('land/range rover','Land/Range Rover',false,true), ('lexus','Lexus',false,true), ('maserati','Maserati',false,true),
  ('mazda','Mazda',false,true), ('mercedes','Mercedes-Benz',false,true), ('mercedes-benz','Mercedes-Benz',false,true),
  ('mini','Mini',false,false), ('mitsubishi','Mitsubishi',false,true), ('nissan','Nissan',false,true),
  ('opel','Opel',false,true), ('vauxhall','Opel',false,true), ('opel/vauxhall','Opel',false,true), ('porsche','Porsche',false,true),
  ('ren','Renault',false,false), ('renault','Renault',false,true), ('rover','Rover',false,true), ('mg','MG',false,false), ('lada','Lada',false,true), ('proton','Proton',false,true),
  ('rolls royce','Rolls Royce',false,true), ('rolls-royce','Rolls Royce',false,true), ('lynk & co','Lynk & Co',false,true),
  ('tata','Tata',false,true), ('mclaren','McLaren',false,true), ('mondial','Mondial',true,true), ('saab','Saab',false,true),
  ('seat','Seat',false,true), ('cupra','Seat',false,true), ('skoda','Skoda',false,true), ('škoda','Skoda',false,true),
  ('smart','Smart',false,false), ('ssangyong','Ssangyong',false,true), ('subaru','Subaru',false,true), ('suzuki','Suzuki',false,true),
  ('tesla','Tesla',false,true), ('toyota','Toyota',false,true), ('volkswagen','Volkswagen',false,true), ('vw','Volkswagen',false,true),
  ('vag','Volkswagen',false,true), ('volvo','Volvo',false,true),
  ('aprilia','Aprilia',true,true), ('benelli','Benelli',true,true), ('derbi','Derbi',true,true), ('ducati','Ducati',true,true),
  ('gilera','Gilera en Piagio',true,true), ('piaggio','Gilera en Piagio',true,true), ('piagio','Gilera en Piagio',true,true),
  ('vespa','Gilera en Piagio',true,true), ('gilera en piagio','Gilera en Piagio',true,false),
  ('harley','Harley Davidson',true,true), ('harley davidson','Harley Davidson',true,true), ('harley-davidson','Harley Davidson',true,true),
  ('kawasaki','Kawasaki',true,true), ('kawaski','Kawasaki',true,true), ('ktm','KTM',true,true), ('moto guzzi','Moto Guzzi',true,true),
  ('mv agusta','MV Agusta',true,true), ('triumph','Triumph',true,true), ('yamaha','Yamaha',true,true);

-- Ladecodes: twee letters merk + soort + nummer (AURK09, VGRC10, FDKB04, DCRK01 …). Alleen zekere voorvoegsels.
create temp table _prefix (prefix text primary key, brand text not null) on commit drop;
insert into _prefix values
  ('AL','Alfa Romeo'), ('AU','Audi'), ('BM','BMW'), ('BN','Bentley'), ('BY','BYD'), ('CH','Chevrolet'), ('CR','Chrysler'),
  ('DC','Dacia'), ('DO','Dodge'), ('DH','Daihatsu'), ('DW','Daewoo'), ('FD','Ford'), ('FT','Fiat'), ('HN','Honda'),
  ('HY','Hyundai'), ('IS','Isuzu'), ('IV','Iveco'), ('JG','Jaguar'), ('KI','Kia'), ('LR','Land/Range Rover'), ('MA','Mazda'),
  ('ME','Mercedes-Benz'), ('MI','Mitsubishi'), ('NS','Nissan'), ('OP','Opel'), ('PC','Peugeot / Citroën'), ('PO','Porsche'),
  ('RN','Renault'), ('MG','MG'), ('LD','Lada'), ('PT','Proton'), ('RR','Rolls Royce'), ('RV','Rover'),
  ('LC','Lynk & Co'), ('TT','Tata'), ('SU','Subaru'), ('SZ','Suzuki'), ('TY','Toyota'), ('VG','Volkswagen'), ('VL','Volvo');

do $do$
declare
  v_auto uuid; v_moto uuid; v_changes jsonb; v_result jsonb; v_cat record; v_into uuid; v_n integer;
begin
  if (select string_agg(profile, ',') from public.crm_install) is distinct from 'keyforcars' then
    raise exception 'Dit is niet de KeyForCars-database (crm_install). Gestopt, niets gewijzigd.';
  end if;

  v_auto := public.kfc_category_resolve('Automerken', true);
  v_moto := public.kfc_category_resolve('Motormerken', true);          -- vindt ook de bestaande "motormerken"
  update public.kfc_categories set name = 'Motormerken' where id = v_moto and name <> 'Motormerken';

  -- 1. Merkcategorieën op het hoogste niveau onder hun groep (bestaat de naam daar al: samenvoegen).
  for v_cat in
    select c.id, c.name, b.brand, b.moto from public.kfc_categories c
      join (select distinct on (key) key, brand, moto from _brand) b on b.key = lower(btrim(c.name))
     where c.parent_id is null and c.id not in (v_auto, v_moto)
  loop
    v_into := null;
    select id into v_into from public.kfc_categories
     where parent_id = case when v_cat.moto then v_moto else v_auto end and lower(name) = lower(v_cat.brand) and id <> v_cat.id;
    if v_into is not null then
      perform public.kfc_merge_categories(v_cat.id, v_into);
    else
      update public.kfc_categories set parent_id = case when v_cat.moto then v_moto else v_auto end, name = v_cat.brand
       where id = v_cat.id;
    end if;
  end loop;

  -- 2. Artikelen in de verzamelbakken: merk bepalen, doelcategorie kiezen.
  create temp table _target on commit drop as
  with pool as (
    select a.code, a.sku, a.name, a.category_id, lower(coalesce(c.name, '')) as cat, s.brand as spec_brand
      from public.kfc_articles a
      left join public.kfc_categories c on c.id = a.category_id
      left join public.kfc_article_specs s on s.article_code = a.code
     where a.category_id is null or c.id in (v_auto, v_moto) or (c.parent_id is null and lower(c.name) = 'remkeys')
  ), branded as (
    select p.*,
      coalesce(
        (select x.brand from _prefix x where upper(p.sku) ~ '^[A-Z]{4}[0-9]' and x.prefix = upper(left(p.sku, 2))),
        (select b.brand from _brand b where b.key = lower(btrim(split_part(coalesce(p.spec_brand, ''), ',', 1)))),
        (select b.brand from _brand b
          where b.in_name and lower(p.name) ~ ('(^|[^a-z0-9à-ÿ])' || regexp_replace(b.key, '([.^$*+?()\[\]{}|\\/-])', '\\\1', 'g') || '([^a-z0-9à-ÿ]|$)')
          order by strpos(lower(p.name), b.key), length(b.key) desc limit 1)
      ) as brand
      from pool p
  )
  select code, category_id as before_id, brand,
         case
           when brand is not null then (select bool_or(moto) from _brand where _brand.brand = branded.brand)
         end as moto,
         case when brand is null then
           case
             when name ~* '(batter|\mcr ?[12][0-9]{3}|\mcr2\M|\m9v\M|\mlr[0-9]{2})' then 'Batterijen'
             when upper(sku) ~ '^TP' or name ~* '^(transponderchip|nxp pcf|pcf7[0-9]|4d ?[0-9]|id ?[0-9]{2}\M|4c\M|cn[0-9])'
                  or name ~* '(\m4d6[0-9]|\mid4[0-9]|megamos|\mpcf79[0-9]{2}\M.*\mnxp|\mt[0-9]+ *$)' and name !~* '(knop|btn|button|remote|sleutel|key)'
               then 'Transponders'
             when name ~* '(logo|badge|embleem|rfid|sticker|sleutelhanger|keyring|cover|hoes|silicone|\mswitch [0-9]|\mknop [0-9])' then 'Accessoires'
             when name ~* '(software|update|upd[0-9]|manager|menager|programm|emulator|adapter|kabel|cable|tool|kit\M|decoder|diagnos|licen|token|activat|configurat|coder|codering|flash|herkalibrat|airbag|ecu|immo|pakket|abrites|avdi|tmpro|xhorse|keydiy|autel|lonsdor|obdstar|tango|clamp|cutter|lishi|pick|machine|tester|detector|pliers|wrench|screwdriver|solder|magnif|brush|holder|remover|station|set\M|pcb|wafer|pinning|bench|chock|tweezer|\mlead\M|measuring|opening|strap|adhesive|loctite|subscription|generator|cloner|certificate|envelope|lever|wizard|thinner|blower|cleaner|socket|meter|an-san|x-cut|calliper|oplader|charger|service pack|super chip)'
               then 'Gereedschap en software'
             when name ~* '(slot|lock|padlock|cilinder|cylinder|hangslot)' then 'Sloten'
             when name ~* '(universe|universal|face to face|garage|gate|poort)' or upper(sku) ~ '^(KD-|SLRK|ACRP)'
               then 'Universele sleutels en afstandsbedieningen'
           end
         end as fallback
    from branded;

  select coalesce(jsonb_agg(jsonb_build_object(
           'code', t.code,
           'before', jsonb_build_object('category_id', t.before_id),
           'after', jsonb_build_object('category_id', t.new_id))), '[]'::jsonb), count(*)
    into v_changes, v_n
    from (
      select code, before_id,
             case
               when brand is not null then public.kfc_category_resolve(case when moto then 'Motormerken > ' else 'Automerken > ' end || brand, true)
               when fallback is not null then public.kfc_category_resolve(fallback, true)
             end as new_id
        from _target
    ) t
   where t.new_id is not null and t.new_id is distinct from t.before_id;

  if v_n > 5000 then raise exception 'Te veel wijzigingen in één keer (%).', v_n; end if;
  v_result := public.kfc_bulk_update_articles(v_changes, null);
  raise notice 'Bijgewerkt: % (wijzigingen: %)', v_result, v_n;

  -- "Remkeys" was alleen een tijdelijke bak: weg als hij leeg is.
  delete from public.kfc_categories c
   where c.parent_id is null and lower(c.name) = 'remkeys'
     and not exists (select 1 from public.kfc_articles a where a.category_id = c.id)
     and not exists (select 1 from public.kfc_categories k where k.parent_id = c.id);
end
$do$;

commit;

-- Controle: de boom met het aantal artikelen per categorie.
select coalesce(p.name || ' ▸ ', '') || c.name as categorie, count(a.code) as artikelen
  from public.kfc_categories c
  left join public.kfc_categories p on p.id = c.parent_id
  left join public.kfc_articles a on a.category_id = c.id
 group by 1
 order by 1;
