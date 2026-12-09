-- ============================================================================
-- 0153: give an article its drawer address ("Adressen toewijzen").
--
-- KeyForCars keeps its parts in drawer cabinets and addresses a drawer as
-- A-07-3: cabinet A, row 7 from the top, column 3 from the left. No new table:
-- the cabinet letter is kfc_locations.shelf, the rest ("07-3") is
-- kfc_locations.box, and the address people read is shelf || '-' || box.
--
--   kfc_assign_bin(article, shelf, box, key, created_by) -> integer
--
-- One article, one target drawer, one transaction:
--   * the target location (warehouse 'main', kind 'shelf') is found or created;
--     a quarantine location or a van is refused (KFC_QUARANTINE_TARGET);
--   * the article's levels on the OTHER main-warehouse shelves decide the rest:
--       more than one with quantity <> 0, -> KFC_SEVERAL_LOCATIONS: the article
--       or one while the target itself       lies in two places on purpose (a
--       already holds stock                  drawer and a spare box, say) and a
--                                            person decides with a transfer,
--                                            not this function;
--       exactly one, target at 0          -> its whole quantity moves to the
--                                            target as two 'transfer' moves,
--                                            key || ':out' and key || ':in',
--                                            like kfc_transfer;
--       none                              -> nothing moves;
--   * the other shelf levels that are at 0 afterwards are removed, so the
--     article shows one address; their minimum (the greatest) and count date go
--     to the target level when it has none of its own;
--   * an article that was never counted still gets its home: a level with
--     quantity 0 and no count date, and no ledger row for it.
-- Quarantine and van levels are never read, moved or removed.
--
-- Returns the quantity moved (0 when nothing moved; negative when a drawer that
-- stood below zero was moved). Calling it again with the same target changes
-- nothing; the same key again returns what the first call moved.
--
-- Why not kfc_book_move: it refuses a transfer that leaves a level below zero
-- (KFC_INSUFFICIENT), and a drawer a web sale took to -2 has to move as -2.
-- The two levels are written first and the two moves after them (the rule of
-- 0092), so the allocator the move trigger runs sees the final quantities and
-- level = sum(ledger) holds per (article, location) on both sides.
--
-- Run after 0151. Idempotent.
-- ============================================================================

create or replace function public.kfc_assign_bin(
  p_article text, p_shelf text, p_box text, p_key text, p_created_by uuid default null
) returns integer language plpgsql set search_path = '' as $$
declare
  v_target uuid; v_kind text; v_van uuid;
  v_done public.kfc_stock_moves;
  v_others integer; v_minimum integer; v_counted timestamptz;
  v_source uuid; v_qty integer := 0; v_after integer; v_here integer;
  v_note text;
begin
  if not exists (select 1 from public.kfc_articles where code = p_article) then raise exception 'KFC_UNKNOWN_ARTICLE'; end if;
  if p_shelf is null or p_box is null or p_shelf !~ '^[A-Z0-9-]{1,24}$' or p_box !~ '^[A-Z0-9-]{1,24}$' then
    raise exception 'KFC_BAD_ADDRESS';
  end if;

  insert into public.kfc_locations (warehouse, shelf, box, kind) values ('main', p_shelf, p_box, 'shelf')
  on conflict (warehouse, shelf, box) do nothing;
  select id, kind, technician_id into v_target, v_kind, v_van
    from public.kfc_locations where warehouse = 'main' and shelf = p_shelf and box = p_box;
  if v_kind <> 'shelf' or v_van is not null then raise exception 'KFC_QUARANTINE_TARGET'; end if;

  -- The same key again: the stock moved the first time.
  select * into v_done from public.kfc_stock_moves where idempotency_key = p_key || ':in';
  if found then
    if v_done.article_code <> p_article or v_done.location_id <> v_target then raise exception 'KFC_BAD_TRANSFER'; end if;
    return v_done.delta;
  end if;

  -- The target level (0 when new) and every other shelf level of the article, locked in one fixed order.
  insert into public.kfc_stock_levels (article_code, location_id) values (p_article, v_target) on conflict do nothing;
  perform 1
     from public.kfc_stock_levels l join public.kfc_locations loc on loc.id = l.location_id
    where l.article_code = p_article and loc.warehouse = 'main' and loc.kind = 'shelf' and loc.technician_id is null
    order by l.location_id
      for update of l;

  select count(*) filter (where l.quantity <> 0), max(l.minimum), max(l.last_counted_at)
    into v_others, v_minimum, v_counted
    from public.kfc_stock_levels l join public.kfc_locations loc on loc.id = l.location_id
   where l.article_code = p_article and l.location_id <> v_target
     and loc.warehouse = 'main' and loc.kind = 'shelf' and loc.technician_id is null;
  select quantity into v_here from public.kfc_stock_levels where article_code = p_article and location_id = v_target;
  -- Stock in the target and in another drawer is two places too: re-running a cabinet list must not empty a spare box.
  if v_others > 1 or (v_others = 1 and v_here <> 0) then raise exception 'KFC_SEVERAL_LOCATIONS'; end if;

  if v_others = 1 then
    select l.location_id, l.quantity into v_source, v_qty
      from public.kfc_stock_levels l join public.kfc_locations loc on loc.id = l.location_id
     where l.article_code = p_article and l.location_id <> v_target and l.quantity <> 0
       and loc.warehouse = 'main' and loc.kind = 'shelf' and loc.technician_id is null;
    v_note := 'Adres toegewezen: ' || p_shelf || '-' || p_box;
    update public.kfc_stock_levels set quantity = 0, updated_at = now()
     where article_code = p_article and location_id = v_source;
    update public.kfc_stock_levels set quantity = quantity + v_qty, updated_at = now()
     where article_code = p_article and location_id = v_target
    returning quantity into v_after;
    insert into public.kfc_stock_moves (article_code, location_id, delta, quantity_after, reason, note, created_by, idempotency_key)
    values (p_article, v_source, -v_qty, 0, 'transfer', v_note, p_created_by, p_key || ':out');
    insert into public.kfc_stock_moves (article_code, location_id, delta, quantity_after, reason, note, created_by, idempotency_key)
    values (p_article, v_target, v_qty, v_after, 'transfer', v_note, p_created_by, p_key || ':in');
  end if;

  -- What the old drawers knew goes with the article; then the empty ones go.
  update public.kfc_stock_levels
     set minimum = greatest(minimum, coalesce(v_minimum, 0)), last_counted_at = coalesce(last_counted_at, v_counted)
   where article_code = p_article and location_id = v_target
     and (minimum < coalesce(v_minimum, 0) or (last_counted_at is null and v_counted is not null));
  delete from public.kfc_stock_levels l using public.kfc_locations loc
   where loc.id = l.location_id and l.article_code = p_article and l.location_id <> v_target and l.quantity = 0
     and loc.warehouse = 'main' and loc.kind = 'shelf' and loc.technician_id is null;

  return v_qty;
end $$;

-- Server only, like every kfc_* function (0135 revoked anon EXECUTE everywhere).
revoke all on function public.kfc_assign_bin(text, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.kfc_assign_bin(text, text, text, text, uuid) to service_role;
