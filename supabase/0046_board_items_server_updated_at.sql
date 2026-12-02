-- `updated_at` bepaalt wie het laatst schreef wanneer twee mensen hetzelfde
-- veld van een item wijzigen. Tot nu toe stuurde iedere browser z'n eigen
-- kloktijd mee: liep de klok van één computer een paar minuten voor, dan won
-- die collega onterecht elk conflict. Vanaf hier zet de database de tijd.
--
-- Veilig om opnieuw te draaien. De app werkt ook zonder deze migratie, maar
-- vertrouwt dan nog op de klok van elke computer.
create or replace function public.board_items_touch_updated_at()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end
$$;

drop trigger if exists board_items_touch_updated_at on public.board_items;
create trigger board_items_touch_updated_at
  before insert or update on public.board_items
  for each row execute function public.board_items_touch_updated_at();
