-- =============================================================================
-- ADM-06, owner (618) ב and (620) א (2 December 2026): the landing page's industry pages read the published kits
-- =============================================================================
-- A new use of the service-role key under the subprocessors page's pattern (ADM-01): ONE security definer function,
-- public.industry_kits_public(), granted to service_role only, no arguments (nothing from the visitor reaches it). It answers
-- {kits: [...]} for the industry KITS whose newest PUBLISHED version exists and whose key is not hidden (021438), in the
-- business list's order, and only the public fields the pages show: the key, the title, the sales process's name and its
-- stages' names and kinds, lead status and source names, each field's record type, key, label and type, automation names,
-- each product's name and kind and a punch card's entries and validity (never a price), each meeting type's name, length and
-- format, message template names and channels, WhatsApp template names, the form's title and saved view names. Never a
-- draft or a hidden kit, a version number, a note, who saved or published, a message body, a price or anything of a
-- business. At most app.industry_kit_page_reads_per_minute() (60) reads a minute in total
-- (app.industry_kit_page_reads, one row, no IP, no input); above that {refused: 'rate'}, which the server treats as a failed
-- read. The server (src/features/landing/industries-public-server.ts) caches the answer for an hour under the tag
-- 'industry-kits-public', which the platform's publish and hide actions expire; a failed read is not cached, backs off a
-- minute and logs one redacted line, and the pages then show the code's kits.
-- Every statement is safe to run twice. No drop statement, no row removal.

create table if not exists app.industry_kit_page_reads (
  id      integer primary key constraint industry_kit_page_reads_one check (id = 1),
  minute  timestamptz not null,
  reads   integer not null
);
alter table app.industry_kit_page_reads enable row level security;
revoke all on app.industry_kit_page_reads from public, anon, authenticated;

create or replace function app.industry_kit_page_reads_per_minute() returns integer
language sql immutable
set search_path = ''
as $$ select 60 $$;
revoke all on function app.industry_kit_page_reads_per_minute() from public, anon, authenticated;

create or replace function public.industry_kits_public() returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_minute timestamptz := date_trunc('minute', now());
  v_reads integer;
begin
  insert into app.industry_kit_page_reads as r (id, minute, reads)
  values (1, v_minute, 1)
  on conflict (id) do update
     -- a late commit never moves the minute back: it counts toward the newer minute
     set minute = greatest(r.minute, excluded.minute),
         reads = case when r.minute >= excluded.minute then r.reads + 1 else 1 end
  returning r.reads into v_reads;
  if v_reads > app.industry_kit_page_reads_per_minute() then
    return jsonb_build_object('refused', 'rate');
  end if;

  return jsonb_build_object('kits', coalesce((
    select jsonb_agg(jsonb_build_object(
             'key', k.key,
             'title', b.t ->> 'title',
             'pipeline', case when jsonb_typeof(b.t -> 'pipeline') = 'object' then jsonb_build_object(
                           'name', b.t -> 'pipeline' ->> 'name',
                           'stages', coalesce((select jsonb_agg(jsonb_build_object('name', s.value ->> 'name', 'kind', s.value ->> 'kind')
                                                                order by s.n)
                                                 from jsonb_array_elements(b.t -> 'pipeline' -> 'stages') with ordinality s(value, n)), '[]'::jsonb))
                         end,
             'statuses', coalesce(b.t -> 'statuses', '[]'::jsonb),
             'sources', coalesce(b.t -> 'sources', '[]'::jsonb),
             'fields', coalesce((select jsonb_agg(jsonb_build_object('object_type', f.value ->> 'object_type', 'key', f.value ->> 'key',
                                                                     'label', f.value ->> 'label', 'field_type', f.value ->> 'field_type')
                                                  order by f.n)
                                   from jsonb_array_elements(b.t -> 'fields') with ordinality f(value, n)), '[]'::jsonb),
             'automations', coalesce((select jsonb_agg(jsonb_build_object('name', a.value ->> 'name') order by a.n)
                                        from jsonb_array_elements(b.t -> 'automations') with ordinality a(value, n)), '[]'::jsonb),
             'products', coalesce((select jsonb_agg(jsonb_build_object(
                                            'name', p.value ->> 'name', 'kind', p.value ->> 'kind',
                                            'punch', case when jsonb_typeof(p.value -> 'punch') = 'object' then jsonb_build_object(
                                                       'entries', p.value -> 'punch' -> 'entries',
                                                       'validity_count', p.value -> 'punch' -> 'validity_count',
                                                       'validity_unit', p.value -> 'punch' -> 'validity_unit') end)
                                          order by p.n)
                                     from jsonb_array_elements(b.k -> 'products') with ordinality p(value, n)), '[]'::jsonb),
             'meeting_types', coalesce((select jsonb_agg(jsonb_build_object('name', m.value ->> 'name',
                                                                            'duration_minutes', m.value -> 'duration_minutes',
                                                                            'meeting_format', m.value ->> 'meeting_format') order by m.n)
                                          from jsonb_array_elements(b.k -> 'meeting_types') with ordinality m(value, n)), '[]'::jsonb),
             'message_templates', coalesce((select jsonb_agg(jsonb_build_object('name', m.value ->> 'name', 'channel', m.value ->> 'channel')
                                                             order by m.n)
                                              from jsonb_array_elements(b.k -> 'message_templates') with ordinality m(value, n)), '[]'::jsonb),
             'whatsapp_templates', coalesce((select jsonb_agg(jsonb_build_object('name', w.value ->> 'name') order by w.n)
                                               from jsonb_array_elements(b.k -> 'whatsapp_templates') with ordinality w(value, n)), '[]'::jsonb),
             'form', jsonb_build_object('title', b.k -> 'form' ->> 'title'),
             'views', coalesce((select jsonb_agg(jsonb_build_object('name', v.value ->> 'name') order by v.n)
                                  from jsonb_array_elements(b.k -> 'views') with ordinality v(value, n)), '[]'::jsonb))
           order by k.position, k.key)
      from app.industry_template_keys k
      join lateral (select x.body as k, x.body -> 'template' as t from app.industry_template_versions x
                     where x.key = k.key and x.published_at is not null order by x.version desc limit 1) b on true
     where k.kind = 'kit' and k.hidden_at is null), '[]'::jsonb));
end;
$$;
revoke all on function public.industry_kits_public() from public, anon, authenticated;
grant execute on function public.industry_kits_public() to service_role;
