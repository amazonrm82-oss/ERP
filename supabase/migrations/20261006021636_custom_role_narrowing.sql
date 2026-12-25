-- =============================================================================
-- PRM-03 / PRM-04 / REC-12: the narrowing follow-ups (backlog item 16)
-- =============================================================================
-- A custom role (and a sales process rule) only NARROWS. 021440-021443 left a list of paths that still judged only the
-- built-in role (CLAUDE.md, "Custom roles, pipeline permissions and record sharing", follow-ups). Here they ask the same
-- limits, through the existing helpers: app.my_record_scope_ok / app.my_record_edit_ok for the caller,
-- app.user_role_scope_covers + app.user_pipeline_hidden for a named person (keep in step with app.role_scope_covers and
-- app.my_pipeline_limits). Owners and admins are never narrowed (every helper answers true for them).
--
-- * app.response_managers (016700's body): a team manager whose custom role does not see the lead is not told that its
--   response target passed (the owners and admins fallback is unchanged).
-- * public.custom_unique_clashes (017500's body): the record judged, and the clashing record named, only within the
--   caller's view scope and the deal's pipeline rule.
-- * public.consent_record_blocks (020970's body): nothing about a record the caller's custom role hides.
-- * app.email_compose_core (021608's body, test 367's pin): a card email with files goes only while its sender's custom
--   role (view) and the deal's pipeline rule still let them see the record (else attachment_changed, as RVW-110).
-- * Contact relations (CON-06): RESTRICTIVE insert and delete policies: the side the caller may edit by role must also be
--   within their edit scope (reading already follows the record tables' restrictive policies).
-- * Consents (CNS-01): a RESTRICTIVE insert policy: the record's edit scope.
-- * Notes and files: when the caller's custom role sets edit "none" on the type of any record the entry or file names,
--   they no longer log a person's entry on it (RESTRICTIVE activities_role_limit_insert, only for the types a person logs:
--   app.contact_types(), share_note, ai_summary; server entries pass) or upload a file to it (files_role_limit_insert,
--   only for a file on a lead, contact, company or deal). Edit "own" or "team" does not stop it: like the base rule
--   (activities_insert asks only that every named record is read), anyone who reads a record may note on it; only "none"
--   does (the role screen's wording). Helper app.my_subjects_edit_none (the role's edit scope by type only; no record
--   read). Editing and deleting one's own earlier notes are unchanged. Consents and contact relations keep the full edit
--   scope (app.my_subjects_edit_ok), as their base rules ask app.can_edit_record.
-- * Mentions and followers (REC-02, REC-03): app.mention_subject (018730's body; app.notify_mentions refuses
--   mention:forbidden and skips the notice through it) and public.mention_candidates (018730's body) leave out a person
--   whose custom role or a pipeline rule hides the record; app.notify_followers_of_change (019900's body) and
--   app.notify_followers_of_entry (021479's body) tell no such follower.
-- * FLD-12 readers: app.stored_record_readable (021410's body, test 424's pin) adds the record's view scope and pipeline
--   rule (= its select policy's restrictive limits); app.stored_rollup_of (021410's body, test 424's pin) and the policy
--   stored_rollup_values_select answer only to a caller whose custom role and pipeline rules hide no record of the holder's
--   type nor of any type its roll-ups count (app.computed_rollups: a lead's count tasks; a contact's deals and tasks; a
--   company's contacts, deals and tasks; a deal's tasks and contacts; app.my_rollup_source_types, keep in step) -
--   app.my_role_reads_rollups. A roll-up is a business-wide total, so a role that hides any counted row must not see it.
-- * REC-12 shares: a merge moves the duplicate's live shares to the kept record (trigger activities_merge_record_shares on
--   the `merged` entry, app.merge_record_shares): only while the business holds record_sharing, for an active member who
--   is not an owner, admin or the kept record's owner, who has no share of the kept record already, whose custom role and
--   the pipeline rule let them see it, under the per-record cap of 50 (an edit share of a member who became a viewer
--   moves as a view share); the rest go with the duplicate's cascade. Quiet (a move, not a new share; the audit has the
--   update). app.sample_untouched (021350's body): a share is real work, so removing sample data keeps a shared record.
-- Every function is redefined from its latest body (named above) with only the lines marked PRM-03 / REC-12 added.
-- Redefined functions keep their grants (create or replace). Every statement is safe to run twice; no statement deletes.

-- ----------------------------------------------------------------------------
-- Helpers
-- ----------------------------------------------------------------------------
-- Every record a person's entry or file is on is within the caller's edit scope (custom role, pipeline rule); true when
-- no record is named
create or replace function app.my_subjects_edit_ok(p_org uuid, p_lead uuid, p_contact uuid, p_company uuid, p_deal uuid)
returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not app.my_edit_limited() then
    return true;
  end if;
  if p_lead is not null and not exists (select 1 from public.leads r where r.organization_id = p_org and r.id = p_lead
                                           and app.my_record_edit_ok(r.organization_id, 'lead', r.owner_id, r.team_id, r.created_by, null)) then
    return false;
  end if;
  if p_contact is not null and not exists (select 1 from public.contacts r where r.organization_id = p_org and r.id = p_contact
                                              and app.my_record_edit_ok(r.organization_id, 'contact', r.owner_id, r.team_id, r.created_by, null)) then
    return false;
  end if;
  if p_company is not null and not exists (select 1 from public.companies r where r.organization_id = p_org and r.id = p_company
                                              and app.my_record_edit_ok(r.organization_id, 'company', r.owner_id, r.team_id, r.created_by, null)) then
    return false;
  end if;
  if p_deal is not null and not exists (select 1 from public.deals r where r.organization_id = p_org and r.id = p_deal
                                           and app.my_record_edit_ok(r.organization_id, 'deal', r.owner_id, r.team_id, r.created_by, r.pipeline_id)) then
    return false;
  end if;
  return true;
end;
$$;
revoke all on function app.my_subjects_edit_ok(uuid, uuid, uuid, uuid, uuid) from public, anon;
grant execute on function app.my_subjects_edit_ok(uuid, uuid, uuid, uuid, uuid) to authenticated;

-- The caller's custom role sets edit "none" on none of the types the entry or file names (notes and files: only "none"
-- stops them; edit "own" or "team" does not, as the base rule lets whoever reads a record note on it). The scope by type
-- only: no record is read.
create or replace function app.my_subjects_edit_none(p_org uuid, p_lead uuid, p_contact uuid, p_company uuid, p_deal uuid)
returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not app.my_role_limited() then
    return false;
  end if;
  return exists (select 1
                   from (values ('lead', p_lead), ('contact', p_contact), ('company', p_company), ('deal', p_deal)) v(obj, id)
                   join lateral app.my_role_scopes(v.obj, 'edit') s on s.organization_id = p_org and s.scope = 'none'
                  where v.id is not null);
end;
$$;
revoke all on function app.my_subjects_edit_none(uuid, uuid, uuid, uuid, uuid) from public, anon;
grant execute on function app.my_subjects_edit_none(uuid, uuid, uuid, uuid, uuid) to authenticated;

-- The types a roll-up of a holder type counts (= app.computed_rollups' sources in app.computed_rollup_values; keep in step)
create or replace function app.my_rollup_source_types(p_type text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_type
    when 'lead' then array['task']
    when 'contact' then array['deal', 'task']
    when 'company' then array['contact', 'deal', 'task']
    when 'deal' then array['task', 'contact']
    else array[]::text[]
  end
$$;
revoke all on function app.my_rollup_source_types(text) from public, anon;
grant execute on function app.my_rollup_source_types(text) to authenticated;

-- The caller's custom role and the pipeline rules hide no record of the type (one type)
create or replace function app.my_role_reads_all(p_org uuid, p_type text) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not app.my_edit_limited() then
    return true;
  end if;
  -- no owner and no team: only an unlimited ('all') scope covers it
  if not app.role_scope_covers(p_org, p_type, 'view', null, null, null) then
    return false;
  end if;
  return p_type <> 'deal'
      or not exists (select 1 from app.my_pipeline_limits() l where l.organization_id = p_org and l.level = 'none');
end;
$$;
revoke all on function app.my_role_reads_all(uuid, text) from public, anon;
grant execute on function app.my_role_reads_all(uuid, text) to authenticated;

-- A roll-up over the whole business is shown only to a caller whose limits hide no record of the holder's type nor of
-- any type its roll-ups count (owner (543) ב: only who sees every counted row)
create or replace function app.my_role_reads_rollups(p_org uuid, p_type text) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_type text;
begin
  if not app.my_edit_limited() then
    return true;
  end if;
  foreach v_type in array array[p_type] || app.my_rollup_source_types(p_type) loop
    if not app.my_role_reads_all(p_org, v_type) then
      return false;
    end if;
  end loop;
  return true;
end;
$$;
revoke all on function app.my_role_reads_rollups(uuid, text) from public, anon;
grant execute on function app.my_role_reads_rollups(uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- Restrictive limits: notes, files, contact relations, consents
-- ----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'activities' and policyname = 'activities_role_limit_insert') then
    create policy activities_role_limit_insert on public.activities as restrictive for insert to authenticated
      with check (not (select app.my_edit_limited())
                  or not (type = any (app.contact_types()) or type in ('share_note', 'ai_summary'))
                  or not app.my_subjects_edit_none(organization_id, lead_id, contact_id, company_id, deal_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'files' and policyname = 'files_role_limit_insert') then
    create policy files_role_limit_insert on public.files as restrictive for insert to authenticated
      with check (not (select app.my_edit_limited())
                  or not app.my_subjects_edit_none(organization_id, lead_id, contact_id, company_id, deal_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'consents' and policyname = 'consents_role_limit_insert') then
    create policy consents_role_limit_insert on public.consents as restrictive for insert to authenticated
      with check (not (select app.my_edit_limited())
                  or app.my_subjects_edit_ok(organization_id, lead_id, contact_id, null, null));
  end if;
  -- the side the caller edits by role must also be within their edit scope
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'contact_relations' and policyname = 'contact_relations_role_limit_insert') then
    create policy contact_relations_role_limit_insert on public.contact_relations as restrictive for insert to authenticated
      with check (not (select app.my_edit_limited())
                  or exists (select 1 from public.contacts c
                              where c.organization_id = contact_relations.organization_id
                                and c.id in (contact_relations.contact_id, contact_relations.related_contact_id)
                                and app.can_edit_record(c.organization_id, c.owner_id, c.team_id)
                                and app.my_record_edit_ok(c.organization_id, 'contact', c.owner_id, c.team_id, c.created_by, null))
                  or exists (select 1 from public.leads l
                              where l.organization_id = contact_relations.organization_id and l.id = contact_relations.lead_id
                                and app.can_edit_record(l.organization_id, l.owner_id, l.team_id)
                                and app.my_record_edit_ok(l.organization_id, 'lead', l.owner_id, l.team_id, l.created_by, null)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'contact_relations' and policyname = 'contact_relations_role_limit_delete') then
    create policy contact_relations_role_limit_delete on public.contact_relations as restrictive for delete to authenticated
      using (not (select app.my_edit_limited())
             or exists (select 1 from public.contacts c
                         where c.organization_id = contact_relations.organization_id
                           and c.id in (contact_relations.contact_id, contact_relations.related_contact_id)
                           and app.can_edit_record(c.organization_id, c.owner_id, c.team_id)
                           and app.my_record_edit_ok(c.organization_id, 'contact', c.owner_id, c.team_id, c.created_by, null))
             or exists (select 1 from public.leads l
                         where l.organization_id = contact_relations.organization_id and l.id = contact_relations.lead_id
                           and app.can_edit_record(l.organization_id, l.owner_id, l.team_id)
                           and app.my_record_edit_ok(l.organization_id, 'lead', l.owner_id, l.team_id, l.created_by, null)));
  end if;
end;
$$;

-- FLD-12 roll-ups (021410's policy plus the custom role's and pipeline rules' limit)
alter policy stored_rollup_values_select on public.stored_rollup_values
  using (organization_id in (select r.organization_id from app.my_record_orgs() r where r.reads_all)
         and (not (select app.my_edit_limited()) or app.my_role_reads_rollups(organization_id, object_type)));

-- ----------------------------------------------------------------------------
-- app.response_managers: 016700's body plus the marked lines
-- ----------------------------------------------------------------------------
create or replace function app.response_managers(p_org uuid, p_team uuid, p_owner uuid)
returns table (user_id uuid)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_team is not null then
    return query
      with recursive chain as (
        select t.id, t.parent_team_id, 1 as depth
          from public.teams t where t.organization_id = p_org and t.id = p_team
        union all
        select t.id, t.parent_team_id, c.depth + 1
          from public.teams t
          join chain c on t.id = c.parent_team_id
         where c.depth < 10
      )
      select distinct tm.user_id
        from chain c
        join public.team_members tm on tm.team_id = c.id and tm.is_manager
        join public.memberships m on m.organization_id = p_org and m.user_id = tm.user_id and m.status = 'active'
       where tm.user_id is distinct from p_owner
         and app.user_can_read_record(p_org, tm.user_id, p_owner, p_team)
         -- PRM-03 (follow-up): a manager whose custom role does not see the lead is not told about it
         and app.user_role_scope_covers(p_org, tm.user_id, 'lead', 'view', p_owner, p_team, null);
    if found then
      return;
    end if;
  end if;
  return query
    select m.user_id from public.memberships m
     where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin')
       and m.user_id is distinct from p_owner;
  if found then
    return;
  end if;
  return query
    select m.user_id from public.memberships m
     where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin')
       and m.user_id = p_owner;
end;
$$;

-- ----------------------------------------------------------------------------
-- public.custom_unique_clashes: 017500's body plus the marked lines
-- ----------------------------------------------------------------------------
create or replace function public.custom_unique_clashes(p_org uuid, p_type text, p_ids uuid[])
returns table (record_id uuid, field_key text, field_label text, other_id uuid)
language plpgsql stable security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_table text := app.custom_unique_table(p_type);
  -- PRM-03 (follow-up): a deal's sales process, for its pipeline rule
  v_pipeline text := case when p_type = 'deal' then 't.pipeline_id' else 'null::uuid' end;
  v_self record;
  v_field record;
  v_norm text;
  v_other uuid;
  v_readable boolean;
begin
  if v_table is null or p_ids is null or cardinality(p_ids) > 200 then
    raise exception 'invalid arguments' using errcode = '22023';
  end if;
  for v_self in execute format(
    'select t.id, t.custom_fields from public.%I t
      where t.organization_id = $1 and t.id = any ($2) and t.deleted_at is null
        and app.can_read_record(t.organization_id, t.owner_id, t.team_id)
        and app.my_record_scope_ok(t.organization_id, $3, ''view'', t.owner_id, t.team_id, null, %s)', v_table, v_pipeline)
    using p_org, p_ids, p_type
  loop
    for v_field in
      select d.id, d.key, d.label, d.field_type from public.field_definitions d
       where d.organization_id = p_org and d.object_type = p_type and d.is_unique and d.is_active
       order by d.position, d.created_at
    loop
      v_norm := app.custom_unique_norm(v_field.field_type, v_self.custom_fields -> v_field.key);
      continue when v_norm is null;
      select v.record_id into v_other from app.custom_unique_values v
       where v.field_id = v_field.id and v.norm_value = v_norm and v.record_id <> v_self.id
       limit 1;
      continue when v_other is null;
      v_readable := false;
      execute format(
        'select app.can_read_record(t.organization_id, t.owner_id, t.team_id)
                and app.my_record_scope_ok(t.organization_id, $3, ''view'', t.owner_id, t.team_id, null, %s) from public.%I t
          where t.organization_id = $1 and t.id = $2 and t.deleted_at is null', v_pipeline, v_table)
        into v_readable using p_org, v_other, p_type;
      record_id := v_self.id;
      field_key := v_field.key;
      field_label := v_field.label;
      other_id := case when coalesce(v_readable, false) then v_other end;
      return next;
    end loop;
  end loop;
end;
$$;

-- ----------------------------------------------------------------------------
-- public.consent_record_blocks: 020970's body plus the marked lines
-- ----------------------------------------------------------------------------
create or replace function public.consent_record_blocks(p_org uuid, p_kind text, p_id uuid)
returns table (channel text, block text)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_email text;
  v_phone text;
  v_admin boolean;
  v_channel text;
  v_value text;
  v_hash text;
  v_state text;
  v_listed boolean;
  v_key boolean;
begin
  if auth.uid() is null or p_org is null or p_id is null or not coalesce(app.is_member(p_org), false) then
    return;
  end if;
  if p_kind = 'lead' then
    select l.owner_id, l.team_id, nullif(lower(btrim(l.email)), ''), l.phone_e164 into v_owner, v_team, v_email, v_phone
      from public.leads l where l.organization_id = p_org and l.id = p_id;
  elsif p_kind = 'contact' then
    select c.owner_id, c.team_id, nullif(lower(btrim(c.email)), ''), c.phone_e164 into v_owner, v_team, v_email, v_phone
      from public.contacts c where c.organization_id = p_org and c.id = p_id;
  else
    return;
  end if;
  if not found or not coalesce(app.can_read_record(p_org, v_owner, v_team), false)
     -- PRM-03 (follow-up): nor for a record the caller's custom role hides
     or not app.my_record_scope_ok(p_org, p_kind, 'view', v_owner, v_team, null, null) then
    return;
  end if;
  v_admin := coalesce(app.is_admin(p_org), false);
  v_key := app.consent_key_present();
  foreach v_channel in array array['email', 'sms', 'whatsapp', 'phone'] loop
    v_value := case when v_channel = 'email' then v_email else v_phone end;
    continue when v_value is null;
    v_hash := case when v_key then app.consent_address_hash(p_org, app.consent_address_kind(v_channel), v_value, 1::smallint) end;
    v_listed := app.consent_listed(p_org, v_channel, v_hash, v_value);
    v_state := case when v_hash is not null then app.consent_state_of(p_org, v_channel, v_hash, null, null) end;
    if v_listed then
      channel := v_channel;
      block := case when v_admin then 'listed' else 'blocked' end;
      return next;
    elsif v_state in ('out', 'blocked') then
      channel := v_channel;
      block := 'blocked';
      return next;
    end if;
  end loop;
end;
$$;

-- ----------------------------------------------------------------------------
-- app.email_compose_core: 021608's body plus the marked lines (test 367's pin)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.email_compose_core(p_job uuid, p_lease uuid, p_site_url text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_job app.jobs;
  v_org public.organizations;
  v_settings public.org_document_settings;
  v_type text;
  v_zone text;
  v_site text;
  v_today date;
  v_lead uuid;
  v_contact uuid;
  v_deal uuid;
  v_email text;
  v_address text;
  v_first text;
  v_full text;
  v_gender text;
  v_owner uuid;
  v_rep uuid;
  v_sender uuid;
  v_sender_admin boolean := false;
  v_reply text;
  v_reply_owner uuid;
  v_template public.message_templates;
  v_problem text;
  v_values jsonb;
  v_subject text;
  v_body text;
  v_subject_out text;
  v_text text;
  v_links jsonb := '{}'::jsonb;
  v_link_token text;
  v_unsubscribe_url text;
  v_link_urls jsonb := '[]'::jsonb;
  v_answer jsonb;
  v_placeholder constant text := repeat('x', 64);
  v_meeting public.meetings;
  v_mrow app.meeting_customer_messages;
  v_doc public.signature_documents;
  v_doc_contact uuid;
  -- SUB-08, owner (789) ב: the provider's stored card page and the failed charge's amount
  v_card_url text;
  v_card_amount bigint;
  v_adoc public.accounting_documents;
  v_offset integer;
  v_card public.punch_cards;
  v_left integer;
  v_submission public.form_submissions;
  v_review app.review_requests;
  v_rsettings public.review_request_settings;
  v_deal_contact uuid;
  v_on boolean;
  v_sender_active boolean := false;
  v_file_owner uuid;
  v_file_team uuid;
  -- PRM-03 (follow-up): the deal's sales process, for its pipeline rule
  v_file_pipeline uuid;
  v_files uuid[] := '{}';
  v_library uuid[] := '{}';
  v_found integer;
  v_bytes bigint := 0;
  v_more bigint := 0;
  v_attachments jsonb := '[]'::jsonb;
  v_quote public.quotes;
  v_quote_system boolean := false;
  v_ldoc public.accounting_documents;
  v_doc_system boolean := false;
  -- EML-06: the sending person's own signature, and the mark that holds its place until the text is filled
  v_signature text;
  v_sig_mark constant text := chr(1) || 'mexuz-signature' || chr(1);
  v_unsigned text;
begin
  -- FOR UPDATE: the composer writes the row (composed_lease, email_counted_on)
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'message.send' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or v_job.locked_until <= now()
     or v_job.send_checked_lease is distinct from p_lease
     -- only a job the send check counted, and once per lease
     or not v_job.usage_counted or v_job.composed_lease is not distinct from p_lease then
    return jsonb_build_object('refused', 'stale');
  end if;
  if (v_job.payload ->> 'channel') is distinct from 'email' then
    update app.jobs j set composed_lease = p_lease where j.id = p_job;
    return jsonb_build_object('refused', 'not_email');
  end if;
  update app.jobs j
     set composed_lease = p_lease,
         email_counted_on = coalesce(j.email_counted_on,
                                     (select (now() at time zone app.intake_zone(o.timezone))::date
                                        from public.organizations o where o.id = j.organization_id))
   where j.id = p_job;
  v_type := coalesce(v_job.payload ->> 'message_type', 'marketing');
  select * into v_org from public.organizations o where o.id = v_job.organization_id and o.deleted_at is null;
  -- RVW-105, owner (399) א: a business in ADM-03's deletion wait is not writable, but its message waits ('paused', which the
  -- worker tries again and which gives the count back), as during HEB-09's pause
  if v_org.id is not null and coalesce(app.org_deletion_waiting(v_org.id), false) then
    return jsonb_build_object('refused', 'paused');
  end if;
  if v_org.id is null or not coalesce(app.org_writable(v_org.id), false) then
    return jsonb_build_object('refused', 'not_writable');
  end if;
  if coalesce(app.customer_sending_paused(v_org.id), true) then
    return jsonb_build_object('refused', 'paused');
  end if;
  v_zone := app.intake_zone(v_org.timezone);
  v_today := (now() at time zone v_zone)::date;
  v_site := case when p_site_url ~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?$'
                   or p_site_url ~ '^http://(localhost|127[.]0[.]0[.]1)(:[0-9]{1,5})?$'
                 then p_site_url end;
  -- a verification code is an SMS of a sender check only (SMS-01b); no email carries one
  if v_type = 'verification_code' or v_job.payload ? 'sender_check_id' then
    return jsonb_build_object('refused', 'unsupported');
  end if;

  -- the record the message is for, live, with its CURRENT email
  v_lead := case when (v_job.payload ->> 'lead_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                 then (v_job.payload ->> 'lead_id')::uuid end;
  v_contact := case when (v_job.payload ->> 'contact_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    then (v_job.payload ->> 'contact_id')::uuid end;
  if num_nonnulls(v_lead, v_contact) <> 1 then
    return jsonb_build_object('refused', 'no_customer');
  end if;
  if v_lead is not null then
    select l.email, split_part(btrim(coalesce(l.full_name, '')), ' ', 1), l.full_name, l.gender, l.owner_id
      into v_email, v_first, v_full, v_gender, v_owner
      from public.leads l where l.organization_id = v_org.id and l.id = v_lead and l.deleted_at is null for key share;
  else
    select c.email, coalesce(nullif(btrim(coalesce(c.first_name, '')), ''), split_part(btrim(coalesce(c.full_name, '')), ' ', 1)),
           c.full_name, c.gender, c.owner_id
      into v_email, v_first, v_full, v_gender, v_owner
      from public.contacts c where c.organization_id = v_org.id and c.id = v_contact and c.deleted_at is null for key share;
  end if;
  if not found then
    return jsonb_build_object('refused', 'record_gone');
  end if;
  -- the address job_message_may_send judged (the same column, trimmed)
  v_address := nullif(btrim(coalesce(v_email, '')), '');
  if v_address is null then
    return jsonb_build_object('refused', 'no_address');
  end if;
  if not app.email_address_ok(v_address) then
    return jsonb_build_object('refused', 'bad_address');
  end if;
  -- the consent rule of the message's type, judged again on the address returned (cannot check = refused)
  if v_type = any (app.service_message_types()) then
    v_on := app.consent_service_blocked(v_org.id, 'email', v_address);
    if v_on is null then
      return jsonb_build_object('refused', 'consent_unknown');
    elsif v_on then
      return jsonb_build_object('refused', 'consent_blocked');
    end if;
  else
    v_on := app.consent_suppressed(v_org.id, 'email', v_address);
    if v_on is null then
      return jsonb_build_object('refused', 'consent_unknown');
    elsif v_on then
      return jsonb_build_object('refused', 'consent_suppressed');
    elsif app.consent_granted(v_org.id, 'email', v_address) is not true then
      return jsonb_build_object('refused', 'consent_missing');
    end if;
  end if;
  -- EML-02: an email sent from a deal goes to the deal's contact: still the deal's contact, the deal still live
  if v_job.payload ? 'deal_id' then
    select dl.id, dl.contact_id into v_deal, v_deal_contact from public.deals dl
     where dl.organization_id = v_org.id and dl.id::text = (v_job.payload ->> 'deal_id') and dl.deleted_at is null;
    if v_deal is null or v_deal_contact is null or v_deal_contact is distinct from v_contact then
      return jsonb_build_object('refused', 'customer_changed');
    end if;
  end if;

  -- the template: still there, an email template of the job's type, sendable now
  select * into v_template from public.message_templates t
   where t.organization_id = v_org.id and t.id::text = (v_job.payload ->> 'template_id');
  if v_template.id is null then
    return jsonb_build_object('refused', 'not_found');
  end if;
  if v_template.channel <> 'email' or v_template.message_type <> v_type then
    return jsonb_build_object('refused', 'template_changed');
  end if;
  v_problem := app.message_template_sendable(v_org.id, v_template.id);
  if v_problem is not null then
    return jsonb_build_object('refused', v_problem);
  end if;
  -- EML-02 / AUT-08: a card's or a rule's email never goes from a template the system sends itself, and collection needs the
  -- plan keys of every collection feature
  -- DOC-15 part 3: a person's document email goes from the system's marked template; app.document_message_refusal judges it
  if v_job.payload ?| array['reply_to_user_id', 'automation_id'] and not (v_job.payload ? 'document_id') then
    if v_template.notice_kind is not null then
      return jsonb_build_object('refused', 'template_changed');
    end if;
    if v_type = 'collection' and not (coalesce(app.org_has_feature(v_org.id, 'collection'), false)
                                      and coalesce(app.org_has_feature(v_org.id, 'documents'), false)
                                      and coalesce(app.org_has_feature(v_org.id, 'payments'), false)) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
  end if;

  -- the person who sent it from the card: the reply-to address while an active member, and the rep's name
  v_sender := case when (v_job.payload ->> 'reply_to_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   then (v_job.payload ->> 'reply_to_user_id')::uuid end;
  if v_sender is not null then
    select true, ms.role in ('owner', 'admin') into v_on, v_sender_admin
      from public.memberships ms
     where ms.organization_id = v_org.id and ms.user_id = v_sender and ms.status = 'active';
    if coalesce(v_on, false) then
      select nullif(btrim(coalesce(u.email, '')), '') into v_reply from auth.users u where u.id = v_sender;
      if not coalesce(app.email_address_ok(v_reply), false) then
        v_reply := null;
      end if;
    end if;
    v_sender_admin := coalesce(v_sender_admin, false);
    v_sender_active := coalesce(v_on, false);
    -- EML-06: a person's send (a card's, or a quote's or document's that names the person) carries that person's own
    -- signature (profiles.signature), cleaned to plain text, only while they are an active member; never an automation's.
    -- A service message never carries an outside link (MSG-02): a signature holding one is left out of it (a marketing
    -- message keeps it)
    if v_sender_active then
      select app.email_signature_text(p.signature) into v_signature from public.profiles p where p.id = v_sender;
      if v_signature is not null and v_type = any (app.service_message_types())
         and coalesce(app.message_external_link(v_signature,
                                                (select app.website_domain(o.website) from public.organizations o where o.id = v_org.id),
                                                (select s.email from public.org_document_settings s where s.organization_id = v_org.id)),
                      true) then
        v_signature := null;
      end if;
    end if;
  end if;
  -- EML-06: a scheduled card email goes only while the person who scheduled it is still an active member who is not a
  -- viewer; else it is refused, final (as WhatsApp's whatsapp_sender_gone). An email sent at once keeps 021531's rule.
  if v_job.scheduled_at is not null
     and (v_sender is null
          or not exists (select 1 from public.memberships ms
                          where ms.organization_id = v_org.id and ms.user_id = v_sender
                            and ms.status = 'active' and ms.role <> 'viewer')) then
    return jsonb_build_object('refused', 'sender_gone');
  end if;
  -- owner (8) ב (13 November 2026): an automation's email answers to the record's owner (a deal's email: the deal's owner)
  -- while that person is an active member who is not a viewer, with a plain address, else no reply-to; a card send keeps
  -- the sender's address
  if v_sender is null and v_job.payload ? 'automation_id' then
    if v_deal is not null then
      select dl.owner_id into v_reply_owner from public.deals dl where dl.organization_id = v_org.id and dl.id = v_deal;
    else
      v_reply_owner := v_owner;
    end if;
    if v_reply_owner is not null and exists (select 1 from public.memberships ms
                                              where ms.organization_id = v_org.id and ms.user_id = v_reply_owner
                                                and ms.status = 'active' and ms.role <> 'viewer') then
      select nullif(btrim(coalesce(u.email, '')), '') into v_reply from auth.users u where u.id = v_reply_owner;
      if not coalesce(app.email_address_ok(v_reply), false) then
        v_reply := null;
      end if;
    end if;
  end if;
  -- EML-02 (15 November 2026): {שם הנציג} is the person who sent it from the card; for an automation's email (button runs
  -- too) the reply-to's person of (8) ב, the record's owner (a deal's email: the deal's owner), not a viewer (below)
  v_rep := case when v_sender is not null then v_sender
                when v_job.payload ? 'automation_id' then v_reply_owner
                else v_owner end;

  -- owner (195) א: the files, judged again on the send day
  select coalesce(array_agg(distinct (f #>> '{}')::uuid), '{}') into v_files
    from jsonb_array_elements(case when jsonb_typeof(v_job.payload -> 'file_ids') = 'array' then v_job.payload -> 'file_ids'
                                   else '[]'::jsonb end) f;
  select coalesce(array_agg(distinct (f #>> '{}')::uuid), '{}') into v_library
    from jsonb_array_elements(case when jsonb_typeof(v_job.payload -> 'library_file_ids') = 'array'
                                   then v_job.payload -> 'library_file_ids' else '[]'::jsonb end) f;
  if cardinality(v_files) + cardinality(v_library) > 0 and v_sender is null then
    -- files go only with a person's card send (an automation's email carries none, owner (198) ב)
    return jsonb_build_object('refused', 'attachment_changed');
  end if;
  if cardinality(v_files) + cardinality(v_library) > app.record_email_max_files() then
    return jsonb_build_object('refused', 'attachment_changed');
  end if;
  -- RVW-110: the files of a card send go only while the person who sent it is still an active member of the business; a
  -- person suspended or removed since never sends a file (a private note's file of theirs included)
  if cardinality(v_files) + cardinality(v_library) > 0 and not v_sender_active then
    return jsonb_build_object('refused', 'attachment_changed');
  end if;
  -- and only while that person still reads the record the files are on (the record's select rule for that person:
  -- app.user_can_read_record, or an HEB-08 deputy's reading), e.g. not after a team change took it out of their sight
  if cardinality(v_files) + cardinality(v_library) > 0 then
    if v_deal is not null then
      select dl.owner_id, dl.team_id, dl.pipeline_id into v_file_owner, v_file_team, v_file_pipeline from public.deals dl
       where dl.organization_id = v_org.id and dl.id = v_deal;
    elsif v_lead is not null then
      select l.owner_id, l.team_id into v_file_owner, v_file_team from public.leads l
       where l.organization_id = v_org.id and l.id = v_lead;
    else
      select c.owner_id, c.team_id into v_file_owner, v_file_team from public.contacts c
       where c.organization_id = v_org.id and c.id = v_contact;
    end if;
    if not (coalesce(app.user_can_read_record(v_org.id, v_sender, v_file_owner, v_file_team), false)
            or coalesce(app.user_deputy_reads(v_org.id, v_sender,
                                              case when v_deal is not null then 'deal' when v_lead is not null then 'lead' else 'contact' end,
                                              coalesce(v_deal, v_lead, v_contact)), false)) then
      return jsonb_build_object('refused', 'attachment_changed');
    end if;
    -- PRM-03 (follow-up): nor past the person's custom role (view) or a sales process rule that hides the deal
    if not app.user_role_scope_covers(v_org.id, v_sender,
                                      case when v_deal is not null then 'deal' when v_lead is not null then 'lead' else 'contact' end,
                                      'view', v_file_owner, v_file_team, null)
       or (v_deal is not null and app.user_pipeline_hidden(v_org.id, v_sender, v_file_pipeline)) then
      return jsonb_build_object('refused', 'attachment_changed');
    end if;
  end if;
  if cardinality(v_files) > 0 then
    select count(*), coalesce(sum(f.size_bytes), 0),
           coalesce(jsonb_agg(jsonb_build_object('bucket', 'record-files', 'path', f.storage_path, 'name', f.name,
                                                 'type', f.mime_type) order by f.created_at, f.id), '[]'::jsonb)
      into v_found, v_bytes, v_attachments
      from public.files f
     where f.organization_id = v_org.id and f.id = any (v_files)
       and f.unconfirmed_since is null
       and case when v_deal is not null then f.deal_id = v_deal
                when v_lead is not null then f.lead_id = v_lead
                else f.contact_id = v_contact end
       -- a file on a private note is its author's and the admins' (REC-07), judged for the person who sent it
       and (f.activity_id is null or exists (
             select 1 from public.activities a
              where a.organization_id = f.organization_id and a.id = f.activity_id
                and (not a.is_private or a.created_by = v_sender or v_sender_admin)));
    if v_found <> cardinality(v_files) then
      return jsonb_build_object('refused', 'attachment_changed');
    end if;
  end if;
  if cardinality(v_library) > 0 then
    -- (197) ב: the current file (newest confirmed) of an active file item valid today in the business's zone
    select count(*), coalesce(sum(f.size_bytes), 0),
           v_attachments || coalesce(jsonb_agg(jsonb_build_object('bucket', 'record-files', 'path', f.storage_path,
                                                                  'name', f.name, 'type', f.mime_type)
                                               order by f.created_at, f.id), '[]'::jsonb)
      into v_found, v_more, v_attachments
      from public.files f
      join public.library_items i on i.organization_id = f.organization_id and i.id = f.library_item_id
     where f.organization_id = v_org.id and f.id = any (v_library)
       and f.unconfirmed_since is null
       and i.kind = 'file' and i.is_active
       and (i.valid_from is null or i.valid_from <= v_today)
       and (i.valid_until is null or i.valid_until >= v_today)
       and not exists (
             select 1 from public.files n
              where n.organization_id = f.organization_id and n.library_item_id = f.library_item_id
                and n.unconfirmed_since is null and (n.created_at, n.id) > (f.created_at, f.id));
    if v_found <> cardinality(v_library) then
      return jsonb_build_object('refused', 'attachment_changed');
    end if;
    v_bytes := v_bytes + v_more;
  end if;
  if v_bytes > app.record_email_max_bytes() then
    return jsonb_build_object('refused', 'attachments_too_large');
  end if;

  select * into v_settings from public.org_document_settings s where s.organization_id = v_org.id;
  -- every field is "given": a field without a value refuses below, an optional part without one disappears
  select jsonb_object_agg(f, null) into v_values from unnest(app.message_merge_fields()) f;
  v_values := v_values || jsonb_build_object(
    'שם פרטי', nullif(v_first, ''),
    'שם מלא', nullif(btrim(coalesce(v_full, '')), ''),
    'שם העסק', v_org.name,
    'טלפון העסק', coalesce(nullif(btrim(coalesce(v_settings.phone, '')), ''), nullif(btrim(coalesce(v_org.phone, '')), '')),
    'כתובת העסק', nullif(concat_ws(', ', nullif(btrim(coalesce(v_settings.address_line, '')), ''),
                                        nullif(btrim(coalesce(v_settings.city, '')), '')), ''));

  -- ---- each type's own conditions (app.sms_compose_core's, on the email address) ----
  if v_type = 'meeting_reminder' then
    -- CAL-12
    select * into v_mrow from app.meeting_customer_messages r
     where r.job_id = v_job.id and r.organization_id = v_org.id;
    if v_mrow.meeting_id is null or (v_job.payload ->> 'meeting_id') is distinct from v_mrow.meeting_id::text then
      return jsonb_build_object('refused', 'unsupported');
    end if;
    select * into v_meeting from public.meetings m
     where m.organization_id = v_org.id and m.id = v_mrow.meeting_id for key share;
    -- the meeting's customer as CAL-12 picks it: its live contact, else its live lead
    select mt.contact_id, mt.lead_id into v_doc_contact, v_deal_contact
      from (select c.id as contact_id, null::uuid as lead_id from public.contacts c
             where c.organization_id = v_org.id and c.id = v_meeting.contact_id and c.deleted_at is null
            union all
            select null, l.id from public.leads l
             where l.organization_id = v_org.id and l.id = v_meeting.lead_id and l.deleted_at is null
               and not exists (select 1 from public.contacts c where c.organization_id = v_org.id
                                  and c.id = v_meeting.contact_id and c.deleted_at is null)) mt;
    if v_mrow.outcome <> 'queued' or v_meeting.id is null or v_meeting.status <> 'planned' or v_meeting.is_block
       or v_meeting.starts_at <> v_mrow.starts_at or v_meeting.starts_at <= now()
       or v_doc_contact is distinct from v_contact or v_deal_contact is distinct from v_lead then
      return jsonb_build_object('refused', 'meeting_changed');
    end if;
    select case v_mrow.kind when 'day' then s.meeting_remind_day when 'hour' then s.meeting_remind_hour else s.meeting_confirm end
      into v_on from public.org_message_settings s where s.organization_id = v_org.id;
    if not coalesce(app.org_has_feature(v_org.id, 'meeting_reminders'), false) or not coalesce(v_on, false) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
    v_rep := coalesce(v_meeting.owner_id, v_rep);
    v_values := v_values || jsonb_build_object(
      'תאריך', app.sms_hebrew_date((v_meeting.starts_at at time zone v_zone)::date, true),
      'שעה', to_char(v_meeting.starts_at at time zone v_zone, 'HH24:MI'),
      'מיקום', nullif(btrim(coalesce(v_meeting.location, '')), ''));
    v_links := jsonb_build_object('קישור', '/f/book/manage/');
  elsif v_type = 'requested_document' and v_job.payload ? 'quote_id' then
    -- QUO-18: the quote, re-read in the job's business; the one rule decides (app.quote_message_refusal)
    select * into v_quote from public.quotes q
     where q.organization_id = v_org.id and q.id::text = (v_job.payload ->> 'quote_id') for key share;
    v_problem := app.quote_message_refusal(v_job, v_quote, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    -- a message no person sent answers to the quote's owner while an active member who is not a viewer
    if v_sender is null then
      v_quote_system := true;
      v_rep := v_quote.owner_id;
      if v_quote.owner_id is not null and exists (select 1 from public.memberships ms
                                                   where ms.organization_id = v_org.id and ms.user_id = v_quote.owner_id
                                                     and ms.status = 'active' and ms.role <> 'viewer') then
        select nullif(btrim(coalesce(u.email, '')), '') into v_reply from auth.users u where u.id = v_quote.owner_id;
        if not coalesce(app.email_address_ok(v_reply), false) then
          v_reply := null;
        end if;
      end if;
    end if;
    v_values := v_values || jsonb_build_object(
      'מסמך', btrim('הצעת מחיר ' || coalesce(v_quote.number_display, '')),
      'תוקף', app.sms_hebrew_date(v_quote.valid_until, false));
    v_links := jsonb_build_object('קישור להצעה', '/f/quote/');
  elsif v_type = 'requested_document' and v_job.payload ? 'document_id' then
    -- DOC-15 part 3: the accounting document, re-read in the job's business; the one rule decides (app.document_message_refusal)
    select * into v_ldoc from public.accounting_documents d
     where d.organization_id = v_org.id and d.id::text = (v_job.payload ->> 'document_id') for key share;
    v_problem := app.document_message_refusal(v_job, v_ldoc, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    -- an automatic email (no person): {שם הנציג} is the contact's owner while an active member who is not a viewer, else the
    -- business's name; no reply-to
    if v_sender is null then
      v_doc_system := true;
      v_rep := v_owner;
    end if;
    v_values := v_values || jsonb_build_object(
      'מסמך', btrim(app.document_type_label(v_ldoc.doc_type) || coalesce(' ' || v_ldoc.number, '')));
    v_links := jsonb_build_object('קישור למסמך', '/f/doc/');
  elsif v_type = 'requested_document' and v_job.payload ? 'signature_document_id' then
    -- SGN-03
    select * into v_doc from public.signature_documents d
     where d.organization_id = v_org.id and d.id::text = (v_job.payload ->> 'signature_document_id') for key share;
    if v_doc.id is not null and v_doc.deal_id is not null and v_doc.lead_id is null and v_doc.contact_id is null then
      select dl.contact_id into v_doc_contact from public.deals dl
       where dl.organization_id = v_org.id and dl.id = v_doc.deal_id and dl.deleted_at is null;
    else
      v_doc_contact := v_doc.contact_id;
    end if;
    if v_doc.id is null or v_doc.status not in ('sent', 'viewed') or v_doc.expired_at is not null or v_doc.erased_at is not null
       or v_doc.text_erased_at is not null or v_doc.expires_at is null or v_doc.expires_at <= now()
       or (v_lead is not null and v_doc.lead_id is distinct from v_lead)
       or (v_contact is not null and v_doc_contact is distinct from v_contact)
       or not exists (select 1 from app.signature_customer_reminders r
                       where r.organization_id = v_org.id and r.document_id = v_doc.id and r.job_id = v_job.id) then
      return jsonb_build_object('refused', 'document_changed');
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'signatures'), false)
       or not coalesce(v_settings.signature_customer_reminder, true) then
      return jsonb_build_object('refused', 'reminder_off');
    end if;
    v_values := v_values || jsonb_build_object(
      'שם המסמך', nullif(btrim(coalesce(v_doc.title, '')), ''),
      'תאריך', app.sms_hebrew_date((v_doc.expires_at at time zone v_zone)::date, false));
    v_links := jsonb_build_object('קישור', '/f/sign/');
  elsif v_type = 'collection' and v_job.payload ? 'recurring_charge_id' then
    -- SUB-08, owner (789) ב: the card-update notice after a failed automatic charge; the one rule decides
    -- (app.recurring_card_update_refusal), and the link is only the provider's stored page (app.recurring_card_update_url)
    v_problem := app.recurring_card_update_refusal(v_org.id, v_job, v_contact);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    if v_template.notice_kind is distinct from 'recurring_card_update' then
      return jsonb_build_object('refused', 'template_changed');
    end if;
    v_card_url := app.recurring_card_update_url(v_org.id, (v_job.payload ->> 'recurring_charge_id')::uuid);
    if v_card_url is null then
      return jsonb_build_object('refused', 'page_gone');
    end if;
    select r.amount_agorot into v_card_amount from public.recurring_charges r
     where r.organization_id = v_org.id and r.id = (v_job.payload ->> 'recurring_charge_id')::uuid;
    v_values := v_values || jsonb_build_object(
      'סכום', app.sms_amount_text(v_card_amount),
      'קישור לעדכון כרטיס', v_card_url);
  elsif v_type = 'collection' and v_job.payload ? 'collection_document_id' then
    -- COL-07
    select r.offset_days into v_offset from app.collection_reminders_sent r
     where r.organization_id = v_org.id and r.customer_job_id = v_job.id
       and r.document_id::text = (v_job.payload ->> 'collection_document_id');
    if not found then
      return jsonb_build_object('refused', 'document_changed');
    end if;
    v_problem := app.collection_customer_refusal(v_org.id, (v_job.payload ->> 'collection_document_id')::uuid, v_contact, v_offset);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    select * into v_adoc from public.accounting_documents d
     where d.organization_id = v_org.id and d.id = (v_job.payload ->> 'collection_document_id')::uuid;
    v_values := v_values || jsonb_build_object(
      'מסמך', btrim(app.document_type_label(v_adoc.doc_type) || coalesce(' ' || v_adoc.number, '')),
      'סכום', app.sms_amount_text(app.document_balance(v_org.id, v_adoc.id)),
      'מועד תשלום', app.sms_hebrew_date(v_adoc.due_date, false));
  elsif v_type = 'punch_card_notice' then
    -- PKG-03 / PKG-06
    select * into v_card from public.punch_cards c
     where c.organization_id = v_org.id and c.id::text = (v_job.payload ->> 'punch_card_id');
    if v_card.id is null or v_card.status <> 'active' or v_contact is null
       or (v_card.contact_id is distinct from v_contact and v_card.payer_contact_id is distinct from v_contact) then
      return jsonb_build_object('refused', 'card_changed');
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'punch_cards'), false) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
    if not coalesce((select s.customer_messages from public.punch_card_alert_settings s where s.organization_id = v_org.id), false) then
      return jsonb_build_object('refused', 'messages_off');
    end if;
    select v_card.entries_total - count(*)::integer into v_left from public.punch_card_uses u
     where u.organization_id = v_org.id and u.card_id = v_card.id and u.returned_at is null;
    v_values := v_values || jsonb_build_object(
      'שם הכרטיסייה', v_card.name,
      'כניסות', app.punch_card_entries_text(v_left),
      'תאריך', app.sms_hebrew_date(v_card.expires_on, false));
  elsif v_type = 'instant_reply' then
    -- SPD-04: the record's email still the one typed in the submission
    select * into v_submission from public.form_submissions s
     where s.organization_id = v_org.id and s.id::text = (v_job.payload ->> 'form_submission_id') and s.status <> 'spam';
    if v_submission.id is null
       or not exists (select 1 from app.instant_replies r
                       where r.organization_id = v_org.id and r.submission_id = v_submission.id and r.job_id = v_job.id) then
      return jsonb_build_object('refused', 'unsupported');
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'instant_reply'), false)
       or not exists (select 1 from public.forms f
                       where f.organization_id = v_org.id and f.id = v_submission.form_id and f.kind = 'form' and f.instant_reply) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
    if nullif(lower(btrim(coalesce(v_submission.payload ->> 'email', ''))), '') is distinct from lower(v_address) then
      return jsonb_build_object('refused', 'address_changed');
    end if;
    if not (v_job.payload ? 'event_at') then
      return jsonb_build_object('refused', 'unsupported');
    end if;
    v_values := v_values || jsonb_build_object('שעה', to_char((v_job.payload ->> 'event_at')::timestamptz at time zone v_zone, 'HH24:MI'));
  elsif v_type = 'review_request' then
    -- RET-02: the person and the request from the request's own row
    select * into v_review from app.review_requests r
     where r.organization_id = v_org.id and r.id::text = (v_job.payload ->> 'review_request_id');
    if v_review.id is null or v_review.job_id is distinct from v_job.id
       or v_review.lead_id is distinct from v_lead or v_review.contact_id is distinct from v_contact then
      return jsonb_build_object('refused', 'request_changed');
    end if;
    select * into v_rsettings from public.review_request_settings s where s.organization_id = v_org.id;
    if not coalesce(app.org_has_feature(v_org.id, 'review_requests'), false) or not coalesce(v_rsettings.enabled, false) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
    if coalesce(app.qr_external_off(v_org.id), true) then
      return jsonb_build_object('refused', 'link_blocked');
    end if;
    if not coalesce(app.review_url_ok(v_rsettings.review_url), false) then
      return jsonb_build_object('refused', 'link_invalid');
    end if;
    v_values := v_values || jsonb_build_object('קישור לביקורת', v_rsettings.review_url);
  elsif v_type not in ('marketing', 'requested_document', 'collection') then
    return jsonb_build_object('refused', 'unsupported');
  end if;

  v_values := v_values || jsonb_build_object('שם הנציג',
    coalesce((select nullif(btrim(coalesce(p.full_name, '')), '') from public.profiles p
                join public.memberships ms on ms.user_id = p.id and ms.organization_id = v_org.id and ms.status = 'active'
               -- EML-02 (15 November 2026): an automation's rep is an active member who is not a viewer; QUO-18: so is the
               -- quote's owner on a message no person sent
               where p.id = v_rep and (not (v_job.payload ? 'automation_id' or v_quote_system or v_doc_system) or ms.role <> 'viewer')),
             -- QUO-18: a message no person sent, whose owner is not such a member, is signed with the business's name
             case when v_quote_system or v_doc_system then v_org.name end));

  -- HEB-07: an English template gets the values the system writes in words in English (dates, entries, document names)
  if v_template.locale = 'en' then
    v_values := app.message_values_english(v_values);
  end if;

  -- marketing types: the envelope and the unsubscribe link (CNS-07: no type = marketing)
  v_subject := coalesce(v_template.subject, '');
  v_body := v_template.body;
  -- EML-06: the signature's place, after the template's text and before the marketing envelope's lines; filled after
  -- the merge fields, so nothing the person typed is read as a field or a block
  if v_signature is not null then
    v_body := regexp_replace(v_body, '[[:space:]]+$', '') || E'\n\n' || v_sig_mark;
  end if;
  if not (v_type = any (app.service_message_types())) then
    -- HEB-07, owner (684) ב: the envelope in the CUSTOMER's language (app.customer_locale), whatever the template's
    v_subject := case when app.customer_locale(v_org.id, v_contact, v_lead) = 'en' then app.email_marketing_subject_en(v_subject) else app.email_marketing_subject(v_subject) end;
    v_body := case when app.customer_locale(v_org.id, v_contact, v_lead) = 'en' then app.email_marketing_body_en(v_body) else app.email_marketing_body(v_body) end;
    v_links := v_links || jsonb_build_object('קישור הסרה', '/f/unsub/');
  end if;
  -- only the links the subject or the body holds
  select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) into v_links
    from jsonb_each_text(v_links) as e(k, v) where strpos(v_body || v_subject, '{' || k || '}') > 0;
  if v_links <> '{}'::jsonb and v_site is null then
    return jsonb_build_object('refused', 'site_url');
  end if;

  -- judged with placeholders of the tokens' exact length before anything is minted
  v_unsigned := app.sms_fill(v_body, v_values || (select coalesce(jsonb_object_agg(k, v_site || v || v_placeholder), '{}'::jsonb)
                                                 from jsonb_each_text(v_links) as e(k, v)), v_gender);
  v_text := replace(v_unsigned, v_sig_mark, coalesce(v_signature, ''));
  v_subject_out := app.sms_fill(v_subject, v_values || (select coalesce(jsonb_object_agg(k, v_site || v || v_placeholder), '{}'::jsonb)
                                                          from jsonb_each_text(v_links) as e(k, v)), v_gender);
  if app.sms_unfilled_in(v_body, v_values || (select coalesce(jsonb_object_agg(k, 'x'), '{}'::jsonb)
                                                from jsonb_each_text(v_links) as e(k, v)), v_gender)
     or app.sms_unfilled_in(v_subject, v_values || (select coalesce(jsonb_object_agg(k, 'x'), '{}'::jsonb)
                                                      from jsonb_each_text(v_links) as e(k, v)), v_gender) then
    return jsonb_build_object('refused', 'unfilled_field');
  end if;
  v_problem := app.message_filled_problem('email', v_type, v_subject_out, v_text);
  -- EML-06: too long only because of the person's signature: named so (the person can shorten it)
  if v_problem = 'too_long' and v_signature is not null
     and app.message_filled_problem('email', v_type, v_subject_out, regexp_replace(replace(v_unsigned, v_sig_mark, ''), '[[:space:]]+$', '')) is null then
    v_problem := 'signature_too_long';
  end if;
  if v_problem is not null then
    return jsonb_build_object('refused', v_problem);
  end if;
  if v_subject_out ~ '[[:cntrl:]]' or btrim(v_subject_out) = '' then
    return jsonb_build_object('refused', 'bad_subject');
  end if;
  if char_length(v_subject_out) > 255 then
    return jsonb_build_object('refused', 'subject_too_long');
  end if;

  -- the links, last
  if v_links ? 'קישור' then
    if v_type = 'meeting_reminder' then
      v_answer := public.meeting_reminder_link(v_job.id, p_lease);
      if v_answer ? 'refused' then
        return jsonb_build_object('refused', v_answer ->> 'refused');
      end if;
      v_link_token := v_answer ->> 'token';
    else
      v_link_token := app.signature_link_issue(v_doc);
    end if;
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור', v_site || (v_links ->> 'קישור') || v_link_token);
    v_link_urls := v_link_urls || to_jsonb(v_site || (v_links ->> 'קישור') || v_link_token);
  end if;
  if v_links ? 'קישור להצעה' then
    -- QUO-18: a new customer link for this message (since 021285 added beside the quote's earlier links)
    v_link_token := app.quote_message_link_issue(v_quote, v_sender, v_job.id);
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור להצעה', v_site || (v_links ->> 'קישור להצעה') || v_link_token);
    v_link_urls := v_link_urls || to_jsonb(v_site || (v_links ->> 'קישור להצעה') || v_link_token);
  end if;
  if v_links ? 'קישור למסמך' then
    -- DOC-15 part 3: one more live link of the document (021338); a link sent earlier keeps working
    v_link_token := app.document_message_link_issue(v_ldoc, v_sender, v_job.id);
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור למסמך', v_site || (v_links ->> 'קישור למסמך') || v_link_token);
    v_link_urls := v_link_urls || to_jsonb(v_site || (v_links ->> 'קישור למסמך') || v_link_token);
  end if;
  if v_links ? 'קישור הסרה' then
    v_answer := public.consent_preference_link_for_job(v_job.id, p_lease);
    if v_answer ? 'refused' then
      return jsonb_build_object('refused', v_answer ->> 'refused');
    end if;
    v_link_token := v_answer ->> 'token';
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור הסרה', v_site || (v_links ->> 'קישור הסרה') || v_link_token);
    -- RFC 8058: the one-click POST address for the List-Unsubscribe headers (the same token)
    v_unsubscribe_url := v_site || '/api/forms/unsub/' || v_link_token;
    v_link_urls := v_link_urls || to_jsonb(v_site || (v_links ->> 'קישור הסרה') || v_link_token);
  end if;
  -- RET-02: the stored review link, when the text holds it
  if v_type = 'review_request' and strpos(v_body || v_subject, '{קישור לביקורת}') > 0
     and v_rsettings.review_url like 'https://%' then
    v_link_urls := v_link_urls || to_jsonb(v_rsettings.review_url);
  end if;
  -- SUB-08, owner (789) ב: the provider's stored card page, when the text holds it
  if v_card_url is not null and strpos(v_body || v_subject, '{קישור לעדכון כרטיס}') > 0 then
    v_link_urls := v_link_urls || to_jsonb(v_card_url);
  end if;
  v_text := replace(app.sms_fill(v_body, v_values, v_gender), v_sig_mark, coalesce(v_signature, ''));
  v_subject_out := app.sms_fill(v_subject, v_values, v_gender);
  if app.sms_unfilled_in(v_body, v_values, v_gender) or app.sms_unfilled_in(v_subject, v_values, v_gender)
     or app.message_filled_problem('email', v_type, v_subject_out, v_text) is not null
     or v_subject_out ~ '[[:cntrl:]]' or char_length(v_subject_out) > 255 then
    return jsonb_build_object('refused', 'changed');
  end if;

  return jsonb_build_object('to', v_address, 'from_name', v_org.name, 'subject', v_subject_out, 'text', v_text,
                            'reply_to', v_reply, 'list_unsubscribe', v_unsubscribe_url,
                            'links', (select coalesce(jsonb_agg(distinct u), '[]'::jsonb)
                                        from jsonb_array_elements_text(v_link_urls) u
                                       -- delta review (2): only a plain https URL (no space, quote or angle bracket)
                                       where u ~ '^https://[^[:space:]<>"'']+$'),
                            'attachments', v_attachments,
                            -- FLD-04 / DSN-17: the business's own logo and colour, display only
                            'logo_path', case when v_org.logo_path ~ ('^' || v_org.id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                                              then v_org.logo_path end,
                            'brand_color', case when v_org.brand_color ~ '^#[0-9a-f]{6}$' then v_org.brand_color end);
end;
$function$;

-- ----------------------------------------------------------------------------
-- Mentions: app.mention_subject and public.mention_candidates, 018730's bodies plus the marked lines
-- ----------------------------------------------------------------------------
create or replace function app.mention_subject(
  p_org uuid, p_user uuid, p_lead uuid, p_contact uuid, p_company uuid, p_deal uuid,
  out entity_type text, out entity_id uuid, out name text
)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_lead is not null then
    select 'lead', l.id, coalesce(nullif(btrim(l.full_name), ''), nullif(btrim(l.company_name), ''), 'ליד')
      into entity_type, entity_id, name
      from public.leads l
     where l.organization_id = p_org and l.id = p_lead
       and (app.user_can_read_record(p_org, p_user, l.owner_id, l.team_id)
            or app.user_deputy_reads(p_org, p_user, 'lead', l.id))
       -- PRM-03 (follow-up): never someone whose custom role hides the record
       and app.user_role_scope_covers(p_org, p_user, 'lead', 'view', l.owner_id, l.team_id, null);
    if entity_id is not null then return; end if;
  end if;
  if p_contact is not null then
    select 'contact', c.id, coalesce(c.full_name, 'איש קשר')
      into entity_type, entity_id, name
      from public.contacts c
     where c.organization_id = p_org and c.id = p_contact
       and (app.user_can_read_record(p_org, p_user, c.owner_id, c.team_id)
            or app.user_deputy_reads(p_org, p_user, 'contact', c.id))
       -- PRM-03 (follow-up): never someone whose custom role hides the record
       and app.user_role_scope_covers(p_org, p_user, 'contact', 'view', c.owner_id, c.team_id, null);
    if entity_id is not null then return; end if;
  end if;
  if p_company is not null then
    select 'company', co.id, co.name
      into entity_type, entity_id, name
      from public.companies co
     where co.organization_id = p_org and co.id = p_company
       and (app.user_can_read_record(p_org, p_user, co.owner_id, co.team_id)
            or app.user_deputy_reads(p_org, p_user, 'company', co.id))
       -- PRM-03 (follow-up): never someone whose custom role hides the record
       and app.user_role_scope_covers(p_org, p_user, 'company', 'view', co.owner_id, co.team_id, null);
    if entity_id is not null then return; end if;
  end if;
  if p_deal is not null then
    select 'deal', d.id, d.name
      into entity_type, entity_id, name
      from public.deals d
     where d.organization_id = p_org and d.id = p_deal
       and (app.user_can_read_record(p_org, p_user, d.owner_id, d.team_id)
            or app.user_deputy_reads(p_org, p_user, 'deal', d.id))
       -- PRM-03 (follow-up): never someone whose custom role or a sales process rule hides the record
       and app.user_role_scope_covers(p_org, p_user, 'deal', 'view', d.owner_id, d.team_id, null)
       and not app.user_pipeline_hidden(p_org, p_user, d.pipeline_id);
  end if;
end;
$$;

create or replace function public.mention_candidates(p_org uuid, p_kind text, p_id uuid)
returns table (user_id uuid, name text)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_found boolean := false;
  -- PRM-03 (follow-up): a deal's sales process
  v_pipeline uuid;
begin
  if not app.is_member(p_org) then
    return;
  end if;
  if p_kind = 'lead' then
    select l.owner_id, l.team_id, true into v_owner, v_team, v_found from public.leads l where l.organization_id = p_org and l.id = p_id;
  elsif p_kind = 'contact' then
    select c.owner_id, c.team_id, true into v_owner, v_team, v_found from public.contacts c where c.organization_id = p_org and c.id = p_id;
  elsif p_kind = 'company' then
    select co.owner_id, co.team_id, true into v_owner, v_team, v_found from public.companies co where co.organization_id = p_org and co.id = p_id;
  elsif p_kind = 'deal' then
    select d.owner_id, d.team_id, d.pipeline_id, true into v_owner, v_team, v_pipeline, v_found from public.deals d where d.organization_id = p_org and d.id = p_id;
  end if;
  -- nothing about a record the caller does not see
  if not coalesce(v_found, false)
     or not (app.can_read_record(p_org, v_owner, v_team)
             or exists (select 1 from app.deputy_readable(p_kind) r where r.organization_id = p_org and r.id = p_id))
     -- PRM-03 (follow-up): nor one the caller's custom role or a sales process rule hides
     or not app.my_record_scope_ok(p_org, p_kind, 'view', v_owner, v_team, null, v_pipeline) then
    return;
  end if;

  return query
    select m.user_id, coalesce(nullif(btrim(p.full_name), ''), p.email, 'משתמש')::text
      from public.memberships m
      left join public.profiles p on p.id = m.user_id
     where m.organization_id = p_org and m.status = 'active'
       and m.user_id is distinct from auth.uid()
       and (app.user_can_read_record(p_org, m.user_id, v_owner, v_team)
            or app.user_deputy_reads(p_org, m.user_id, p_kind, p_id))
       -- PRM-03 (follow-up): only people whose custom role and the sales process rules let them see it
       and app.user_role_scope_covers(p_org, m.user_id, p_kind, 'view', v_owner, v_team, null)
       and not app.user_pipeline_hidden(p_org, m.user_id, v_pipeline)
     order by 2, 1;
end;
$$;

-- ----------------------------------------------------------------------------
-- Followers: app.notify_followers_of_change (019900's body) and app.notify_followers_of_entry (021479's body)
-- ----------------------------------------------------------------------------
create or replace function app.notify_followers_of_change() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_kind text := tg_argv[0];
  v_new jsonb;
  v_old jsonb;
  v_actor uuid := auth.uid();
  v_actor_name text;
  v_stage_text text;
  v_owner_text text;
  v_owner_changed boolean;
  v_new_owner uuid := new.owner_id;
  v_title text;
  v_body text;
  v_follower uuid;
begin
  if current_setting('app.bulk_transfer', true) = 'on' then
    return null;
  end if;
  -- REC-03 (owner, 14 October 2026): a change an import makes tells no follower, like bulk_transfer
  if app.import_write_running(new.organization_id, v_kind) then
    return null;
  end if;
  if new.deleted_at is not null then
    return null;
  end if;
  -- most records have no followers: nothing else to look up (the owner is a built-in follower)
  if new.owner_id is null and not exists (
    select 1 from public.record_followers f
     where f.organization_id = new.organization_id
       and ((v_kind = 'lead' and f.lead_id = new.id) or (v_kind = 'contact' and f.contact_id = new.id)
            or (v_kind = 'company' and f.company_id = new.id) or (v_kind = 'deal' and f.deal_id = new.id))
  ) then
    return null;
  end if;
  v_new := to_jsonb(new);
  v_old := to_jsonb(old);
  v_actor_name := app.follow_person_name(v_actor);

  if v_kind = 'lead' and (v_new ->> 'status_id') is distinct from (v_old ->> 'status_id') then
    select coalesce(v_actor_name || ' שינה/תה את הסטטוס ל: ', 'הסטטוס השתנה ל: ') || s.name
      into v_stage_text
      from public.lead_statuses s
     where s.organization_id = new.organization_id and s.id = (v_new ->> 'status_id')::uuid;
  elsif v_kind = 'deal' and (v_new ->> 'stage_id') is distinct from (v_old ->> 'stage_id') then
    select coalesce(v_actor_name || ' העביר/ה לשלב: ', 'השלב השתנה ל: ') || s.name
      into v_stage_text
      from public.stages s
     where s.organization_id = new.organization_id and s.id = (v_new ->> 'stage_id')::uuid;
  end if;

  v_owner_changed := new.owner_id is distinct from old.owner_id;
  if v_owner_changed then
    v_owner_text := coalesce(v_actor_name || ' שינה/תה את האחראי ל: ', 'האחראי השתנה ל: ')
                    || coalesce(app.follow_person_name(v_new_owner), 'ללא אחראי');
  end if;

  if v_stage_text is null and v_owner_text is null then
    return null;
  end if;
  v_title := app.follow_title(v_kind, (app.follow_record(new.organization_id, v_kind, new.id)).name);

  -- the followers, and the record's (new) owner as a built-in follower; each person once
  for v_follower in
    select f.user_id
      from public.record_followers f
     where f.organization_id = new.organization_id
       and ((v_kind = 'lead' and f.lead_id = new.id) or (v_kind = 'contact' and f.contact_id = new.id)
            or (v_kind = 'company' and f.company_id = new.id) or (v_kind = 'deal' and f.deal_id = new.id))
    union
    select new.owner_id where new.owner_id is not null
  loop
    continue when v_follower is not distinct from v_actor;
    continue when not app.user_can_read_record(new.organization_id, v_follower, new.owner_id, new.team_id);
    -- PRM-03 (follow-up): nor a follower whose custom role or a sales process rule hides the record
    continue when not app.user_role_scope_covers(new.organization_id, v_follower, v_kind, 'view', new.owner_id, new.team_id, null)
               or (v_kind = 'deal' and app.user_pipeline_hidden(new.organization_id, v_follower, (v_new ->> 'pipeline_id')::uuid));
    -- the new owner hears about it as 'assigned'
    if v_owner_changed and v_follower is not distinct from v_new_owner then
      v_body := v_stage_text;
    else
      v_body := concat_ws(' · ', v_stage_text, v_owner_text);
    end if;
    continue when v_body is null;
    insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
    values (new.organization_id, v_follower, 'follow', v_title, left(v_body, 200), v_kind, new.id);
  end loop;
  return null;
end;
$$;

CREATE OR REPLACE FUNCTION app.notify_followers_of_entry()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid;
  v_author_name text;
  v_body text;
  v_mentioned uuid[];
  v_last uuid;
  v_record record;
  v_row record;
begin
  -- what a person logged, in the open (GAP-05: a private note tells nobody)
  if new.created_by is null or new.is_private or not (new.type = any (app.contact_types()) or new.type in ('share_note', 'ai_summary')) then
    return null;
  end if;
  v_actor := coalesce(auth.uid(), new.created_by);
  v_mentioned := app.mention_ids(new.body);
  v_author_name := coalesce(app.follow_person_name(new.created_by), 'משתמש');
  v_body := v_author_name || case new.type
              when 'note' then ' הוסיף/ה הערה'
              when 'share_note' then ' הוסיף/ה הערת שיתוף'
              when 'ai_summary' then ' שמר/ה סיכום AI'
              when 'call' then ' תיעד/ה שיחה'
              when 'meeting' then ' תיעד/ה פגישה'
              when 'email' then ' תיעד/ה אימייל'
              when 'whatsapp' then ' תיעד/ה הודעת WhatsApp'
              else ' תיעד/ה SMS' end;

  -- each follower once, on the first record of the entry they follow and may read; the owner of
  -- each record of the entry is a built-in follower of it (REC-03, owner 14 October 2026)
  for v_row in
    select x.user_id, x.kind, x.record_id, x.rank
      from (
        select f.user_id,
               case when f.lead_id is not null then 'lead' when f.contact_id is not null then 'contact'
                    when f.company_id is not null then 'company' else 'deal' end as kind,
               coalesce(f.lead_id, f.contact_id, f.company_id, f.deal_id) as record_id,
               case when f.lead_id is not null then 1 when f.contact_id is not null then 2
                    when f.company_id is not null then 3 else 4 end as rank
          from public.record_followers f
         where f.organization_id = new.organization_id
           and (f.lead_id = new.lead_id or f.contact_id = new.contact_id
                or f.company_id = new.company_id or f.deal_id = new.deal_id)
        union all
        select l.owner_id, 'lead', l.id, 1 from public.leads l
         where new.lead_id is not null and l.organization_id = new.organization_id and l.id = new.lead_id and l.owner_id is not null
        union all
        select c.owner_id, 'contact', c.id, 2 from public.contacts c
         where new.contact_id is not null and c.organization_id = new.organization_id and c.id = new.contact_id and c.owner_id is not null
        union all
        select co.owner_id, 'company', co.id, 3 from public.companies co
         where new.company_id is not null and co.organization_id = new.organization_id and co.id = new.company_id and co.owner_id is not null
        union all
        select d.owner_id, 'deal', d.id, 4 from public.deals d
         where new.deal_id is not null and d.organization_id = new.organization_id and d.id = new.deal_id and d.owner_id is not null
      ) x
     order by x.user_id, x.rank
  loop
    continue when v_row.user_id is not distinct from v_last;
    continue when v_row.user_id is not distinct from v_actor or v_row.user_id is not distinct from new.created_by;
    -- a mentioned follower is told by the mention
    continue when v_row.user_id = any (v_mentioned);
    select * into v_record from app.follow_record(new.organization_id, v_row.kind, v_row.record_id);
    continue when v_record.in_trash is distinct from false;
    continue when not app.user_can_read_record(new.organization_id, v_row.user_id, v_record.owner_id, v_record.team_id);
    -- PRM-03 (follow-up): nor a follower whose custom role or a sales process rule hides this record (a later record of
    -- the entry they may see still tells them)
    continue when not app.user_role_scope_covers(new.organization_id, v_row.user_id, v_row.kind, 'view', v_record.owner_id, v_record.team_id, null)
               or (v_row.kind = 'deal'
                   and app.user_pipeline_hidden(new.organization_id, v_row.user_id,
                         (select d.pipeline_id from public.deals d where d.organization_id = new.organization_id and d.id = v_row.record_id)));
    v_last := v_row.user_id;
    insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
    values (new.organization_id, v_row.user_id, 'follow', app.follow_title(v_row.kind, v_record.name),
            left(v_body, 200), v_row.kind, v_row.record_id);
  end loop;
  return null;
end;
$function$;

-- ----------------------------------------------------------------------------
-- FLD-12 readers: 021410's bodies plus the marked lines (test 424's pin)
-- ----------------------------------------------------------------------------
create or replace function app.stored_record_readable(p_org uuid, p_type text, p_id uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_found boolean;
  -- PRM-03 (follow-up): a deal's sales process
  v_pipeline uuid;
begin
  if p_org is null or p_id is null then
    return false;
  end if;
  if p_type = 'lead' then
    select r.owner_id, r.team_id, true into v_owner, v_team, v_found from public.leads r where r.organization_id = p_org and r.id = p_id;
  elsif p_type = 'contact' then
    select r.owner_id, r.team_id, true into v_owner, v_team, v_found from public.contacts r where r.organization_id = p_org and r.id = p_id;
  elsif p_type = 'company' then
    select r.owner_id, r.team_id, true into v_owner, v_team, v_found from public.companies r where r.organization_id = p_org and r.id = p_id;
  elsif p_type = 'deal' then
    select r.owner_id, r.team_id, r.pipeline_id, true into v_owner, v_team, v_pipeline, v_found from public.deals r where r.organization_id = p_org and r.id = p_id;
  end if;
  if not coalesce(v_found, false) then
    return false;
  end if;
  return (app.can_read_record(p_org, v_owner, v_team)
          or exists (select 1 from app.deputy_records(auth.uid(), p_type, true) d where d.organization_id = p_org and d.id = p_id))
         -- PRM-03 (follow-up): the restrictive limits of the record's select policy (custom role, sales process rule)
         and app.my_record_scope_ok(p_org, p_type, 'view', v_owner, v_team, null, v_pipeline);
end;
$$;

create or replace function app.stored_rollup_of(p_org uuid, p_type text, p_id uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_fields jsonb;
begin
  if p_org is null or p_id is null or not app.can_read_record(p_org, null, null)
     -- PRM-03 (follow-up): a custom role or a sales process rule that hides any record the roll-ups count
     or not app.my_role_reads_rollups(p_org, p_type) then
    return null;
  end if;
  select s.fields into v_fields
    from public.stored_rollup_values s
    join public.computed_field_states st on st.organization_id = s.organization_id and st.object_type = s.object_type
   where s.organization_id = p_org and s.object_type = p_type and s.record_id = p_id
     and s.stale_since is null and s.generation = st.generation;
  return v_fields;
end;
$$;

-- ----------------------------------------------------------------------------
-- REC-12: shares follow a merge to the kept record
-- ----------------------------------------------------------------------------
create or replace function app.merge_record_shares() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
  v_kind text;
  v_keep uuid;
  v_owner uuid;
  v_team uuid;
  v_creator uuid;
  v_pipeline uuid;
  v_found boolean := false;
  v_share record;
  v_today date;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  if new.lead_id is not null then
    v_kind := 'lead'; v_keep := new.lead_id;
    select r.owner_id, r.team_id, r.created_by, true into v_owner, v_team, v_creator, v_found
      from public.leads r where r.organization_id = new.organization_id and r.id = v_keep;
  elsif new.contact_id is not null then
    v_kind := 'contact'; v_keep := new.contact_id;
    select r.owner_id, r.team_id, r.created_by, true into v_owner, v_team, v_creator, v_found
      from public.contacts r where r.organization_id = new.organization_id and r.id = v_keep;
  elsif new.company_id is not null then
    v_kind := 'company'; v_keep := new.company_id;
    select r.owner_id, r.team_id, r.created_by, true into v_owner, v_team, v_creator, v_found
      from public.companies r where r.organization_id = new.organization_id and r.id = v_keep;
  elsif new.deal_id is not null then
    v_kind := 'deal'; v_keep := new.deal_id;
    select r.owner_id, r.team_id, r.created_by, r.pipeline_id, true into v_owner, v_team, v_creator, v_pipeline, v_found
      from public.deals r where r.organization_id = new.organization_id and r.id = v_keep;
  end if;
  if not coalesce(v_found, false) or v_merged = v_keep then
    return null;
  end if;
  -- most records are shared with nobody: nothing else to look up
  if not exists (select 1 from public.record_shares s
                  where s.organization_id = new.organization_id
                    and coalesce(s.lead_id, s.contact_id, s.company_id, s.deal_id) = v_merged) then
    return null;
  end if;
  -- without the key a share gives nothing and is only removed: it goes with the duplicate
  if not coalesce(app.org_has_feature(new.organization_id, 'record_sharing'), false) then
    return null;
  end if;
  v_today := app.org_zone_today(new.organization_id);
  for v_share in
    select s.id, s.level, m.role as member_role
      from public.record_shares s
      join public.memberships m on m.organization_id = s.organization_id and m.user_id = s.user_id
     where s.organization_id = new.organization_id
       and coalesce(s.lead_id, s.contact_id, s.company_id, s.deal_id) = v_merged
       and (s.ends_on is null or s.ends_on >= v_today)
       and m.status = 'active' and m.role not in ('owner', 'admin')
       and s.user_id is distinct from v_owner
       and not exists (select 1 from public.record_shares x
                        where x.organization_id = s.organization_id and x.user_id = s.user_id
                          and coalesce(x.lead_id, x.contact_id, x.company_id, x.deal_id) = v_keep)
       and app.user_role_scope_covers(s.organization_id, s.user_id, v_kind, 'view', v_owner, v_team, v_creator)
       and (v_kind <> 'deal' or not app.user_pipeline_hidden(s.organization_id, s.user_id, v_pipeline))
     order by s.created_at, s.id
  loop
    -- the per-record cap of the guard (50), under its own lock
    perform pg_advisory_xact_lock(hashtextextended('record_shares:' || new.organization_id::text, 0));
    continue when (select count(*) from public.record_shares s
                    where s.organization_id = new.organization_id
                      and coalesce(s.lead_id, s.contact_id, s.company_id, s.deal_id) = v_keep) >= 50;
    begin
      update public.record_shares s
         set lead_id = case when v_kind = 'lead' then v_keep end,
             contact_id = case when v_kind = 'contact' then v_keep end,
             company_id = case when v_kind = 'company' then v_keep end,
             deal_id = case when v_kind = 'deal' then v_keep end,
             level = case when v_share.level = 'edit' and v_share.member_role = 'viewer' then 'view' else v_share.level end
       where s.organization_id = new.organization_id and s.id = v_share.id;
    exception when sqlstate 'P0001' or sqlstate '23505' then
      -- a guard refusal or a share of the kept record made meanwhile: this one goes with the duplicate
      null;
    end;
  end loop;
  return null;
end;
$$;
revoke all on function app.merge_record_shares() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_record_shares after insert on public.activities
  for each row
  when (new.type = 'system' and new.metadata ? 'merged_id'
        and (new.lead_id is not null or new.contact_id is not null or new.company_id is not null or new.deal_id is not null))
  execute function app.merge_record_shares();

-- ----------------------------------------------------------------------------
-- app.sample_untouched: 021350's body plus the REC-12 line
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.sample_untouched(p_org uuid, p_type text, p_id uuid, p_snapshot jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_col text := p_type || '_id';
  v_found boolean;
begin
  if app.sample_row(p_org, p_type, p_id) is distinct from p_snapshot then
    return false;
  end if;
  -- BIZ-05: a prefill link sent to a sample lead or contact (schema app; only those two types have one)
  if p_type = 'lead' and exists (select 1 from app.prefill_links pl where pl.organization_id = p_org and pl.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from app.prefill_links pl where pl.organization_id = p_org and pl.contact_id = p_id) then
    return false;
  end if;
  if p_type = 'task' then
    -- TASK-06: a sample task a person gave steps to is real work
    return not exists (select 1 from public.task_checklist_items i where i.organization_id = p_org and i.task_id = p_id)
       -- TASK-06 part B: a sub-task a person added under it (sample data makes none)
       and not exists (select 1 from public.tasks c where c.organization_id = p_org and c.parent_task_id = p_id);
  end if;
  -- notes, files and meetings are never sample data; nor a library link (LIB-02)
  execute format(
    'select exists (select 1 from public.activities where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.files where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.meetings where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.library_links where organization_id = $1 and %1$I = $2)
         -- REC-12: sample data shares nothing; a share a person made is real work
         or exists (select 1 from public.record_shares where organization_id = $1 and %1$I = $2)', v_col)
    into v_found using p_org, p_id;
  if v_found then
    return false;
  end if;
  -- a task that is not an unchanged sample task, or one a person gave steps to (TASK-06; removing the record would
  -- take such a task with it)
  execute format(
    'select exists (select 1 from public.tasks t where t.organization_id = $1 and t.%1$I = $2
                     and (not app.sample_pristine($1, ''task'', t.id)
                          or exists (select 1 from public.task_checklist_items i
                                      where i.organization_id = t.organization_id and i.task_id = t.id)))', v_col)
    into v_found using p_org, p_id;
  if v_found then
    return false;
  end if;
  if p_type = 'lead' then
    return not exists (select 1 from public.form_submissions f where f.organization_id = p_org and f.lead_id = p_id)
       -- CNS-01: sample data records no consent; one recorded is real work
       and not exists (select 1 from public.consents cn where cn.organization_id = p_org and cn.lead_id = p_id)
       -- CON-06: a referral by the lead
       and not exists (select 1 from public.contact_relations cr where cr.organization_id = p_org and cr.lead_id = p_id)
       -- SEG-01: put in a list by a person
       and not exists (select 1 from public.segment_members sm where sm.organization_id = p_org and sm.lead_id = p_id)
       -- MSG-03: sample data sends no messages; one sent or received is real
       and not exists (select 1 from public.messages ms where ms.organization_id = p_org and ms.lead_id = p_id);
  elsif p_type = 'contact' then
    return not exists (select 1 from public.deal_contacts dc where dc.organization_id = p_org and dc.contact_id = p_id)
       and not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_contact_id = p_id)
       and not exists (select 1 from public.deals d where d.organization_id = p_org and d.contact_id = p_id
                         and not app.sample_untouched_id(p_org, 'deal', d.id))
       -- CON-01: sample data adds no further phones or emails; one added is real work
       and not exists (select 1 from public.contact_channels ch where ch.organization_id = p_org and ch.contact_id = p_id)
       -- CNS-01: a consent recorded on it
       and not exists (select 1 from public.consents cn where cn.organization_id = p_org and cn.contact_id = p_id)
       -- CON-05: a further company, or a role at the primary one
       and not exists (select 1 from public.contact_companies cc where cc.organization_id = p_org and cc.contact_id = p_id
                         and (not cc.is_primary or cc.title is not null))
       -- CON-06: sample data makes no relations; one made is real work
       and not exists (select 1 from public.contact_relations cr where cr.organization_id = p_org and p_id in (cr.contact_id, cr.related_contact_id))
       -- QUO-01: sample data makes no quotes; one made is real work
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.contact_id = p_id)
       -- ORD-01: sample data makes no orders; one made is real work
       and not exists (select 1 from public.orders od where od.organization_id = p_org and p_id in (od.contact_id, od.delivery_contact_id))
       -- DOC-01: sample data records no documents; one recorded is real work
       and not exists (select 1 from public.accounting_documents ad where ad.organization_id = p_org and ad.contact_id = p_id)
       -- PAY-01: sample data records no payments; one recorded is real work
       and not exists (select 1 from public.payments pm where pm.organization_id = p_org and pm.contact_id = p_id)
       -- LNK-02: sample data makes no payment links; one made is real work
       and not exists (select 1 from public.payment_links pl where pl.organization_id = p_org and pl.contact_id = p_id)
       -- COL-05: sample data holds nobody; a hold set is real work
       and not exists (select 1 from public.customer_holds ch where ch.organization_id = p_org and ch.contact_id = p_id)
       -- RVW-64 (COL-03): sample data makes no payment promises; one recorded on the customer is real work
       and not exists (select 1 from public.payment_promises pp where pp.organization_id = p_org and pp.contact_id = p_id)
       -- SEG-01: put in a list by a person
       and not exists (select 1 from public.segment_members sm where sm.organization_id = p_org and sm.contact_id = p_id)
       -- MSG-03
       and not exists (select 1 from public.messages ms where ms.organization_id = p_org and ms.contact_id = p_id)
       -- PKG-01: a punch card opened by a person is real work (the card would go with the contact); VRT-03: the sample
       -- data's own card counts as sample while it is unchanged and unused (app.sample_punch_card_pristine)
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.contact_id = p_id
                         and not app.sample_punch_card_pristine(p_org, pc.id))
       -- PKG-06: named as the service recipient of a line, or the payer of a card
       and not exists (select 1 from public.quote_lines ql where ql.organization_id = p_org and ql.recipient_contact_id = p_id)
       and not exists (select 1 from public.order_lines ol where ol.organization_id = p_org and ol.recipient_contact_id = p_id)
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.payer_contact_id = p_id)
       -- SUB-01: sample data makes no recurring billing; one made is real work (it would go with the contact)
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.contact_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request on the contact (pending, or unrecorded: it may exist at the provider)
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (ir.source ->> 'contact_id' = p_id::text or (ir.source ->> 'kind' = 'contact' and ir.source ->> 'id' = p_id::text)));
  elsif p_type = 'company' then
    return not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_company_id = p_id)
       and not exists (select 1 from public.companies c where c.organization_id = p_org and c.parent_company_id = p_id)
       and not exists (select 1 from public.contacts c where c.organization_id = p_org and c.company_id = p_id
                         and not app.sample_untouched_id(p_org, 'contact', c.id))
       and not exists (select 1 from public.deals d where d.organization_id = p_org and d.company_id = p_id
                         and not app.sample_untouched_id(p_org, 'deal', d.id))
       -- CON-05: someone linked to it as a further company, or given a role there
       and not exists (select 1 from public.contact_companies cc where cc.organization_id = p_org and cc.company_id = p_id
                         and (not cc.is_primary or cc.title is not null))
       -- QUO-01
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.company_id = p_id)
       -- ORD-01
       and not exists (select 1 from public.orders od where od.organization_id = p_org and od.company_id = p_id)
       -- COL-05
       and not exists (select 1 from public.customer_holds ch where ch.organization_id = p_org and ch.company_id = p_id)
       -- RVW-64 (COL-03): a payment promise on the company, or on one of its own documents (an opening balance)
       and not exists (select 1 from public.payment_promises pp where pp.organization_id = p_org and pp.company_id = p_id)
       and not exists (select 1 from public.payment_promises pp
                         join public.accounting_documents ad on ad.organization_id = pp.organization_id and ad.id = pp.document_id
                        where pp.organization_id = p_org and ad.company_id = p_id)
       -- PKG-06: the company paid for a card someone else holds
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.payer_company_id = p_id)
       -- SUB-01: a recurring billing of the company
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.company_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request whose customer is the company
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null and ir.source ->> 'company_id' = p_id::text);
  else -- deal
    return not exists (select 1 from public.deal_contacts dc where dc.organization_id = p_org and dc.deal_id = p_id)
       and not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_deal_id = p_id)
       -- DLI-01: sample data adds no product lines; one added is real work
       and not exists (select 1 from public.deal_lines dl where dl.organization_id = p_org and dl.deal_id = p_id)
       -- QUO-01
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.deal_id = p_id)
       -- ORD-01
       and not exists (select 1 from public.orders od where od.organization_id = p_org and od.deal_id = p_id)
       -- DOC-01
       and not exists (select 1 from public.accounting_documents ad where ad.organization_id = p_org and ad.deal_id = p_id)
       -- PAY-01
       and not exists (select 1 from public.payments pm where pm.organization_id = p_org and pm.deal_id = p_id)
       -- SUB-03: a recurring billing made from the deal
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.deal_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request on the deal
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (ir.source ->> 'deal_id' = p_id::text or (ir.source ->> 'kind' = 'deal' and ir.source ->> 'id' = p_id::text)));
  end if;
end;
$function$;

notify pgrst, 'reload schema';
