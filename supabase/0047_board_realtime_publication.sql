-- De app luistert via realtime naar wijzigingen op board_items en
-- board_groups, maar die tabellen stonden niet in de publicatie. Supabase
-- stuurde dus niets uit: een collega zag een wijziging pas na een eigen
-- save, een tabwissel of het vangnet van vijf minuten.
--
-- Idempotent: opnieuw draaien doet niets.
do $$
declare t text;
begin
  foreach t in array array['board_items', 'board_groups'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
