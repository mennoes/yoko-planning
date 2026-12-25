-- Only server-side Google sync needs this projection. Never use as a write baseline.
create view public.meeting_routing_index with (security_invoker = true) as
select b.id, b.name, b.board_id, b.group_id, b.status, b.source,
       case when nullif(b.external_link,'') is not null then 'linked' end as external_link,
       b.deleted_at, b.updated_at,
       (select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'id', s->'id', 'sourceItemId', s->'sourceItemId', 'source', s->'source')))
        from jsonb_array_elements(case when jsonb_typeof(b.subitems) = 'array'
          then b.subitems else '[]'::jsonb end) s) as subitems,
       jsonb_strip_nulls(jsonb_build_object('googleMeetingSeriesIds', b.extra->'googleMeetingSeriesIds')) as extra
from public.board_items b;
revoke all on public.meeting_routing_index from public, anon, authenticated;
grant select on public.meeting_routing_index to service_role;
