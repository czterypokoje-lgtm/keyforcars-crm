-- ============================================================================
-- 0168: Contactslot (ignition lock) as a workshop service.
--
-- Every KeyForCars surface reads its services from kfc_workshop_service
-- (0104): the CRM agenda and its settings, the price list (0148), the
-- ElevenLabs Workshop Service agent (phone/WhatsApp) and the Teamassistent.
-- One row makes it bookable and priceable everywhere. 90 minutes: removal,
-- cylinder swap or repair, coding to the keys.
--
-- Idempotent: an existing row (e.g. made by hand) is switched on and kept.
-- ============================================================================

insert into public.kfc_workshop_service (code, name_nl, name_en, duration_minutes, sort, active)
values ('contactslot', 'Contactslot vervangen/repareren', 'Ignition lock replace/repair', 90, 7, true)
on conflict (code) do update set active = true;
