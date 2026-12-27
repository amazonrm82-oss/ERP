-- =============================================================================
-- CMP-04: sequences (a series of messages, tasks and waits for records enrolled from a segment or by hand, which stops when
-- the customer answers, when the record's status or stage changes, or when the consent is withdrawn)
-- =============================================================================
-- Built on the campaigns' path (CMP-01..CMP-03, owner (905) א): the existing send queue, marketing only with a recorded
-- consent, owners and admins start it (945 א), the campaign's half rate (946 ב). Plan key: the existing `campaigns`. No new
-- job kind, no new service-key function, no change to the composers:
--
-- * public.sequences: a name, the record type (lead | contact), the stop switches (stop_on_reply: an inbound message on the
--   record after it was enrolled; stop_on_status: a lead's status changed or the lead was converted, a contact's deal moved
--   to another stage), and the steps (jsonb, 1..20, judged by app.sequence_steps_problem): {kind: email|sms, template_id}
--   (an MSG-02 marketing template of the channel, no system mark), {kind: whatsapp, template_id, fields} (an approved WA-04
--   marketing or utility Cloud template, one field key per variable from WA's closed list as a campaign's), {kind: task,
--   title (1..200), due_days (0..30)} (a task for the record's owner while an active non-viewer, else unowned) and {kind:
--   wait, days (1..90)}; at least one step that is not a wait. Status draft -> active <-> paused, and archived (final); only
--   public.sequence_set_status moves it (owners and admins). Readers: owners, admins and managers (campaigns' rule); writers
--   of a draft: owners, admins and managers of a writable business; the plan key gates adding and changing a draft. Audited.
-- * public.sequence_enrollments: one record in one sequence (ids and codes only), written only by the definers here and the
--   runner. One ACTIVE enrollment per record and sequence (a record may be enrolled again after its enrollment ended). At
--   most 10,000 active a sequence. Readers: owners and admins all; a manager only rows whose record the manager reads.
-- * public.sequence_enroll(org, sequence, ids, segment): owners and admins of a writable business with the key, an ACTIVE
--   sequence, at most 1,000 ids a call; each id judged again: a live record of the sequence's type that the caller reads
--   (app.can_read_record and the PRM-03 view scope), not a converted lead, and when a segment is named, of the segment's
--   type and in it now (a static member, or the dynamic filter holds: app.segment_filter_holds, cannot judge = not
--   enrolled, (971) א). public.sequence_unenroll stops one enrollment ('manual') and refuses its waiting message.
-- * pg_cron `crm-sequences` (every 5 minutes, at :03, :08, ...; test 438's bounds) runs app.run_sequences(): one run at a
--   time, due enrollments of active sequences in businesses that can write, hold the key and are not paused (HEB-09: the
--   enrollment waits, nothing is skipped), 200 a business and 2,000 a run within a 20 s budget, rows skip locked, each in
--   its own exception block (40P01, 40001, 55P03 raised again). Each due enrollment first asks app.sequence_stop_reason
--   (record gone or binned, a converted lead, a reply, a status or stage change, a withdrawn consent on a channel the
--   sequence sends on), then runs its steps in order until a wait (next run after the wait's days) or the end ('completed').
--   A message step is skipped only by stopping the enrollment: no address ('no_address'), no consent ('consent'), a template
--   that cannot be sent now ('template'), WhatsApp closed ('whatsapp_unavailable'), a variable that cannot be filled
--   ('variables'). A message goes as an ordinary `message.send` job with ids only ({channel, message_type 'marketing',
--   template_id (email, SMS), lead_id | contact_id, sequence_id, sequence_enrollment_id, sequence_step}); a WhatsApp step adds
--   one send row marked automatic 'sequence' (no sender) in the template's category, its values filled now. Every existing
--   check then applies at send time: consent, sending hours, the rates (and the campaign's half rate), the caps, HEB-09, the
--   SMS balance, the wallet, the template's send rule and envelope in the composer.
-- * public.job_message_may_send (021761's body, test 284's pin): a job naming an enrollment is refused by
--   app.sequence_job_refusal before anything is counted unless the enrollment is still active with this job among the
--   messages it queued (job_ids), the sequence not archived, the key held, the job's channel and template the step's, the record the
--   enrollment's, and no stop reason holds ('sequence_stopped'); and it takes the campaign's half rate like a campaign's
--   message (app.campaign_rate_wait moves sequence messages too).
-- * app.job_payload_ok (021781's body, pins in tests 381, 387, 397): the three sequence keys, all or none, marketing only,
--   never with a campaign's keys or any other subject.
-- * app.job_reference_columns (021781's body plus one row) and app.jobs_unreferenced (021620's body; a uuid[] column is read
--   with @> under a GIN index): the nightly jobs purge never removes a job an enrollment still names.
-- * app.sample_untouched and app.import_record_worked (021781's bodies plus one line per record type): an enrollment is work,
--   so a sample or imported lead or contact a person enrolled is kept by sample removal and import undo.
-- * whatsapp_sends_automatic_shape (021801's): a 'sequence' row is a template of category marketing or utility, no notice
--   kind, no sender; added not valid here and validated in the next file.
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The WhatsApp send row mark
-- ----------------------------------------------------------------------------
alter table app.whatsapp_sends drop constraint if exists whatsapp_sends_automatic_shape;
alter table app.whatsapp_sends add constraint whatsapp_sends_automatic_shape
  check ((automatic is null and notice_kind is null)
         or (automatic = 'punch_card' and notice_kind in ('low', 'expiry') and kind = 'template' and category = 'utility'
             and sent_by is null and contact_id is not null and lead_id is null)
         or (automatic = 'meeting' and notice_kind in ('meeting_confirm', 'meeting_moved', 'meeting_day', 'meeting_hour')
             and kind = 'template' and category = 'utility' and sent_by is null)
         or (automatic = 'collection' and notice_kind = 'collection_reminder' and kind = 'template' and category = 'utility'
             and sent_by is null and contact_id is not null and lead_id is null)
         or (automatic = 'automation' and notice_kind is null and kind = 'template' and category in ('utility', 'marketing')
             and sent_by is null)
         or (automatic in ('campaign', 'sequence') and notice_kind is null and kind = 'template'
             and category in ('utility', 'marketing') and sent_by is null)) not valid;

-- ----------------------------------------------------------------------------
-- The steps rule (null = fine). It judges the steps' shape only (kinds, numbers, the templates named being of the business,
-- of the channel and marketing; p_strict: also as it would be sent now, each template sendable, approved); it judges no
-- caller's rights, which the callers judge (the check trigger, public.sequence_set_status)
-- ----------------------------------------------------------------------------
create or replace function app.sequence_steps_problem(p_org uuid, p_steps jsonb, p_strict boolean) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_step jsonb;
  v_kind text;
  v_actions integer := 0;
  v_fields text[];
  v_tpl uuid;
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if p_steps is null or jsonb_typeof(p_steps) <> 'array' or jsonb_array_length(p_steps) not between 1 and 20 then
    return 'steps';
  end if;
  for v_step in select e from jsonb_array_elements(p_steps) e loop
    if jsonb_typeof(v_step) <> 'object' then
      return 'step';
    end if;
    v_kind := v_step ->> 'kind';
    if v_kind in ('email', 'sms') then
      if exists (select 1 from jsonb_object_keys(v_step) k where k not in ('kind', 'template_id'))
         or coalesce(v_step ->> 'template_id', '') !~ v_uuid then
        return 'step';
      end if;
      v_tpl := (v_step ->> 'template_id')::uuid;
      if app.campaign_template_problem(p_org, v_kind, v_tpl, null, null, p_strict) is not null then
        return 'template';
      end if;
    elsif v_kind = 'whatsapp' then
      if exists (select 1 from jsonb_object_keys(v_step) k where k not in ('kind', 'template_id', 'fields'))
         or coalesce(v_step ->> 'template_id', '') !~ v_uuid
         or jsonb_typeof(coalesce(v_step -> 'fields', '[]'::jsonb)) <> 'array'
         or jsonb_array_length(coalesce(v_step -> 'fields', '[]'::jsonb)) > 3
         or exists (select 1 from jsonb_array_elements(coalesce(v_step -> 'fields', '[]'::jsonb)) f
                     where jsonb_typeof(f) <> 'string' or not (f #>> '{}') = any (app.campaign_whatsapp_field_keys())) then
        return 'step';
      end if;
      v_tpl := (v_step ->> 'template_id')::uuid;
      select coalesce(array_agg(f order by n), '{}'::text[]) into v_fields
        from jsonb_array_elements_text(coalesce(v_step -> 'fields', '[]'::jsonb)) with ordinality x(f, n);
      if app.campaign_template_problem(p_org, 'whatsapp', null, v_tpl, nullif(v_fields, '{}'::text[]), p_strict) is not null then
        return 'template';
      end if;
    elsif v_kind = 'task' then
      if exists (select 1 from jsonb_object_keys(v_step) k where k not in ('kind', 'title', 'due_days'))
         or jsonb_typeof(v_step -> 'title') is distinct from 'string'
         or char_length(btrim(v_step ->> 'title')) not between 1 and 200
         or (v_step ->> 'title') ~ '[[:cntrl:]]'
         or jsonb_typeof(v_step -> 'due_days') is distinct from 'number'
         or (v_step ->> 'due_days') !~ '^[0-9]{1,2}$' or (v_step ->> 'due_days')::integer > 30 then
        return 'step';
      end if;
    elsif v_kind = 'wait' then
      if exists (select 1 from jsonb_object_keys(v_step) k where k not in ('kind', 'days'))
         or jsonb_typeof(v_step -> 'days') is distinct from 'number'
         or (v_step ->> 'days') !~ '^[0-9]{1,2}$' or (v_step ->> 'days')::integer not between 1 and 90 then
        return 'step';
      end if;
      continue;
    else
      return 'step';
    end if;
    v_actions := v_actions + 1;
  end loop;
  if v_actions = 0 then
    return 'no_action';
  end if;
  return null;
end;
$$;
revoke all on function app.sequence_steps_problem(uuid, jsonb, boolean) from public, anon, authenticated, service_role;
-- the person's (invoker) trigger reads it: it answers a code for the caller's own business only
grant execute on function app.sequence_steps_problem(uuid, jsonb, boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- Sequences
-- ----------------------------------------------------------------------------
create table if not exists public.sequences (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  name             text not null check (char_length(name) between 1 and 120 and name = btrim(name)),
  object_type      text not null check (object_type in ('lead', 'contact')),
  steps            jsonb not null default '[]'::jsonb,
  stop_on_reply    boolean not null default true,
  stop_on_status   boolean not null default true,
  status           text not null default 'draft' check (status in ('draft', 'active', 'paused', 'archived')),
  activated_at     timestamptz,
  activated_by     uuid references auth.users (id) on delete set null,
  archived_at      timestamptz,
  created_by       uuid default auth.uid() references auth.users (id) on delete set null,
  updated_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint sequences_steps_shape check (jsonb_typeof(steps) = 'array' and jsonb_array_length(steps) <= 20),
  constraint sequences_status_shape check ((status = 'draft' or activated_at is not null)
                                           and ((status = 'archived') = (archived_at is not null)))
);
create index if not exists sequences_org_idx on public.sequences (organization_id, created_at desc);

comment on table public.sequences is
  'CMP-04: a series of messages, tasks and waits for enrolled records, stopping on a reply or a status change; plan key campaigns';

alter table public.sequences enable row level security;
revoke all on public.sequences from anon, authenticated;
grant select, delete on public.sequences to authenticated;
grant insert (organization_id, name, object_type, steps, stop_on_reply, stop_on_status) on public.sequences to authenticated;
grant update (name, steps, stop_on_reply, stop_on_status) on public.sequences to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'sequences' and policyname = 'sequences_select') then
    create policy sequences_select on public.sequences for select to authenticated
      using (app.campaigns_readable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'sequences' and policyname = 'sequences_insert') then
    create policy sequences_insert on public.sequences for insert to authenticated
      with check (app.campaigns_writable(organization_id) and status = 'draft');
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'sequences' and policyname = 'sequences_update') then
    -- a draft only: an active, paused or archived sequence keeps its steps (its enrollments follow them)
    create policy sequences_update on public.sequences for update to authenticated
      using (app.campaigns_writable(organization_id) and status = 'draft')
      with check (app.campaigns_writable(organization_id) and status = 'draft');
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'sequences' and policyname = 'sequences_delete') then
    create policy sequences_delete on public.sequences for delete to authenticated
      using (app.campaigns_writable(organization_id) and status = 'draft');
  end if;
end;
$$;

create or replace trigger sequences_touch before insert or update on public.sequences
  for each row execute function app.touch_row();
create or replace trigger sequences_audit after insert or update or delete on public.sequences
  for each row execute function app.audit_row();

-- A person's write of a draft (invoker: current_user tells a browser write from a definer's)
create or replace function app.sequences_person_check() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_problem text;
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  -- an outsider is refused by RLS right after (plain 42501)
  if not app.campaigns_writable(new.organization_id) then
    return new;
  end if;
  if not coalesce(app.org_has_feature(new.organization_id, 'campaigns'), false) then
    raise exception 'campaigns are not in the plan' using errcode = 'P0001', hint = 'feature:campaigns';
  end if;
  if tg_op = 'INSERT' then
    new.status := 'draft';
    new.activated_at := null;
    new.activated_by := null;
    new.archived_at := null;
  elsif new.object_type is distinct from old.object_type then
    raise exception 'the record type of a sequence is fixed' using errcode = 'P0001', hint = 'sequence:object_type';
  end if;
  if tg_op = 'INSERT' or new.steps is distinct from old.steps then
    -- an empty list is a draft being written; a list with steps must hold to the rule
    if jsonb_typeof(new.steps) is distinct from 'array' or jsonb_array_length(new.steps) > 0 then
      v_problem := app.sequence_steps_problem(new.organization_id, new.steps, false);
      if v_problem is not null then
        raise exception 'the steps do not fit a sequence' using errcode = 'P0001', hint = 'sequence:steps', detail = v_problem;
      end if;
    end if;
  end if;
  new.updated_by := auth.uid();
  return new;
end;
$$;
revoke all on function app.sequences_person_check() from public, anon, authenticated;

create or replace trigger sequences_person_check before insert or update on public.sequences
  for each row execute function app.sequences_person_check();

-- ----------------------------------------------------------------------------
-- Enrollments
-- ----------------------------------------------------------------------------
create table if not exists public.sequence_enrollments (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations (id) on delete cascade,
  sequence_id        uuid not null,
  lead_id            uuid,
  contact_id         uuid,
  status             text not null default 'active' check (status in ('active', 'completed', 'stopped')),
  stop_reason        text check (stop_reason is null or stop_reason ~ '^[a-z_]{1,40}$'),
  step_index         integer not null default 0 check (step_index between 0 and 20),
  next_run_at        timestamptz not null default now(),
  baseline_status_id uuid,
  -- the messages it queued (at most one per step), so a stop refuses those still waiting
  job_ids            uuid[] not null default '{}'::uuid[] check (cardinality(job_ids) <= 20),
  enrolled_by        uuid references auth.users (id) on delete set null,
  enrolled_at        timestamptz not null default now(),
  ended_at           timestamptz,
  created_at         timestamptz not null default now(),
  unique (organization_id, id),
  constraint sequence_enrollments_one_record check (num_nonnulls(lead_id, contact_id) = 1),
  constraint sequence_enrollments_end_shape check ((status = 'active') = (ended_at is null)
                                                   and ((status = 'stopped') = (stop_reason is not null))),
  constraint sequence_enrollments_sequence_fk foreign key (organization_id, sequence_id)
    references public.sequences (organization_id, id) on delete cascade,
  constraint sequence_enrollments_lead_fk foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete cascade,
  constraint sequence_enrollments_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade
);
create unique index if not exists sequence_enrollments_lead_active on public.sequence_enrollments (sequence_id, lead_id)
  where lead_id is not null and status = 'active';
create unique index if not exists sequence_enrollments_contact_active on public.sequence_enrollments (sequence_id, contact_id)
  where contact_id is not null and status = 'active';
create index if not exists sequence_enrollments_sequence_idx on public.sequence_enrollments (organization_id, sequence_id);
create index if not exists sequence_enrollments_lead_idx on public.sequence_enrollments (organization_id, lead_id) where lead_id is not null;
create index if not exists sequence_enrollments_contact_idx on public.sequence_enrollments (organization_id, contact_id) where contact_id is not null;
create index if not exists sequence_enrollments_due_idx on public.sequence_enrollments (next_run_at) where status = 'active';

comment on table public.sequence_enrollments is
  'CMP-04: the records enrolled in a sequence (ids and codes only); written by the sequence definers and the runner';

alter table public.sequence_enrollments enable row level security;
revoke all on public.sequence_enrollments from anon, authenticated;
grant select on public.sequence_enrollments to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'sequence_enrollments' and policyname = 'sequence_enrollments_select') then
    create policy sequence_enrollments_select on public.sequence_enrollments for select to authenticated
      using (app.campaigns_readable(organization_id)
             and (app.is_admin(organization_id)
                  or (lead_id is not null and exists (select 1 from public.leads l
                                                       where l.organization_id = sequence_enrollments.organization_id and l.id = sequence_enrollments.lead_id))
                  or (contact_id is not null and exists (select 1 from public.contacts c
                                                          where c.organization_id = sequence_enrollments.organization_id and c.id = sequence_enrollments.contact_id))));
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Why an enrollment stops now (null = it goes on)
-- ----------------------------------------------------------------------------
create or replace function app.sequence_stop_reason(p_seq public.sequences, p_enr public.sequence_enrollments) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_lead public.leads;
  v_contact public.contacts;
  v_channel text;
  v_address text;
begin
  if p_enr.lead_id is not null then
    select * into v_lead from public.leads l where l.organization_id = p_enr.organization_id and l.id = p_enr.lead_id;
    if v_lead.id is null or v_lead.deleted_at is not null then
      return 'record_gone';
    end if;
    if v_lead.converted_at is not null then
      return 'converted';
    end if;
    if p_seq.stop_on_status and v_lead.status_id is distinct from p_enr.baseline_status_id then
      return 'status_changed';
    end if;
  else
    select * into v_contact from public.contacts c where c.organization_id = p_enr.organization_id and c.id = p_enr.contact_id;
    if v_contact.id is null or v_contact.deleted_at is not null then
      return 'record_gone';
    end if;
    if p_seq.stop_on_status and exists (
         select 1 from public.deals d
          where d.organization_id = p_enr.organization_id and d.contact_id = p_enr.contact_id and d.deleted_at is null
            and d.stage_entered_at > p_enr.enrolled_at) then
      return 'stage_changed';
    end if;
  end if;
  if p_seq.stop_on_reply and exists (
       select 1 from public.messages m
        where m.organization_id = p_enr.organization_id and m.direction = 'inbound'
          and m.created_at > p_enr.enrolled_at
          and ((p_enr.lead_id is not null and m.lead_id = p_enr.lead_id)
               or (p_enr.contact_id is not null and m.contact_id = p_enr.contact_id))) then
    return 'replied';
  end if;
  -- a withdrawn consent (an opt-out or a block of the address) on a channel the sequence sends on; cannot check = stop
  for v_channel in
    select distinct s ->> 'kind' from jsonb_array_elements(p_seq.steps) s where s ->> 'kind' in ('email', 'sms', 'whatsapp')
  loop
    v_address := app.campaign_recipient_address(p_enr.organization_id, v_channel, p_enr.lead_id, p_enr.contact_id);
    if v_address is not null and app.consent_suppressed(p_enr.organization_id, v_channel, v_address) is not false then
      return 'consent_withdrawn';
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function app.sequence_stop_reason(public.sequences, public.sequence_enrollments) from public, anon, authenticated, service_role;

-- The waiting message of an enrollment is refused (a job a worker holds right now is left alone: its send check refuses it)
create or replace function app.sequence_cancel_jobs(p_org uuid, p_jobs uuid[]) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if coalesce(cardinality(p_jobs), 0) = 0 then
    return 0;
  end if;
  with taken as (
    select j.id from app.jobs j
     where j.id = any (p_jobs) and j.organization_id = p_org and j.kind = 'message.send' and j.status in ('queued', 'failed')
     order by j.id
       for update skip locked
  ), cancelled as (
    update app.jobs j set status = 'refused', lease_id = null, locked_until = null, finished_at = now(),
                          last_error = 'refused:sequence_stopped'
      from taken t
     where j.id = t.id
    returning 1
  )
  select count(*)::integer into v_count from cancelled;
  if v_count > 0 then
    insert into app.job_cancel_counts (organization_id, reason, pending)
    values (p_org, 'sequence_stopped', v_count)
    on conflict (organization_id, reason) do update set pending = app.job_cancel_counts.pending + excluded.pending;
  end if;
  return v_count;
end;
$$;
revoke all on function app.sequence_cancel_jobs(uuid, uuid[]) from public, anon, authenticated, service_role;

create or replace function app.sequence_stop(p_enr public.sequence_enrollments, p_reason text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  update public.sequence_enrollments e set status = 'stopped', stop_reason = p_reason, ended_at = now()
   where e.id = p_enr.id and e.status = 'active';
  perform app.sequence_cancel_jobs(p_enr.organization_id, p_enr.job_ids);
end;
$$;
revoke all on function app.sequence_stop(public.sequence_enrollments, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Status (owners and admins)
-- ----------------------------------------------------------------------------
create or replace function public.sequence_set_status(p_org uuid, p_sequence uuid, p_status text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_s public.sequences;
  v_problem text;
  v_enr public.sequence_enrollments;
  v_stopped integer := 0;
begin
  if p_org is null or p_sequence is null or not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('active', 'paused', 'archived') then
    raise exception 'unknown status' using errcode = '22023', hint = 'sequence:status';
  end if;
  select * into v_s from public.sequences s where s.organization_id = p_org and s.id = p_sequence for update;
  if v_s.id is null then
    raise exception 'sequence not found' using errcode = 'P0001', hint = 'sequence:not_found';
  end if;
  if v_s.status = 'archived' or v_s.status = p_status then
    raise exception 'the sequence cannot move so' using errcode = 'P0001', hint = 'sequence:status';
  end if;
  if p_status = 'active' then
    -- starting or resuming sends: a writable business with the key, every step sendable now
    if not app.can_write(p_org) then
      raise exception 'not permitted' using errcode = '42501';
    end if;
    if not coalesce(app.org_has_feature(p_org, 'campaigns'), false) then
      raise exception 'campaigns are not in the plan' using errcode = 'P0001', hint = 'feature:campaigns';
    end if;
    v_problem := app.sequence_steps_problem(p_org, v_s.steps, true);
    if v_problem is not null then
      raise exception 'the steps cannot be sent' using errcode = 'P0001', hint = 'sequence:steps', detail = v_problem;
    end if;
    update public.sequences s
       set status = 'active', activated_at = coalesce(s.activated_at, now()), activated_by = coalesce(s.activated_by, auth.uid()),
           updated_by = auth.uid()
     where s.id = p_sequence;
  elsif p_status = 'paused' then
    if v_s.status <> 'active' then
      raise exception 'only an active sequence is paused' using errcode = 'P0001', hint = 'sequence:status';
    end if;
    update public.sequences s set status = 'paused', updated_by = auth.uid() where s.id = p_sequence;
  else
    -- archiving ends every active enrollment and refuses its waiting message (also in a business that cannot write)
    update public.sequences s set status = 'archived', archived_at = now(), updated_by = auth.uid(),
                                  activated_at = coalesce(s.activated_at, now())
     where s.id = p_sequence;
    for v_enr in select * from public.sequence_enrollments e
                  where e.organization_id = p_org and e.sequence_id = p_sequence and e.status = 'active' for update loop
      perform app.sequence_stop(v_enr, 'archived');
      v_stopped := v_stopped + 1;
    end loop;
  end if;
  return jsonb_build_object('status', p_status, 'stopped', v_stopped);
end;
$$;
revoke all on function public.sequence_set_status(uuid, uuid, text) from public, anon;
grant execute on function public.sequence_set_status(uuid, uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- Enrolling (owners and admins; the app sends ids it found with the person's own session, at most 1,000 a call)
-- ----------------------------------------------------------------------------
create or replace function public.sequence_enroll(p_org uuid, p_sequence uuid, p_ids uuid[], p_segment uuid default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_s public.sequences;
  v_seg public.segments;
  v_id uuid;
  v_added integer := 0;
  v_skipped integer := 0;
  v_ok boolean;
  v_status uuid;
  v_total integer;
begin
  if p_org is null or p_sequence is null or not app.is_admin(p_org) or not app.can_write(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'campaigns'), false) then
    raise exception 'campaigns are not in the plan' using errcode = 'P0001', hint = 'feature:campaigns';
  end if;
  if coalesce(cardinality(p_ids), 0) > 1000 then
    raise exception 'at most 1,000 at a time' using errcode = '22023', hint = 'sequence:too_many';
  end if;
  select * into v_s from public.sequences s where s.organization_id = p_org and s.id = p_sequence for update;
  if v_s.id is null then
    raise exception 'sequence not found' using errcode = 'P0001', hint = 'sequence:not_found';
  end if;
  if v_s.status <> 'active' then
    raise exception 'the sequence is not active' using errcode = 'P0001', hint = 'sequence:not_active';
  end if;
  if p_segment is not null then
    select * into v_seg from public.segments g where g.organization_id = p_org and g.id = p_segment;
    if v_seg.id is null or v_seg.object_type <> v_s.object_type then
      raise exception 'the segment does not fit the sequence' using errcode = 'P0001', hint = 'sequence:segment';
    end if;
  end if;
  foreach v_id in array (select coalesce(array_agg(distinct x), '{}'::uuid[]) from unnest(coalesce(p_ids, '{}'::uuid[])) x) loop
    v_ok := false;
    v_status := null;
    if v_s.object_type = 'lead' then
      select true, l.status_id into v_ok, v_status from public.leads l
       where l.organization_id = p_org and l.id = v_id and l.deleted_at is null and l.converted_at is null
         and app.can_read_record(p_org, l.owner_id, l.team_id)
         and app.my_record_scope_ok(p_org, 'lead', 'view', l.owner_id, l.team_id, l.created_by, null);
    else
      select true into v_ok from public.contacts c
       where c.organization_id = p_org and c.id = v_id and c.deleted_at is null
         and app.can_read_record(p_org, c.owner_id, c.team_id)
         and app.my_record_scope_ok(p_org, 'contact', 'view', c.owner_id, c.team_id, c.created_by, null);
    end if;
    if coalesce(v_ok, false) and v_seg.id is not null then
      if v_seg.kind = 'static' then
        v_ok := exists (select 1 from public.segment_members m
                         where m.organization_id = p_org and m.segment_id = v_seg.id
                           and ((v_s.object_type = 'lead' and m.lead_id = v_id) or (v_s.object_type = 'contact' and m.contact_id = v_id)));
      else
        -- (971) א: cannot judge = not enrolled
        v_ok := coalesce(app.segment_filter_holds(p_org, v_seg.object_type, v_seg.filter, v_id, auth.uid(), now()), false);
      end if;
    end if;
    if not coalesce(v_ok, false) then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    if v_s.object_type = 'lead' then
      insert into public.sequence_enrollments (organization_id, sequence_id, lead_id, baseline_status_id, enrolled_by)
      values (p_org, p_sequence, v_id, v_status, auth.uid())
      on conflict (sequence_id, lead_id) where lead_id is not null and status = 'active' do nothing;
    else
      insert into public.sequence_enrollments (organization_id, sequence_id, contact_id, enrolled_by)
      values (p_org, p_sequence, v_id, auth.uid())
      on conflict (sequence_id, contact_id) where contact_id is not null and status = 'active' do nothing;
    end if;
    if found then
      v_added := v_added + 1;
    else
      v_skipped := v_skipped + 1;
    end if;
  end loop;
  select count(*)::integer into v_total from public.sequence_enrollments e
   where e.organization_id = p_org and e.sequence_id = p_sequence and e.status = 'active';
  if v_total > 10000 then
    raise exception 'at most 10,000 active enrollments' using errcode = 'P0001', hint = 'sequence:too_many_enrollments';
  end if;
  return jsonb_build_object('added', v_added, 'skipped', v_skipped, 'active', v_total);
end;
$$;
revoke all on function public.sequence_enroll(uuid, uuid, uuid[], uuid) from public, anon;
grant execute on function public.sequence_enroll(uuid, uuid, uuid[], uuid) to authenticated;

-- one enrollment stopped by hand (owners and admins; also in a business that cannot write: it sends nothing)
create or replace function public.sequence_unenroll(p_org uuid, p_enrollment uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_enr public.sequence_enrollments;
begin
  if p_org is null or p_enrollment is null or not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into v_enr from public.sequence_enrollments e where e.organization_id = p_org and e.id = p_enrollment for update;
  if v_enr.id is null then
    raise exception 'enrollment not found' using errcode = 'P0001', hint = 'sequence:not_found';
  end if;
  if v_enr.status <> 'active' then
    return jsonb_build_object('stopped', false);
  end if;
  perform app.sequence_stop(v_enr, 'manual');
  return jsonb_build_object('stopped', true);
end;
$$;
revoke all on function public.sequence_unenroll(uuid, uuid) from public, anon;
grant execute on function public.sequence_unenroll(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- One due enrollment: its steps in order until a wait or the end
-- ----------------------------------------------------------------------------
create or replace function app.sequence_step_one(p_seq public.sequences, p_enr public.sequence_enrollments) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_enr.organization_id;
  v_index integer := p_enr.step_index;
  v_count integer := jsonb_array_length(p_seq.steps);
  v_step jsonb;
  v_kind text;
  v_reason text;
  v_address text;
  v_payload jsonb;
  v_job uuid;
  v_jobs uuid[] := p_enr.job_ids;
  v_tpl public.whatsapp_cloud_templates;
  v_fields text[];
  v_vars text[];
  v_owner uuid;
  v_guard integer := 0;
begin
  v_reason := app.sequence_stop_reason(p_seq, p_enr);
  if v_reason is not null then
    perform app.sequence_stop(p_enr, v_reason);
    return v_reason;
  end if;
  while v_index < v_count loop
    v_guard := v_guard + 1;
    exit when v_guard > 20;
    v_step := p_seq.steps -> v_index;
    v_kind := v_step ->> 'kind';
    if v_kind = 'wait' then
      update public.sequence_enrollments e
         set step_index = v_index + 1, next_run_at = now() + make_interval(days => (v_step ->> 'days')::integer),
             job_ids = v_jobs
       where e.id = p_enr.id;
      return 'waiting';
    elsif v_kind = 'task' then
      if p_enr.lead_id is not null then
        select l.owner_id into v_owner from public.leads l where l.organization_id = v_org and l.id = p_enr.lead_id;
      else
        select c.owner_id into v_owner from public.contacts c where c.organization_id = v_org and c.id = p_enr.contact_id;
      end if;
      select m.user_id into v_owner from public.memberships m
       where m.organization_id = v_org and m.user_id = v_owner and m.status = 'active' and m.role <> 'viewer';
      insert into public.tasks (organization_id, title, task_type, due_at, owner_id, contact_id, lead_id)
      values (v_org, left(btrim(v_step ->> 'title'), 200), 'todo',
              now() + make_interval(days => (v_step ->> 'due_days')::integer), v_owner, p_enr.contact_id, p_enr.lead_id);
    else
      -- a message step: an address, a marketing consent of it now, the template sendable now
      v_address := app.campaign_recipient_address(v_org, v_kind, p_enr.lead_id, p_enr.contact_id);
      if v_address is null then
        perform app.sequence_stop(p_enr, 'no_address');
        return 'no_address';
      end if;
      if not app.campaign_consent_ok(v_org, v_kind, v_address) then
        perform app.sequence_stop(p_enr, 'consent');
        return 'consent';
      end if;
      if v_kind = 'whatsapp' then
        select coalesce(array_agg(f order by n), '{}'::text[]) into v_fields
          from jsonb_array_elements_text(coalesce(v_step -> 'fields', '[]'::jsonb)) with ordinality x(f, n);
        if not coalesce(app.org_has_feature(v_org, 'whatsapp_inbox'), false) or app.whatsapp_send_connection(v_org) is null
           or not exists (select 1 from app.whatsapp_balances b
                           where b.organization_id = v_org and b.loaded_at is not null and b.cleared_at is null) then
          perform app.sequence_stop(p_enr, 'whatsapp_unavailable');
          return 'whatsapp_unavailable';
        end if;
        if app.campaign_template_problem(v_org, 'whatsapp', null, (v_step ->> 'template_id')::uuid,
                                         nullif(v_fields, '{}'::text[]), true) is not null then
          perform app.sequence_stop(p_enr, 'template');
          return 'template';
        end if;
        select * into v_tpl from public.whatsapp_cloud_templates t
         where t.organization_id = v_org and t.id = (v_step ->> 'template_id')::uuid;
        v_vars := app.whatsapp_automation_field_values(v_org, p_enr.contact_id, p_enr.lead_id, null, v_tpl.variables,
                                                       case when v_tpl.variables > 0 then v_fields end, v_tpl.language);
        if v_vars is null then
          perform app.sequence_stop(p_enr, 'variables');
          return 'variables';
        end if;
        v_payload := jsonb_build_object('channel', 'whatsapp', 'message_type', 'marketing', 'sequence_id', p_seq.id,
                                        'sequence_enrollment_id', p_enr.id, 'sequence_step', v_index);
      else
        if app.campaign_template_problem(v_org, v_kind, (v_step ->> 'template_id')::uuid, null, null, true) is not null then
          perform app.sequence_stop(p_enr, 'template');
          return 'template';
        end if;
        v_payload := jsonb_build_object('channel', v_kind, 'message_type', 'marketing', 'template_id', v_step ->> 'template_id',
                                        'sequence_id', p_seq.id, 'sequence_enrollment_id', p_enr.id, 'sequence_step', v_index);
      end if;
      v_payload := v_payload || case when p_enr.lead_id is not null then jsonb_build_object('lead_id', p_enr.lead_id)
                                     else jsonb_build_object('contact_id', p_enr.contact_id) end;
      v_job := app.enqueue_job(v_org, 'message.send', v_payload, null);
      if v_kind = 'whatsapp' then
        insert into app.whatsapp_sends (job_id, organization_id, lead_id, contact_id, kind, template_id, variables, category, automatic)
        values (v_job, v_org, p_enr.lead_id, p_enr.contact_id, 'template', v_tpl.id, v_vars, v_tpl.category, 'sequence');
      end if;
      v_jobs := v_jobs || v_job;
      -- kept at once, so a stop later in this same run refuses it
      update public.sequence_enrollments e set job_ids = v_jobs where e.id = p_enr.id;
      p_enr.job_ids := v_jobs;
    end if;
    v_index := v_index + 1;
  end loop;
  update public.sequence_enrollments e
     set step_index = least(v_index, 20), job_ids = v_jobs,
         status = case when v_index >= v_count then 'completed' else e.status end,
         ended_at = case when v_index >= v_count then now() else e.ended_at end,
         next_run_at = now()
   where e.id = p_enr.id;
  return case when v_index >= v_count then 'completed' else 'more' end;
end;
$$;
revoke all on function app.sequence_step_one(public.sequences, public.sequence_enrollments) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The runner
-- ----------------------------------------------------------------------------
create or replace function app.sequence_run_max() returns integer
language sql stable
set search_path = ''
as $$ select least(2000, coalesce(nullif(current_setting('app.sequence_run_max', true), '')::integer, 2000)) $$;
revoke all on function app.sequence_run_max() from public, anon, authenticated, service_role;

create or replace function app.sequence_business_max() returns integer
language sql stable
set search_path = ''
as $$ select least(200, coalesce(nullif(current_setting('app.sequence_business_max', true), '')::integer, 200)) $$;
revoke all on function app.sequence_business_max() from public, anon, authenticated, service_role;

create or replace function app.run_sequences(p_budget_ms integer default 20000) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_deadline timestamptz := clock_timestamp() + make_interval(secs => greatest(coalesce(p_budget_ms, 20000), 0) / 1000.0);
  v_max integer := app.sequence_run_max();
  v_per integer := app.sequence_business_max();
  v_total integer := 0;
  v_org uuid;
  v_taken integer;
  v_enr public.sequence_enrollments;
  v_seq public.sequences;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('sequences:sweep', 0)) then
    return 0;
  end if;
  for v_org in
    select distinct e.organization_id from public.sequence_enrollments e
     where e.status = 'active' and e.next_run_at <= now()
     order by 1
  loop
    exit when v_total >= v_max or clock_timestamp() > v_deadline;
    -- the business waits (nothing is skipped) while it cannot write, lost the key or its sending is paused
    continue when not coalesce(app.org_writable(v_org), false)
              or not coalesce(app.org_has_feature(v_org, 'campaigns'), false)
              or coalesce(app.customer_sending_paused(v_org), true);
    v_taken := 0;
    for v_enr in
      select e.* from public.sequence_enrollments e
        join public.sequences s on s.organization_id = e.organization_id and s.id = e.sequence_id and s.status = 'active'
       where e.organization_id = v_org and e.status = 'active' and e.next_run_at <= now()
       order by e.next_run_at, e.id
       limit least(v_per, v_max - v_total)
         for update of e skip locked
    loop
      exit when clock_timestamp() > v_deadline;
      select * into v_seq from public.sequences s where s.organization_id = v_org and s.id = v_enr.sequence_id;
      begin
        perform app.sequence_step_one(v_seq, v_enr);
      exception
        when sqlstate '40P01' or sqlstate '40001' or sqlstate '55P03' then
          raise;
        when others then
          raise warning 'sequence enrollment % not run: %', v_enr.id, sqlstate;
          perform app.sequence_stop(v_enr, 'error');
      end;
      v_taken := v_taken + 1;
    end loop;
    v_total := v_total + v_taken;
  end loop;
  return v_total;
end;
$$;
revoke all on function app.run_sequences(integer) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    -- every 5 minutes off the shared quarter hours and off crm-campaigns (test 438)
    perform cron.schedule('crm-sequences', '3-59/5 * * * *', 'select app.run_sequences(20000);');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The sequence's own refusal at send time (null = may go on to the queue's checks)
-- ----------------------------------------------------------------------------
create or replace function app.sequence_job_refusal(p_job app.jobs) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_s public.sequences;
  v_e public.sequence_enrollments;
  v_step jsonb;
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if not (p_job.payload ? 'sequence_enrollment_id') then
    return null;
  end if;
  if coalesce(p_job.payload ->> 'sequence_id', '') !~ v_uuid or coalesce(p_job.payload ->> 'sequence_enrollment_id', '') !~ v_uuid
     or coalesce(p_job.payload ->> 'sequence_step', '') !~ '^[0-9]{1,2}$' then
    return 'sequence_gone';
  end if;
  select * into v_s from public.sequences s
   where s.organization_id = p_job.organization_id and s.id = (p_job.payload ->> 'sequence_id')::uuid;
  if v_s.id is null or v_s.status = 'archived' then
    return 'sequence_stopped';
  end if;
  if not coalesce(app.org_has_feature(p_job.organization_id, 'campaigns'), false) then
    return 'feature_off';
  end if;
  select * into v_e from public.sequence_enrollments e
   where e.organization_id = p_job.organization_id and e.id = (p_job.payload ->> 'sequence_enrollment_id')::uuid;
  if v_e.id is null or v_e.sequence_id <> v_s.id or v_e.status = 'stopped'
     or not (p_job.id = any (v_e.job_ids))
     or v_e.lead_id::text is distinct from (p_job.payload ->> 'lead_id')
     or v_e.contact_id::text is distinct from (p_job.payload ->> 'contact_id') then
    return 'sequence_stopped';
  end if;
  v_step := v_s.steps -> ((p_job.payload ->> 'sequence_step')::integer);
  if v_step is null or (v_step ->> 'kind') is distinct from (p_job.payload ->> 'channel')
     or ((v_step ->> 'kind') in ('email', 'sms') and (v_step ->> 'template_id') is distinct from (p_job.payload ->> 'template_id')) then
    return 'sequence_changed';
  end if;
  if app.sequence_stop_reason(v_s, v_e) is not null then
    return 'sequence_stopped';
  end if;
  return null;
end;
$$;
revoke all on function app.sequence_job_refusal(app.jobs) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The campaign rate's move of waiting messages: 021761's body, a sequence's messages too (they share the half rate)
-- ----------------------------------------------------------------------------
create or replace function app.campaign_rate_wait(p_org uuid, p_except uuid, p_channel text, p_until timestamptz) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_resumed timestamptz;
  v_released timestamptz;
  v_moved integer;
begin
  -- app.message_move_waiting's exclusions (021707): a finished pause or platform hold of more than 24 hours covers the jobs
  -- that waited through it (app.job_waited_through, the send check's rule); moving such a job would strip its evidence
  select p.resumed_at into v_resumed
    from public.org_sending_pauses p
   where p.organization_id = p_org and not p.paused and p.paused_at is not null and p.resumed_at is not null
     and p.resumed_at - p.paused_at > interval '24 hours';
  select h.released_at into v_released
    from app.platform_sending_holds h
   where h.organization_id = p_org and not h.held and h.held_at is not null and h.released_at is not null
     and h.released_at - h.held_at > interval '24 hours';
  with picked as (
    select j.id from app.jobs j
     where j.organization_id = p_org and j.next_run_at <= now() and j.id <> p_except
       and j.kind = 'message.send' and j.status in ('queued', 'failed')
       and (j.payload ? 'campaign_id' or j.payload ? 'sequence_enrollment_id') and (j.payload ->> 'channel') = p_channel
       and j.pause_due_at is null and j.cap_wait is null
       and j.last_error is distinct from 'waiting:sending_paused'
       and (v_resumed is null or not app.job_waited_through(j.created_at, j.pause_due_at, j.next_run_at, j.last_error, v_resumed))
       and (v_released is null or not app.job_waited_through(j.created_at, j.pause_due_at, j.next_run_at, j.last_error, v_released))
     order by j.id
     limit 500
     for update skip locked
  )
  update app.jobs j set next_run_at = p_until, last_error = 'waiting:campaign_rate'
    from picked where j.id = picked.id;
  get diagnostics v_moved = row_count;
  return v_moved;
end;
$$;
revoke all on function app.campaign_rate_wait(uuid, uuid, text, timestamptz) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The queue payload: 021781's body plus the sequence's three keys
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.job_payload_ok(p_kind text, p_payload jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case
    when p_payload is null or jsonb_typeof(p_payload) <> 'object' then false
    when p_kind = 'message.send' then
      coalesce(
        (select bool_and(k in ('channel', 'lead_id', 'contact_id', 'event_at', 'message_type', 'template_id', 'punch_card_id',
                               'meeting_id', 'deal_id', 'file_ids', 'library_file_ids',
                               'reply_to_user_id', 'sent_by_user_id', 'automation_id', 'pressed_by_user_id',
                               'sender_check_id', 'signature_document_id', 'form_submission_id',
                               'collection_document_id', 'review_request_id', 'quote_id', 'document_id',
                               'recurring_charge_id', 'consent_confirmation_id', 'campaign_id', 'campaign_recipient_id',
                               'booking_deposit_id', 'nps_request_id',
                               'sequence_id', 'sequence_enrollment_id', 'sequence_step'))
           from jsonb_object_keys(p_payload) k), false)
      and jsonb_typeof(p_payload -> 'channel') = 'string'
      and (p_payload ->> 'channel') in ('email', 'sms', 'whatsapp')
      -- SMS-01b (owner (211) א): the code that verifies the business's sender number goes to the business's own phone, named by
      -- its check row (public.sms_sender_verify_start), never to a lead or a contact: sms, verification_code, nothing a record carries
      and (case when p_payload ? 'sender_check_id' then
             not (p_payload ? 'lead_id') and not (p_payload ? 'contact_id')
             and jsonb_typeof(p_payload -> 'sender_check_id') = 'string'
             and (p_payload ->> 'sender_check_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             and (p_payload ->> 'channel') = 'sms' and (p_payload ->> 'message_type') is not distinct from 'verification_code'
             and not (p_payload ?| array['template_id', 'punch_card_id', 'meeting_id', 'deal_id', 'event_at', 'sent_by_user_id',
                                         'automation_id', 'pressed_by_user_id', 'signature_document_id',
                                         'collection_document_id'])
           else
             -- review (7): on sms a verification code is only a sender check's
             ((p_payload ->> 'channel') <> 'sms' or (p_payload ->> 'message_type') is distinct from 'verification_code')
             and ((p_payload ? 'lead_id') <> (p_payload ? 'contact_id'))
             and jsonb_typeof(coalesce(p_payload -> 'lead_id', p_payload -> 'contact_id')) = 'string'
             and coalesce(p_payload ->> 'lead_id', p_payload ->> 'contact_id')
                 ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           end)
      -- CNS-07: the message's type, from the closed list (enqueue_job requires it; a job queued before 021147 has none and is
      -- judged as marketing)
      and (not (p_payload ? 'message_type')
           or (jsonb_typeof(p_payload -> 'message_type') = 'string'
               and (p_payload ->> 'message_type') = any (app.message_types())))
      -- MSG-02 (103): the template the message is made from, so a refusal names it
      and (not (p_payload ? 'template_id')
           or (jsonb_typeof(p_payload -> 'template_id') = 'string'
               and (p_payload ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- PKG-03: the punch card a punch_card_notice is about (the sender fills its name, entries and date)
      and (not (p_payload ? 'punch_card_id')
           or (jsonb_typeof(p_payload -> 'punch_card_id') = 'string'
               and (p_payload ->> 'punch_card_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- CAL-12: the meeting a meeting_reminder is about (the sender re-reads it and fills its date, time and location)
      and (not (p_payload ? 'meeting_id')
           or (jsonb_typeof(p_payload -> 'meeting_id') = 'string'
               and (p_payload ->> 'meeting_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- SGN-03 (owner (249) א): the document for signature a requested_document reminder is about (the sender re-reads it)
      and (not (p_payload ? 'signature_document_id')
           or (jsonb_typeof(p_payload -> 'signature_document_id') = 'string'
               and (p_payload ->> 'signature_document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'))
      -- COL-07: the debt document a collection reminder to the customer is about (the sender re-reads it); collection only,
      -- on a contact, by SMS or email
      and (not (p_payload ? 'collection_document_id')
           or (jsonb_typeof(p_payload -> 'collection_document_id') = 'string'
               and (p_payload ->> 'collection_document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'collection'
               and p_payload ? 'contact_id'
               -- (821) א: by WhatsApp too, through the business's approved collection template
               and (p_payload ->> 'channel') in ('email', 'sms', 'whatsapp')))
      -- SPD-04 (owner (80) א): the form submission an instant reply answers (the sender re-reads the address typed there)
      and (not (p_payload ? 'form_submission_id')
           or (jsonb_typeof(p_payload -> 'form_submission_id') = 'string'
               and (p_payload ->> 'form_submission_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'instant_reply'
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id'])))
      -- RET-02: the review request a message is (the sender re-reads it and the business's settings); review_request only, on a
      -- contact or (owner (309) ב) a lead, by SMS or email, with no files, reply-to person, sender or rule
      and (not (p_payload ? 'review_request_id')
           or (jsonb_typeof(p_payload -> 'review_request_id') = 'string'
               and (p_payload ->> 'review_request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'review_request'
               and (p_payload ? 'contact_id' or p_payload ? 'lead_id')
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id'])))
      -- QUO-18: the quote a requested_document is (the sender re-reads it and mints its link); to a contact, by email or SMS,
      -- with no files, rule, button, sender check or other subject
      and (not (p_payload ? 'quote_id')
           or (jsonb_typeof(p_payload -> 'quote_id') = 'string'
               and (p_payload ->> 'quote_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'
               and p_payload ? 'contact_id'
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'automation_id', 'pressed_by_user_id',
                                           'sender_check_id', 'signature_document_id', 'collection_document_id',
                                           'form_submission_id', 'review_request_id', 'punch_card_id', 'meeting_id'])))
      -- DOC-15 part 3: the accounting document a requested_document is (the email composer re-reads it and mints its link);
      -- to a contact, by email (or, automatically, by SMS: owner (453) ב), with no files, rule, button, deal, event time,
      -- sender check or other subject
      and (not (p_payload ? 'document_id')
           or (jsonb_typeof(p_payload -> 'document_id') = 'string'
               and (p_payload ->> 'document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'
               and p_payload ? 'contact_id'
               -- owner (453) ב: by email, or by SMS (automatic only: no person sends a document's SMS)
               and ((p_payload ->> 'channel') = 'email'
                    or ((p_payload ->> 'channel') = 'sms' and not (p_payload ? 'reply_to_user_id')))
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'automation_id', 'pressed_by_user_id',
                                           'sent_by_user_id', 'sender_check_id', 'signature_document_id', 'collection_document_id',
                                           'form_submission_id', 'review_request_id', 'punch_card_id', 'meeting_id', 'quote_id',
                                           'event_at'])))
      -- SUB-08, owner (789) ב: the failed automatic charge a card-update notice to the customer is about (the sender re-reads it
      -- and fills the provider's stored page); collection only, to a contact, by email or SMS, with no files, rule, button, deal,
      -- sender check or other subject
      and (not (p_payload ? 'recurring_charge_id')
           or (jsonb_typeof(p_payload -> 'recurring_charge_id') = 'string'
               and (p_payload ->> 'recurring_charge_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'collection'
               and p_payload ? 'contact_id'
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id', 'signature_document_id',
                                           'collection_document_id', 'form_submission_id', 'review_request_id', 'punch_card_id',
                                           'meeting_id', 'quote_id', 'document_id'])))
      -- CAP-07 double opt-in: the confirmation an awaiting consent's message is (the composers re-read it and mint the CNS-10
      -- link); type consent_confirm only and always with it (owner (888) ב), to the record that ticked the box, by email or SMS,
      -- with no files, rule, button, person, deal, sender check or other subject
      and (not (p_payload ? 'consent_confirmation_id')
           or (jsonb_typeof(p_payload -> 'consent_confirmation_id') = 'string'
               and (p_payload ->> 'consent_confirmation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'consent_confirm'
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id', 'signature_document_id',
                                           'collection_document_id', 'form_submission_id', 'review_request_id', 'punch_card_id',
                                           'meeting_id', 'quote_id', 'document_id', 'recurring_charge_id'])))
      and ((p_payload ->> 'message_type') is distinct from 'consent_confirm' or p_payload ? 'consent_confirmation_id')
      -- CAL-16 follow-up (owner (960) ב): the unpaid deposit a reminder is about (the composers re-read its hold row, the meeting
      -- and the link); type booking_deposit only and always with it, to the meeting's own lead or contact, by email or SMS, with
      -- no files, person, rule, button, deal, sender check or other subject
      and (not (p_payload ? 'booking_deposit_id')
           or (jsonb_typeof(p_payload -> 'booking_deposit_id') = 'string'
               and (p_payload ->> 'booking_deposit_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'booking_deposit'
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id', 'signature_document_id',
                                           'collection_document_id', 'form_submission_id', 'review_request_id', 'punch_card_id',
                                           'meeting_id', 'quote_id', 'document_id', 'recurring_charge_id', 'consent_confirmation_id',
                                           'campaign_id', 'campaign_recipient_id'])))
      and ((p_payload ->> 'message_type') is distinct from 'booking_deposit' or p_payload ? 'booking_deposit_id')
      -- RET-03 follow-up (owner (977) א): the NPS survey a message is (the composers re-read its request row and mint the link);
      -- type nps_survey only and always with it, to the request's contact, by email or SMS, with no files, person, rule, button,
      -- deal, sender check or other subject
      and (not (p_payload ? 'nps_request_id')
           or (jsonb_typeof(p_payload -> 'nps_request_id') = 'string'
               and (p_payload ->> 'nps_request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'nps_survey'
               and p_payload ? 'contact_id'
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id', 'signature_document_id',
                                           'collection_document_id', 'form_submission_id', 'review_request_id', 'punch_card_id',
                                           'meeting_id', 'quote_id', 'document_id', 'recurring_charge_id', 'consent_confirmation_id',
                                           'campaign_id', 'campaign_recipient_id', 'booking_deposit_id'])))
      and ((p_payload ->> 'message_type') is distinct from 'nps_survey' or p_payload ? 'nps_request_id')
      -- CMP-02: a campaign's message names its campaign and its recipient row, both or neither (the send check re-reads both,
      -- app.campaign_job_refusal); marketing only, to the recipient's own lead or contact, with no files, person, rule,
      -- button, deal, event time, sender check or other subject
      and ((p_payload ? 'campaign_id') = (p_payload ? 'campaign_recipient_id'))
      and (not (p_payload ? 'campaign_id')
           or (jsonb_typeof(p_payload -> 'campaign_id') = 'string'
               and (p_payload ->> 'campaign_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and jsonb_typeof(p_payload -> 'campaign_recipient_id') = 'string'
               and (p_payload ->> 'campaign_recipient_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'marketing'
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id', 'signature_document_id',
                                           'collection_document_id', 'form_submission_id', 'review_request_id', 'punch_card_id',
                                           'meeting_id', 'quote_id', 'document_id', 'recurring_charge_id', 'consent_confirmation_id',
                                           'event_at'])))
      -- CMP-04: a sequence's message names its sequence, its enrollment and the step, all or none (the send check re-reads
      -- them, app.sequence_job_refusal); marketing only, never with a campaign's ids or any other subject
      and ((p_payload ? 'sequence_id') = (p_payload ? 'sequence_enrollment_id'))
      and ((p_payload ? 'sequence_id') = (p_payload ? 'sequence_step'))
      and (not (p_payload ? 'sequence_id')
           or (jsonb_typeof(p_payload -> 'sequence_id') = 'string'
               and (p_payload ->> 'sequence_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and jsonb_typeof(p_payload -> 'sequence_enrollment_id') = 'string'
               and (p_payload ->> 'sequence_enrollment_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and jsonb_typeof(p_payload -> 'sequence_step') = 'number'
               and (p_payload ->> 'sequence_step') ~ '^[0-9]{1,2}$' and (p_payload ->> 'sequence_step')::integer < 20
               and (p_payload ->> 'message_type') is not distinct from 'marketing'
               and not (p_payload ?| array['campaign_id', 'campaign_recipient_id', 'deal_id', 'file_ids', 'library_file_ids',
                                           'reply_to_user_id', 'sent_by_user_id', 'automation_id', 'pressed_by_user_id',
                                           'sender_check_id', 'signature_document_id', 'collection_document_id',
                                           'form_submission_id', 'review_request_id', 'punch_card_id', 'meeting_id', 'quote_id',
                                           'document_id', 'recurring_charge_id', 'consent_confirmation_id', 'event_at',
                                           'booking_deposit_id', 'nps_request_id'])))
      and (not (p_payload ? 'event_at')
           or (jsonb_typeof(p_payload -> 'event_at') = 'string'
               and (p_payload ->> 'event_at')
                   ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$'))
      -- EML-02: an email from a record's card: the deal it was sent from (with the deal's contact as the record), the record
      -- files attached and the person who sent it (the reply-to address), ids only and email only
      -- SMS-02: deal_id also on an SMS from a deal's card or a deal rule
      and (not (p_payload ? 'deal_id')
           or (jsonb_typeof(p_payload -> 'deal_id') = 'string'
               and (p_payload ->> 'deal_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and p_payload ? 'contact_id'))
      and (not (p_payload ? 'reply_to_user_id')
           or (jsonb_typeof(p_payload -> 'reply_to_user_id') = 'string'
               and (p_payload ->> 'reply_to_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and (not (p_payload ? 'file_ids')
           or (jsonb_typeof(p_payload -> 'file_ids') = 'array'
               and jsonb_array_length(p_payload -> 'file_ids') between 1 and 5
               and coalesce((select bool_and(jsonb_typeof(f) = 'string'
                                             and (f #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                               from jsonb_array_elements(p_payload -> 'file_ids') f), false)
               and (select count(distinct f #>> '{}') from jsonb_array_elements(p_payload -> 'file_ids') f)
                   = jsonb_array_length(p_payload -> 'file_ids')))
      and (not (p_payload ? 'library_file_ids')
           or (jsonb_typeof(p_payload -> 'library_file_ids') = 'array'
               and jsonb_array_length(p_payload -> 'library_file_ids') between 1 and 5
               and coalesce((select bool_and(jsonb_typeof(f) = 'string'
                                             and (f #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                               from jsonb_array_elements(p_payload -> 'library_file_ids') f), false)
               and (select count(distinct f #>> '{}') from jsonb_array_elements(p_payload -> 'library_file_ids') f)
                   = jsonb_array_length(p_payload -> 'library_file_ids')))
      -- the two kinds together: at most 5 files on one email
      and (case when jsonb_typeof(p_payload -> 'file_ids') = 'array' then jsonb_array_length(p_payload -> 'file_ids') else 0 end
           + case when jsonb_typeof(p_payload -> 'library_file_ids') = 'array' then jsonb_array_length(p_payload -> 'library_file_ids') else 0 end) <= 5
      and ((not (p_payload ? 'file_ids') and not (p_payload ? 'library_file_ids') and not (p_payload ? 'reply_to_user_id'))
           or (p_payload ->> 'channel') = 'email')
      -- WA-03 outbound: a person's WhatsApp from a deal's card names the deal too
      and (not (p_payload ? 'deal_id') or (p_payload ->> 'channel') in ('email', 'sms', 'whatsapp'))
      -- SMS-02: the person who sent an SMS from a card, or the rule that queued it; sms only, never both
      and (not (p_payload ? 'sent_by_user_id')
           or (jsonb_typeof(p_payload -> 'sent_by_user_id') = 'string'
               and (p_payload ->> 'sent_by_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and (not (p_payload ? 'automation_id')
           or (jsonb_typeof(p_payload -> 'automation_id') = 'string'
               and (p_payload ->> 'automation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and not ((p_payload ? 'sent_by_user_id') and (p_payload ? 'automation_id'))
      -- review (7): the person who pressed a button rule's SMS (counted in their hourly cap); only with automation_id
      and (not (p_payload ? 'pressed_by_user_id')
           or ((p_payload ? 'automation_id') and jsonb_typeof(p_payload -> 'pressed_by_user_id') = 'string'
               and (p_payload ->> 'pressed_by_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- AUT-08: sent_by_user_id stays sms only; automation_id (and so pressed_by_user_id) on sms and email
      -- WA-03 outbound (owner (761) א): sent_by_user_id also names the person who sent a WhatsApp from a card
      and (not (p_payload ? 'sent_by_user_id') or (p_payload ->> 'channel') in ('sms', 'whatsapp'))
      -- (821) א: an automation's WhatsApp step too
      and (not (p_payload ? 'automation_id') or (p_payload ->> 'channel') in ('sms', 'email', 'whatsapp'))
      -- AUT-08: an automation's email has no reply-to person and no attachments
      and not ((p_payload ? 'automation_id') and (p_payload ?| array['reply_to_user_id', 'file_ids', 'library_file_ids']))
    -- IMP-04 (owner (155) א): the order and the person who made it, nothing else
    -- (never null: a missing key is false, not unknown, so the check constraint and enqueue_job refuse it)
    when p_kind in ('import.run', 'export.run') then
      coalesce(
        coalesce((select bool_and(k in ('request_id', 'user_id')) from jsonb_object_keys(p_payload) k), false)
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- USR-11 / WAB-03 (owner (267) א): the person, the business, the kind of summary and the business day, nothing else
    when p_kind = 'digest.send' then
      coalesce(
        coalesce((select bool_and(k in ('user_id', 'organization_id', 'digest_kind', 'day')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 4
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'organization_id') = 'string'
        and jsonb_typeof(p_payload -> 'digest_kind') = 'string'
        and jsonb_typeof(p_payload -> 'day') = 'string'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'organization_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'digest_kind') in ('manager', 'personal')
        and (p_payload ->> 'day') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',
        false)
    -- RPT-03 (owner (386) א): the schedule, the recipient and the business day, nothing else
    when p_kind = 'report.send' then
      coalesce(
        coalesce((select bool_and(k in ('schedule_id', 'user_id', 'day')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'schedule_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'day') = 'string'
        and (p_payload ->> 'schedule_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'day') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',
        false)
    -- USR-09 (owner (387) א): the invitation and the person who asked to send it, nothing else (never the token)
    when p_kind = 'invite.send' then
      coalesce(
        coalesce((select bool_and(k in ('invitation_id', 'requested_by')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 2
        and jsonb_typeof(p_payload -> 'invitation_id') = 'string'
        and jsonb_typeof(p_payload -> 'requested_by') = 'string'
        and (p_payload ->> 'invitation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'requested_by') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- DOC-07 (owner (398) א): the issue request's id, nothing else (the request itself stays in its own table)
    when p_kind = 'invoice.issue' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LNK-02 (owner (394) א): the payment link's id, nothing else (the link itself stays in its own table)
    when p_kind = 'payment_link.create' then
      coalesce(
        coalesce((select bool_and(k = 'link_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'link_id') = 'string'
        and (p_payload ->> 'link_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LNK-07 (owner (394) א): the refund request's id, nothing else (the request stays in its own table)
    when p_kind = 'payment_link.refund' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- WEB-05 (owner (418) ב): the business, its owner and which service email, nothing else (never an address or a text)
    when p_kind = 'signup.send' then
      coalesce(
        coalesce((select bool_and(k in ('organization_id', 'user_id', 'kind')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'organization_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'kind') = 'string'
        and (p_payload ->> 'organization_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'kind') in ('welcome', 'trial_ending'),
        false)
    -- BIL-04 (owner (419) א, (461) ב): one billing request (a charge, then its invoice), nothing else
    when p_kind = 'billing.charge' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- DOC-11 / DOC-12 (owner (270) (2) א): one pull of the provider's documents (its row id)
    when p_kind in ('documents.pull', 'documents.import') then
      coalesce(
        coalesce((select bool_and(k = 'pull_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'pull_id') = 'string'
        and (p_payload ->> 'pull_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LND-13 (owner (491) א): one row of the landing page's notify-me list (its id), nothing else (never the address)
    when p_kind = 'waitlist.send' then
      coalesce(
        coalesce((select bool_and(k = 'waitlist_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'waitlist_id') = 'string'
        and (p_payload ->> 'waitlist_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- BIL-09 (owner (511) א): the failed billing request, the owner it goes to and which text, nothing else
    when p_kind = 'billing.notice' then
      coalesce(
        coalesce((select bool_and(k in ('request_id', 'user_id', 'kind')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'kind') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'kind') in ('charge_failed', 'renewal_failed', 'renewal_final'),
        false)
    -- FLD-12 (owner (542) ב): the record type to refresh, nothing else (the business is the job's own)
    when p_kind = 'computed.refresh' then
      coalesce(
        coalesce((select bool_and(k = 'object_type') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'object_type') = 'string'
        and (p_payload ->> 'object_type') in ('lead', 'contact', 'company', 'deal'),
        false)
    -- FLD-12 (owner (540) ב): the numbering run's id, nothing else (the run itself stays in its own table)
    when p_kind = 'computed.number' then
      coalesce(
        coalesce((select bool_and(k = 'numbering_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'numbering_id') = 'string'
        and (p_payload ->> 'numbering_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- API-04 (owner (636) א): one delivery of an outgoing webhook (its row id), nothing else (never the URL or the body)
    when p_kind = 'webhook.deliver' then
      coalesce(
        coalesce((select bool_and(k = 'delivery_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'delivery_id') = 'string'
        and (p_payload ->> 'delivery_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- AUT-14 (owner (707) א): the rule, the run, the step (md5 of its JSON), the record type and the record, nothing else
    when p_kind = 'ai.step' then
      coalesce(
        coalesce((select bool_and(k in ('automation_id', 'run_id', 'step_key', 'entity_type', 'record_id'))
                    from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 5
        and jsonb_typeof(p_payload -> 'automation_id') = 'string'
        and jsonb_typeof(p_payload -> 'run_id') = 'string'
        and jsonb_typeof(p_payload -> 'step_key') = 'string'
        and jsonb_typeof(p_payload -> 'entity_type') = 'string'
        and jsonb_typeof(p_payload -> 'record_id') = 'string'
        and (p_payload ->> 'automation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'run_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'step_key') ~ '^[0-9a-f]{32}$'
        and (p_payload ->> 'entity_type') in ('lead', 'contact', 'deal')
        and (p_payload ->> 'record_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- WA-05 (owner (769) א): one inbound media item to download (its media row's id), nothing else
    when p_kind = 'whatsapp.media' then
      coalesce(
        coalesce((select bool_and(k = 'media_row_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'media_row_id') = 'string'
        and (p_payload ->> 'media_row_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- ADS-02 .. ADS-05 (owner (781) א): one conversion event to an ad platform (its row id), nothing else
    when p_kind = 'ads.event' then
      coalesce(
        coalesce((select bool_and(k = 'event_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'event_id') = 'string'
        and (p_payload ->> 'event_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- ADS-04 (owner (781) א): one day's spend pull of an ad account (its pull row id), nothing else
    when p_kind = 'ads.spend' then
      coalesce(
        coalesce((select bool_and(k = 'pull_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'pull_id') = 'string'
        and (p_payload ->> 'pull_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- SUB-06 / SUB-07 (owner (780) א): one automatic charge of a recurring billing cycle (its charge row's id), or one hosted
    -- card page a person asked for (its setup request's id); exactly one of the two, nothing else
    when p_kind = 'recurring.charge' then
      coalesce(
        (select count(*) from jsonb_object_keys(p_payload)) = 1
        and ((jsonb_typeof(p_payload -> 'charge_id') = 'string'
              and (p_payload ->> 'charge_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
             or (jsonb_typeof(p_payload -> 'setup_id') = 'string'
                 and (p_payload ->> 'setup_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')),
        false)
    -- owner (783) א: a customer's stored reply (its public.messages id) and the person it is forwarded to, nothing else;
    -- owners (806) א, (807) ב: or the forward row's id and the person, exactly one of the two ids
    when p_kind = 'email.forward' then
      coalesce(
        (select count(*) from jsonb_object_keys(p_payload)) = 2
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and ((jsonb_typeof(p_payload -> 'message_id') = 'string'
              and (p_payload ->> 'message_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
             or (jsonb_typeof(p_payload -> 'forward_id') = 'string'
                 and (p_payload ->> 'forward_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')),
        false)
    -- CHN-03 (owner (829) ב): the accountant grant and the owner who invited, nothing else
    when p_kind = 'accountant.invite' then
      coalesce(
        coalesce((select bool_and(k in ('access_id', 'requested_by')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 2
        and jsonb_typeof(p_payload -> 'access_id') = 'string'
        and jsonb_typeof(p_payload -> 'requested_by') = 'string'
        and (p_payload ->> 'access_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'requested_by') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- USR-02, owner (823) ב: one notification (its id) and the person it is emailed to, nothing else
    when p_kind = 'notify.email' then
      coalesce(
        (select count(*) from jsonb_object_keys(p_payload)) = 2
        and jsonb_typeof(p_payload -> 'notification_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and (p_payload ->> 'notification_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- GAP-07, owner (825) א: one external calendar (its id), nothing else
    when p_kind = 'calendar.pull' then
      coalesce(
        (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'calendar_id') = 'string'
        and (p_payload ->> 'calendar_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    else false
  end
$function$;
revoke all on function app.job_payload_ok(text, jsonb) from public, anon, authenticated;


-- ----------------------------------------------------------------------------
-- The send check: 021761's body plus the sequence's refusal and its share of the campaign's half rate
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.job_message_may_send(p_job uuid, p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_job app.jobs%rowtype;
  v_channel text;
  v_type text;
  v_record uuid;
  v_found boolean := false;
  v_email text;
  v_phone text;
  v_address text;
  v_suppressed boolean;
  v_blocked boolean;
  v_reason text;
  v_event_at timestamptz;
  v_paused_at timestamptz;
  v_pause public.org_sending_pauses%rowtype;
  v_platform_hold app.platform_sending_holds%rowtype;
  v_waited_long boolean := false;
  v_open timestamptz;
  v_minute timestamptz;
  v_rate app.message_send_rate%rowtype;
  v_zone text;
  v_today date;
  v_marketing boolean;
  v_used_month integer;
  v_used_day integer;
  v_cap integer;
  v_cap_business integer;
  v_cap_plan integer;
  v_cap_day integer;
  v_wait timestamptz;
  v_hold app.message_cap_holds%rowtype;
  v_held boolean := false;
  -- SMS (owner (210) ב, scope (א2)): the plan's flag and month quota over every SMS to a customer
  v_sms_cap integer;
  v_sms_used integer;
  v_sms_counted boolean := false;
  -- SMS-06: the prepaid balance
  v_balance app.sms_balances;
  v_need integer;
  v_room boolean;
  -- CMP-02: a campaign's own refusal (app.campaign_job_refusal), judged before the counts
  v_campaign_refusal text;
  -- owner (946) ב: a campaign's message passes the campaign's own rate too (half the channel's rate)
  v_campaign_rate app.campaign_send_rate%rowtype;
  v_is_campaign boolean := false;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if not found or v_job.kind <> 'message.send' or v_job.status <> 'running'
     or p_lease is null or v_job.lease_id is distinct from p_lease or not (v_job.locked_until > now()) then
    return jsonb_build_object('may_send', false, 'reason', 'stale');
  end if;

  v_channel := v_job.payload ->> 'channel';
  v_type := v_job.payload ->> 'message_type';
  if v_job.payload ? 'sender_check_id' then
    -- SMS-01b (owner (211) א): a sender-number check's code goes to the business's own phone the check holds, while the
    -- check is open (not verified, not expired, not dead)
    select true, null, k.phone into v_found, v_email, v_phone
      from app.sms_sender_checks k
     where k.organization_id = v_job.organization_id and k.id = (v_job.payload ->> 'sender_check_id')::uuid
       and k.verified_at is null and k.attempts < app.sms_sender_max_attempts() and k.created_at > now() - interval '1 hour';
  elsif v_job.payload ? 'lead_id' then
    v_record := (v_job.payload ->> 'lead_id')::uuid;
    select true, l.email, l.phone into v_found, v_email, v_phone
      from public.leads l
     where l.organization_id = v_job.organization_id and l.id = v_record and l.deleted_at is null;
  else
    v_record := (v_job.payload ->> 'contact_id')::uuid;
    select true, c.email, c.phone into v_found, v_email, v_phone
      from public.contacts c
     where c.organization_id = v_job.organization_id and c.id = v_record and c.deleted_at is null;
  end if;

  if v_job.payload ? 'event_at' then
    begin
      v_event_at := (v_job.payload ->> 'event_at')::timestamptz;
    exception when others then
      v_event_at := '-infinity';
    end;
  end if;

  -- (52) ג after the resume / release (021707): the business's latest pause, or the platform's latest hold, lasted more than
  -- 24 hours, has ended, and this job waited through it: made by its end and due by its end. The due time is the one the job
  -- had when a pause first held it (app.jobs.pause_due_at, kept while it waits), else its current one, so a later short
  -- episode of either kind that moves it on never frees it, and a job made during a long episode for a time after it is
  -- never cancelled by it (app.job_waited_through). Only the latest pause and the latest hold are known: a re-pause of the
  -- same kind before an older long episode's backlog drained forgets it, and two overlapping episodes each under 24 hours
  -- are not summed (accepted). Even when no check happened during the pause (worker down, hourly wake).
  if not (v_job.payload ? 'sender_check_id') then
    select * into v_pause from public.org_sending_pauses p where p.organization_id = v_job.organization_id;
    if found and not v_pause.paused and v_pause.paused_at is not null and v_pause.resumed_at is not null
       and v_pause.resumed_at - v_pause.paused_at > interval '24 hours'
       and app.job_waited_through(v_job.created_at, v_job.pause_due_at, v_job.next_run_at, v_job.last_error, v_pause.resumed_at) then
      v_waited_long := true;
    end if;
    select * into v_platform_hold from app.platform_sending_holds h where h.organization_id = v_job.organization_id;
    if found and not v_platform_hold.held and v_platform_hold.held_at is not null and v_platform_hold.released_at is not null
       and v_platform_hold.released_at - v_platform_hold.held_at > interval '24 hours'
       and app.job_waited_through(v_job.created_at, v_job.pause_due_at, v_job.next_run_at, v_job.last_error,
                                  v_platform_hold.released_at) then
      v_waited_long := true;
    end if;
  end if;

  -- RVW-105, owner (399) א: during ADM-03's 30-day deletion wait (and only then: deleted, suspended, cancelled and read-only
  -- are refused as before) the business is not writable, yet the message waits like HEB-09's pause instead of being refused
  if not app.org_writable(v_job.organization_id) and not app.org_deletion_waiting(v_job.organization_id) then
    v_reason := 'business_closed';
  elsif v_event_at is not null and v_event_at < now() then
    v_reason := 'event_passed';
  elsif app.org_deletion_waiting(v_job.organization_id) then
    -- uncounted, checked again in 15 minutes (sooner when the deletion is cancelled: trigger org_deletions_release_jobs);
    -- if the business is purged at the end of the 30 days the job goes with it (app.jobs cascades with the business)
    update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                          next_run_at = now() + interval '15 minutes', last_error = 'waiting:org_deletion'
     where j.id = p_job;
    return jsonb_build_object('may_send', false, 'reason', 'org_deletion', 'retry', true);
  -- (52) ג after an episode: the job waited through the business's latest pause or the platform's latest hold that lasted
  -- more than 24 hours (021707: judged before the wait, so a later short episode of either kind never frees it)
  elsif not (v_job.payload ? 'sender_check_id') and v_waited_long then
    v_reason := 'pause_expired';
  -- SMS-01b review (6): a sender check's code goes to the business's own phone, not a customer: HEB-09's pause does not hold it
  elsif not (v_job.payload ? 'sender_check_id') and app.customer_sending_paused(v_job.organization_id) then
    -- CNS-11: the pause started when the business paused or the platform held its sending, whichever is earlier
    v_paused_at := app.customer_sending_paused_since(v_job.organization_id);
    if coalesce(v_paused_at, now()) < now() - interval '24 hours' then
      v_reason := 'pause_expired';
    else
      -- (52) ג: wait for the business to resume; not refused, the attempt not counted
      update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                            next_run_at = now() + interval '5 minutes', last_error = 'waiting:sending_paused',
                            pause_due_at = coalesce(j.pause_due_at, j.next_run_at)
       where j.id = p_job;
      -- the business's other message jobs already due wait with it, in one update (no attempt is counted: they were
      -- not claimed), so a paused business does not churn the queue one job at a time. Only jobs already due: a job
      -- due later is marked when its own time comes, so one due after the resume never carries the mark (review)
      -- (review 5) in id order, through the one batch move
      perform app.message_move_waiting(v_job.organization_id, p_job, now() + interval '5 minutes', 'sending_paused', null, 'pause');
      return jsonb_build_object('may_send', false, 'reason', 'sending_paused', 'retry', true);
    end if;
  end if;

  -- CMP-02: a campaign's message goes only while its campaign is sending (or done), the key holds and its recipient row
  -- still names this job and this record
  if v_reason is null and v_job.payload ? 'campaign_id' then
    v_campaign_refusal := app.campaign_job_refusal(v_job);
  -- CMP-04: a sequence's message goes only while its enrollment and sequence go on (app.sequence_job_refusal)
  elsif v_reason is null and v_job.payload ? 'sequence_enrollment_id' then
    v_campaign_refusal := app.sequence_job_refusal(v_job);
  end if;

  if v_reason is not null then
    null;
  elsif not coalesce(v_found, false) then
    v_reason := 'record_gone';
  elsif v_campaign_refusal is not null then
    v_reason := v_campaign_refusal;
  else
    v_address := nullif(btrim(case when v_channel = 'email' then v_email else v_phone end), '');
    if v_address is null then
      v_reason := 'no_address';
    else
      if v_type = any (app.service_message_types()) then
        -- CNS-07, owner (73) א: a service message goes after an ordinary opt-out from marketing, never to an address on
        -- the blocklist or blocked by a privacy erasure (the address, business-wide; cannot check = refused)
        v_blocked := app.consent_service_blocked(v_job.organization_id, v_channel, v_address);
        if v_blocked is null then
          v_reason := 'consent_unknown';
        elsif v_blocked then
          v_reason := 'consent_blocked';
        end if;
      else
        -- marketing (every type not in the service list, or none): no opt-out, and a recorded grant for the channel
        v_suppressed := app.consent_suppressed(v_job.organization_id, v_channel, v_address);
        if v_suppressed is null then
          v_reason := 'consent_unknown';
        elsif v_suppressed then
          v_reason := 'consent_suppressed';
        elsif app.consent_granted(v_job.organization_id, v_channel, v_address) is not true then
          v_reason := 'consent_missing';
        end if;
      end if;
    end if;
  end if;

  if v_reason is null then
    -- MSG-06 (119)-(120): outside the business's sending hours the message waits for the window, uncounted; a verification
    -- code always goes, and a meeting reminder goes when its meeting starts before the window opens
    -- SPD-04 (120) ג: the window exemption is app.message_window_exempt (verification_code, instant_reply); the rates below
    -- keep app.message_always_sends (verification_code only, (136) ב)
    -- owner (768) ב: a WhatsApp free-text reply inside the customer's 24-hour window goes at once too
    if not app.message_window_exempt(v_type) and not app.whatsapp_reply_exempt(p_job) then
      v_open := app.message_window_open_at(v_job.organization_id, now());
      if v_open > now() and not (v_type = 'meeting_reminder' and v_event_at is not null and v_event_at < v_open) then
        update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                              next_run_at = v_open, last_error = 'waiting:sending_hours'
         where j.id = p_job;
        -- the business's other due message jobs that would wait too (app.message_move_waiting 'hours': never a pause-marked
        -- one or one still covered by the latest long pause, never one that always goes, a meeting reminder or a cap waiter)
        perform app.message_move_waiting(v_job.organization_id, p_job, v_open, 'sending_hours', null, 'hours');
        return jsonb_build_object('may_send', false, 'reason', 'sending_hours', 'retry', true);
      end if;
    end if;

    -- MSG-06 (121) א: at most app.message_rate_per_minute(channel) a minute per business and channel; the row is the
    -- business's lock for the channel, so two workers never pass the limit together
    v_minute := date_trunc('minute', now());
    insert into app.message_send_rate (organization_id, channel, minute_start, sent)
    values (v_job.organization_id, v_channel, v_minute, 0)
    on conflict (organization_id, channel) do nothing;
    select * into v_rate from app.message_send_rate r
     where r.organization_id = v_job.organization_id and r.channel = v_channel for update;

    -- MSG-05 (122) ג, (123) ב, (125) ב: a marketing message over the month's cap (the business's, or the plan's email quota)
    -- or over the plan's daily email quota waits, uncounted; a service message is never held by them. A job counted on an
    -- earlier attempt (the provider failed, it is tried again) already holds its place
    v_marketing := not coalesce(v_type = any (app.service_message_types()), false);
    select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_job.organization_id;
    v_zone := coalesce(v_zone, 'Asia/Jerusalem');
    v_today := (now() at time zone v_zone)::date;
    if v_marketing then
      v_cap_business := app.message_business_cap(v_job.organization_id, v_channel);
      v_cap_plan := app.message_plan_cap(v_job.organization_id, v_channel, 'month');
      v_cap_day := app.message_plan_cap(v_job.organization_id, v_channel, 'day');
      v_cap := least(v_cap_business, v_cap_plan);
      select coalesce(sum(u.marketing), 0)::integer,
             coalesce(sum(u.marketing) filter (where u.day = v_today), 0)::integer
        into v_used_month, v_used_day
        from app.message_usage_days u
       where u.organization_id = v_job.organization_id and u.channel = v_channel
         and u.day >= date_trunc('month', v_today)::date and u.day <= v_today;
    end if;
    -- (135) ב: a full month's cap holds the business's channel until the cap is raised, also across a new month; the hold
    -- keeps the cap it filled at and is lifted only by a higher cap (or none)
    if v_marketing and not v_job.usage_counted then
      select * into v_hold from app.message_cap_holds h
       where h.organization_id = v_job.organization_id and h.channel = v_channel;
      v_held := found and v_hold.cleared_at is null;
      if v_held and (v_cap is null or v_cap > v_hold.held_cap) then
        update app.message_cap_holds h set cleared_at = now()
         where h.organization_id = v_job.organization_id and h.channel = v_channel;
        v_held := false;
      end if;
      if not v_held and v_cap is not null and v_used_month >= v_cap then
        insert into app.message_cap_holds (organization_id, channel, held_cap, held_at, cleared_at)
        values (v_job.organization_id, v_channel, v_cap, now(), null)
        on conflict (organization_id, channel) do update
          set held_cap = excluded.held_cap, held_at = excluded.held_at, cleared_at = null;
        v_held := true;
      end if;
    end if;
    if v_marketing and not v_job.usage_counted and (v_held or (v_cap_day is not null and v_used_day >= v_cap_day)) then
      if v_held then
        -- the cap is full: checked again every 15 minutes, so a raised cap lets it go (a new month does not)
        v_wait := now() + interval '15 minutes';
        v_reason := 'over_cap';
        perform app.message_cap_notify(v_job.organization_id, v_channel, 'full', v_used_month, v_cap,
                                       v_cap_plan is not null and v_cap_plan = v_cap, v_today);
      else
        -- the plan's daily email quota: the next day in the business's zone
        v_wait := greatest((v_today + 1)::timestamp at time zone v_zone, now() + interval '1 minute');
        v_reason := 'day_quota';
        perform app.message_cap_notify(v_job.organization_id, v_channel, 'day', v_used_day, v_cap_day, true, v_today);
      end if;
      update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                            next_run_at = v_wait, last_error = 'waiting:' || v_reason, cap_wait = v_reason
       where j.id = p_job;
      -- the channel's other due marketing messages wait with it (app.message_move_waiting 'cap': never a pause-marked one,
      -- one still covered by the latest long pause, a service type or one already counted)
      perform app.message_move_waiting(v_job.organization_id, p_job, v_wait, v_reason, v_channel, 'cap');
      return jsonb_build_object('may_send', false, 'reason', v_reason, 'retry', true);
    end if;
    -- SMS-06 (owner 18 November 2026, answers (437) א, (438) א): an SMS is paid from the business's prepaid balance of segments
    -- (app.sms_balances), never from a monthly plan quota any more. Every SMS to a customer (never the sender-number code)
    -- needs the plan's `sms` flag (the channel offered at all) and a balance loaded once and not cleared (else the channel is
    -- off). A marketing SMS goes only while the balance holds its segments; a service SMS (app.service_message_types) down to
    -- minus app.sms_service_overdraft() (50), which the next pack covers. The segments are the ones the composer counted on an
    -- earlier try (app.jobs.sms_segments), else 1: the composer charges the real count of the final text. Without room the job
    -- waits uncounted (15 minutes, cap_wait 'sms_balance', so the owners' cancel takes it too), and a job that has waited for
    -- the balance more than 24 hours is cancelled ('sms_balance_expired'). Read under the channel's rate row lock taken above.
    if v_channel = 'sms' and v_type is distinct from 'verification_code' and not v_job.usage_counted then
      if not coalesce(app.org_has_feature(v_job.organization_id, 'sms'), false) then
        update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                              next_run_at = now() + interval '1 hour', last_error = 'waiting:sms_off', cap_wait = 'sms_off'
         where j.id = p_job;
        return jsonb_build_object('may_send', false, 'reason', 'sms_off', 'retry', true);
      end if;
      v_need := greatest(coalesce(v_job.sms_segments, 1), 1);
      select * into v_balance from app.sms_balances b where b.organization_id = v_job.organization_id;
      v_room := v_balance.organization_id is not null and v_balance.loaded_at is not null
                and v_balance.balance - v_need >= case when v_marketing then 0 else -app.sms_service_overdraft() end;
      if not v_room then
        if v_job.sms_balance_wait_since is not null and v_job.sms_balance_wait_since < now() - interval '24 hours' then
          update app.jobs j set status = 'refused', lease_id = null, locked_until = null, finished_at = now(),
                                last_error = 'refused:sms_balance_expired'
           where j.id = p_job;
          insert into app.job_cancel_counts (organization_id, reason, pending)
          values (v_job.organization_id, 'sms_balance_expired', 1)
          on conflict (organization_id, reason) do update set pending = app.job_cancel_counts.pending + 1;
          return jsonb_build_object('may_send', false, 'reason', 'sms_balance_expired');
        end if;
        update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                              next_run_at = now() + interval '15 minutes', last_error = 'waiting:sms_balance',
                              cap_wait = 'sms_balance', sms_balance_wait_since = coalesce(j.sms_balance_wait_since, now())
         where j.id = p_job;
        return jsonb_build_object('may_send', false, 'reason', 'sms_balance', 'retry', true);
      end if;
      v_sms_counted := true;
    end if;
    -- (review 6) the cap no longer holds this job: it is not a cap waiter any more
    if v_job.cap_wait is not null then
      update app.jobs j set cap_wait = null where j.id = p_job;
    end if;
    -- (136) ב: a verification code never waits for a rate and uses none; every other message passes the business's rate,
    -- then (133) ג the system-wide rate of the channel
    if not app.message_always_sends(v_type) then
    -- owner (946) ב: a campaign's message takes at most app.campaign_rate_per_minute(channel) a minute of the business's
    -- channel (half the channel's rate: 30/15/10), so the rest of the minute is left for every other message; the row is
    -- taken after the business's rate row (the same order on every path). Over it the job and the business's other due
    -- campaign messages of the channel wait for the next minute, uncounted (app.campaign_rate_wait)
    -- CMP-04: a sequence's message takes the campaign's half rate too
    v_is_campaign := v_job.payload ? 'campaign_id' or v_job.payload ? 'sequence_enrollment_id';
    if v_is_campaign then
      insert into app.campaign_send_rate (organization_id, channel, minute_start, sent)
      values (v_job.organization_id, v_channel, v_minute, 0)
      on conflict (organization_id, channel) do nothing;
      select * into v_campaign_rate from app.campaign_send_rate r
       where r.organization_id = v_job.organization_id and r.channel = v_channel for update;
      if v_campaign_rate.minute_start = v_minute and v_campaign_rate.sent >= app.campaign_rate_per_minute(v_channel) then
        update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                              next_run_at = v_minute + interval '1 minute', last_error = 'waiting:campaign_rate'
         where j.id = p_job;
        perform app.campaign_rate_wait(v_job.organization_id, p_job, v_channel, v_minute + interval '1 minute');
        return jsonb_build_object('may_send', false, 'reason', 'campaign_rate', 'retry', true);
      end if;
    end if;
    if v_rate.minute_start = v_minute and v_rate.sent >= app.message_rate_per_minute(v_channel) then
      update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                            next_run_at = v_minute + interval '1 minute', last_error = 'waiting:rate'
       where j.id = p_job;
      -- the channel's other due marketing messages (app.message_move_waiting 'rate': never a service type, a pause-marked
      -- one, one still covered by the latest long pause or a cap waiter)
      perform app.message_move_waiting(v_job.organization_id, p_job, v_minute + interval '1 minute', 'rate', v_channel, 'rate');
      return jsonb_build_object('may_send', false, 'reason', 'rate', 'retry', true);
    end if;
    if not app.message_take_system_rate(v_channel, v_minute) then
      -- the whole system's minute is full for the channel: this job waits for the next minute, uncounted (other businesses'
      -- jobs are never moved from here)
      update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                            next_run_at = v_minute + interval '1 minute', last_error = 'waiting:system_rate'
       where j.id = p_job;
      return jsonb_build_object('may_send', false, 'reason', 'system_rate', 'retry', true);
    end if;
    update app.message_send_rate r
       set minute_start = v_minute, sent = case when r.minute_start = v_minute then r.sent + 1 else 1 end
     where r.organization_id = v_job.organization_id and r.channel = v_channel;
    if v_is_campaign then
      update app.campaign_send_rate r
         set minute_start = v_minute, sent = case when r.minute_start = v_minute then r.sent + 1 else 1 end
       where r.organization_id = v_job.organization_id and r.channel = v_channel;
    end if;
    end if;

    -- MSG-05: the message is counted once, marketing or service, on the business's day; then the notices of the month's cap
    if not v_job.usage_counted then
      insert into app.message_usage_days (organization_id, channel, day, marketing, service)
      values (v_job.organization_id, v_channel, v_today, case when v_marketing then 1 else 0 end, case when v_marketing then 0 else 1 end)
      on conflict (organization_id, channel, day) do update
        set marketing = app.message_usage_days.marketing + excluded.marketing,
            service = app.message_usage_days.service + excluded.service;
      update app.jobs j set usage_counted = true where j.id = p_job;
      -- SMS-06: no monthly quota counter any more (app.sms_quota_months keeps its history); the composer charges the job's
      -- segments from the balance, only for a job this check passed (sms_metered). SMS-06 follow-up (item 4): the wait for
      -- the balance is NOT ended here: the composer may still find no room for the final text, and its wait then goes on
      -- from when it began; app.sms_balance_charge ends it when the charge is taken
      if v_sms_counted then
        update app.jobs j set sms_metered = true where j.id = p_job;
      end if;
      if v_marketing and v_cap is not null and v_cap > 0 then
        v_used_month := v_used_month + 1;
        if v_used_month >= v_cap then
          perform app.message_cap_notify(v_job.organization_id, v_channel, 'full', v_used_month, v_cap,
                                         v_cap_plan is not null and v_cap_plan = v_cap, v_today);
        elsif v_used_month::bigint * 5 >= v_cap::bigint * 4 then
          perform app.message_cap_notify(v_job.organization_id, v_channel, 'warn', v_used_month, v_cap, false, v_today);
        end if;
      end if;
    end if;

    -- MSG-03: this lease passed the check; finish_job records the message only for such an attempt
    update app.jobs j set send_checked_lease = p_lease where j.id = p_job;
    return jsonb_build_object('may_send', true);
  end if;
  update app.jobs j set status = 'refused', lease_id = null, locked_until = null, finished_at = now(),
                        last_error = 'refused:' || v_reason
   where j.id = p_job;
  insert into app.job_cancel_counts (organization_id, reason, pending)
  values (v_job.organization_id, v_reason, 1)
  on conflict (organization_id, reason) do update set pending = app.job_cancel_counts.pending + 1;
  return jsonb_build_object('may_send', false, 'reason', v_reason);
end;
$function$;
revoke all on function public.job_message_may_send(uuid, uuid) from public, anon, authenticated;
grant execute on function public.job_message_may_send(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- The jobs purge knows the enrollment's queued messages: app.job_reference_columns() (021781's body plus one row) and
-- app.jobs_unreferenced() (021620's body; a uuid[] column is read with @>, under the GIN index below)
-- ----------------------------------------------------------------------------
create index if not exists sequence_enrollments_job_ids_idx on public.sequence_enrollments using gin (job_ids);

CREATE OR REPLACE FUNCTION app.job_reference_columns()
 RETURNS TABLE(table_name text, column_name text)
 LANGUAGE sql
 IMMUTABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  values
    ('app.ad_events', 'job_id'),
    ('app.ad_spend_pulls', 'job_id'),
    ('app.ai_step_jobs', 'job_id'),
    ('app.billing_notice_sends', 'job_id'),
    ('app.billing_requests', 'job_id'),
    ('app.booking_deposit_holds', 'job_id'),
    ('app.collection_reminders_sent', 'customer_job_id'),
    ('app.consent_confirmations', 'job_id'),
    ('app.computed_numberings', 'job_id'),
    ('app.digest_sends', 'job_id'),
    ('app.digest_stop_tokens', 'job_id'),
    ('app.document_link_tokens', 'job_id'),
    ('app.document_messages', 'job_id'),
    ('app.email_reply_forwards', 'job_id'),
    ('app.email_reply_forwards', 'source_job_id'),
    ('app.email_reply_tokens', 'job_id'),
    ('app.email_tracking_stats', 'job_id'),
    ('app.email_tracking_tokens', 'job_id'),
    ('app.instant_replies', 'job_id'),
    ('app.invitation_email_sends', 'job_id'),
    ('app.invoice_document_pulls', 'job_id'),
    ('app.invoice_issue_requests', 'job_id'),
    ('app.landing_waitlist', 'job_id'),
    ('app.meeting_customer_messages', 'job_id'),
    ('app.notify_email_sends', 'job_id'),
    ('app.nps_requests', 'job_id'),
    ('app.payment_link_refund_requests', 'job_id'),
    ('app.punch_card_alerts_sent', 'message_job_id'),
    ('app.punch_card_customer_notices', 'job_id'),
    ('app.punch_card_whatsapp_fallbacks', 'fallback_job_id'),
    ('app.punch_card_whatsapp_fallbacks', 'job_id'),
    ('app.quote_link_tokens', 'job_id'),
    ('app.quote_reminders', 'job_id'),
    ('app.recurring_card_update_messages', 'job_id'),
    ('app.recurring_charge_setups', 'job_id'),
    ('app.report_schedule_sends', 'job_id'),
    ('app.review_requests', 'job_id'),
    ('app.signature_customer_reminders', 'job_id'),
    ('app.signup_email_sends', 'job_id'),
    ('app.sms_balance_movements', 'job_id'),
    ('app.whatsapp_media', 'job_id'),
    ('app.whatsapp_sends', 'job_id'),
    ('public.background_requests', 'queue_job_id'),
    ('public.campaign_recipients', 'job_id'),
    ('public.computed_field_states', 'job_id'),
    ('public.external_calendars', 'job_id'),
    ('public.messages', 'job_id'),
    ('public.recurring_charges', 'job_id'),
    ('public.webhook_deliveries', 'job_id'),
    -- not named *job_id*: WhatsApp wallet charges and refunds name their job here (app.whatsapp_balance_charge(.., p_job))
    ('app.whatsapp_balance_movements', 'ref_id'),
    -- CMP-04: the messages a sequence enrollment queued (an array; app.jobs_unreferenced reads it with @>)
    ('public.sequence_enrollments', 'job_ids')
$function$;
revoke all on function app.job_reference_columns() from public, anon, authenticated, service_role;

create or replace function app.jobs_unreferenced(p_ids uuid[])
returns uuid[]
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_ids uuid[] := coalesce(p_ids, '{}');
  v_ref record;
  v_array boolean;
begin
  for v_ref in select x.table_name, x.column_name from app.job_reference_columns() x loop
    exit when cardinality(v_ids) = 0;
    if to_regclass(v_ref.table_name) is null then
      continue;
    end if;
    -- CMP-04: a uuid[] column (sequence_enrollments.job_ids) names a job when it contains it
    select a.atttypid = 'uuid[]'::regtype into v_array
      from pg_catalog.pg_attribute a
     where a.attrelid = to_regclass(v_ref.table_name) and a.attname = v_ref.column_name and not a.attisdropped;
    if coalesce(v_array, false) then
      execute format('select coalesce(array_agg(u.id), ''{}''::uuid[]) from unnest($1::uuid[]) u(id)'
                     ' where not exists (select 1 from %s t where t.%I @> array[u.id])', v_ref.table_name, v_ref.column_name)
         into v_ids using v_ids;
    else
      execute format('select coalesce(array_agg(u.id), ''{}''::uuid[]) from unnest($1::uuid[]) u(id)'
                     ' where not exists (select 1 from %s t where t.%I = u.id)', v_ref.table_name, v_ref.column_name)
         into v_ids using v_ids;
    end if;
  end loop;
  return v_ids;
end;
$$;
revoke all on function app.jobs_unreferenced(uuid[]) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- An enrollment is work (lead's choice (א)): app.sample_untouched and app.import_record_worked (both 021781's bodies plus
-- one line per record type) keep a sample or imported lead or contact that a person enrolled in a sequence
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
  -- CAL-16: a waitlist entry of a sample lead or contact is real work
  if p_type = 'lead' and exists (select 1 from public.booking_waitlist_entries w where w.organization_id = p_org and w.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from public.booking_waitlist_entries w where w.organization_id = p_org and w.contact_id = p_id) then
    return false;
  end if;
  -- PKG-05: a class enrollment of a sample lead or contact is real work
  if p_type = 'lead' and exists (select 1 from public.class_enrollments ce where ce.organization_id = p_org and ce.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from public.class_enrollments ce where ce.organization_id = p_org and ce.contact_id = p_id) then
    return false;
  end if;
  -- BIZ-05: a prefill link sent to a sample lead or contact (schema app; only those two types have one)
  if p_type = 'lead' and exists (select 1 from app.prefill_links pl where pl.organization_id = p_org and pl.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from app.prefill_links pl where pl.organization_id = p_org and pl.contact_id = p_id) then
    return false;
  end if;
  -- RET-03: a score recorded on a sample contact is real work
  if p_type = 'contact' and exists (select 1 from public.nps_responses r where r.organization_id = p_org and r.contact_id = p_id) then
    return false;
  end if;
  -- RET-03 (977) א: a survey sent to a sample contact is real work
  if p_type = 'contact' and exists (select 1 from app.nps_requests r where r.organization_id = p_org and r.contact_id = p_id) then
    return false;
  end if;
  -- RET-04: a referral link made for a sample contact is real work
  if p_type = 'contact' and exists (select 1 from public.referral_links l where l.organization_id = p_org and l.contact_id = p_id) then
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
       and not exists (select 1 from public.messages ms where ms.organization_id = p_org and ms.lead_id = p_id)
       -- CMP-04: enrolled in a sequence by a person (sample data enrolls none)
       and not exists (select 1 from public.sequence_enrollments se where se.organization_id = p_org and se.lead_id = p_id);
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
       -- EXP-01: sample data records no expenses; one recorded with it as the supplier is real work
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.supplier_contact_id = p_id)
       -- LNK-02: sample data makes no payment links; one made is real work
       and not exists (select 1 from public.payment_links pl where pl.organization_id = p_org and pl.contact_id = p_id)
       -- COL-05: sample data holds nobody; a hold set is real work
       and not exists (select 1 from public.customer_holds ch where ch.organization_id = p_org and ch.contact_id = p_id)
       -- PL-04 (lane w5-a): a special price set for the customer is real work
       and not exists (select 1 from public.customer_prices cp where cp.organization_id = p_org and cp.contact_id = p_id)
       -- RVW-64 (COL-03): sample data makes no payment promises; one recorded on the customer is real work
       and not exists (select 1 from public.payment_promises pp where pp.organization_id = p_org and pp.contact_id = p_id)
       -- SEG-01: put in a list by a person
       and not exists (select 1 from public.segment_members sm where sm.organization_id = p_org and sm.contact_id = p_id)
       -- MSG-03
       and not exists (select 1 from public.messages ms where ms.organization_id = p_org and ms.contact_id = p_id)
       -- CMP-04: enrolled in a sequence by a person
       and not exists (select 1 from public.sequence_enrollments se where se.organization_id = p_org and se.contact_id = p_id)
       -- TKT-01: sample data opens no tickets; one opened is real work (it would lose its customer)
       and not exists (select 1 from public.tickets tk where tk.organization_id = p_org and tk.contact_id = p_id)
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
       -- PRJ-01: sample data makes no projects; one made for the contact is real work
       and not exists (select 1 from public.projects pj where pj.organization_id = p_org and pj.contact_id = p_id)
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
       -- PL-04 (lane w5-a): a special price set for the customer is real work
       and not exists (select 1 from public.customer_prices cp where cp.organization_id = p_org and cp.company_id = p_id)
       -- TKT-01: a ticket of the company
       and not exists (select 1 from public.tickets tk where tk.organization_id = p_org and tk.company_id = p_id)
       -- RVW-64 (COL-03): a payment promise on the company, or on one of its own documents (an opening balance)
       and not exists (select 1 from public.payment_promises pp where pp.organization_id = p_org and pp.company_id = p_id)
       and not exists (select 1 from public.payment_promises pp
                         join public.accounting_documents ad on ad.organization_id = pp.organization_id and ad.id = pp.document_id
                        where pp.organization_id = p_org and ad.company_id = p_id)
       -- PKG-06: the company paid for a card someone else holds
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.payer_company_id = p_id)
       -- SUB-01: a recurring billing of the company
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.company_id = p_id)
       -- EXP-01: an expense recorded with the company as the supplier
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.supplier_company_id = p_id)
       -- PRJ-01: a project of the company
       and not exists (select 1 from public.projects pj where pj.organization_id = p_org and pj.company_id = p_id)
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
       -- EXP-01: an expense recorded on the deal
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.deal_id = p_id)
       -- SUB-03: a recurring billing made from the deal
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.deal_id = p_id)
       -- PRJ-01: a project made from the deal
       and not exists (select 1 from public.projects pj where pj.organization_id = p_org and pj.deal_id = p_id)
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
revoke all on function app.sample_untouched(uuid, text, uuid, jsonb) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION app.import_record_worked(p_org uuid, p_type text, p_id uuid, p_since timestamp with time zone, p_job uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_col text := case p_type when 'lead' then 'lead_id' when 'contact' then 'contact_id'
                            when 'company' then 'company_id' when 'deal' then 'deal_id' end;
  v_found boolean;
begin
  -- RVW-36: an imported task is worked on when a checklist step was added after the import or any step is done
  if p_type = 'task' then
    return exists (select 1 from public.task_checklist_items x
                    where x.organization_id = p_org and x.task_id = p_id
                      and (x.created_at > p_since or x.done_at is not null))
        -- TASK-06 part B: a sub-task added under it (an import makes none)
        or exists (select 1 from public.tasks c where c.organization_id = p_org and c.parent_task_id = p_id);
  end if;
  -- no other records are linked to an imported task; its own row and its steps are the whole story
  if v_col is null then
    return false;
  end if;
  execute format(
    'select exists (select 1 from public.activities x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3
                                          and not (x.type = ''import_note'' and coalesce(x.metadata ->> ''import_job_id'' = $4::text, false))
                                          -- GAP-12: the timeline entries of the opening balances of this import
                                          -- (null-safe like the line above: a system entry without a kind stays work)
                                          and not coalesce(x.type = ''system'' and x.metadata ->> ''kind'' in (''document_recorded'', ''document_cancelled'')
                                                   and exists (select 1 from public.accounting_documents ad
                                                                where ad.organization_id = $1 and ad.id::text = x.metadata ->> ''document_id''
                                                                  and ad.import_job_id = $4), false))
         or exists (select 1 from public.tasks x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3
                                          -- COL-04: the reminder task of a document of this import (an opening balance)
                                          and not coalesce(exists (select 1 from public.accounting_documents ad
                                                                    where ad.organization_id = $1 and ad.id = x.collection_document_id
                                                                      and ad.import_job_id = $4), false))
         or exists (select 1 from public.meetings x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         or exists (select 1 from public.files x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         or exists (select 1 from public.record_followers x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         -- RVW-91 (LIB-02): a library link sent to it (an import makes none; undoing would kill the link sent to the customer)
         or exists (select 1 from public.library_links x where x.organization_id = $1 and x.%1$I = $2)
         -- RVW-163 (REC-12): shared with a member (an import shares nothing)
         or exists (select 1 from public.record_shares x where x.organization_id = $1 and x.%1$I = $2)',
    v_col)
    into v_found using p_org, p_id, p_since, p_job;
  if v_found then
    return true;
  end if;
  if p_type = 'lead' then
    -- CNS-05: the import's own consents are part of the import, not work on the record
    return exists (select 1 from public.consents x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since
                    and x.import_job_id is distinct from p_job)
        -- CON-06: a referral by the lead, made after the import
        or exists (select 1 from public.contact_relations x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since)
        -- SEG-01: put in a static segment after the import
        or exists (select 1 from public.segment_members x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since)
        -- RVW-91: a message sent or received (MSG-03), or a prefill link made for it (BIZ-05), as app.sample_untouched
        or exists (select 1 from public.messages x where x.organization_id = p_org and x.lead_id = p_id)
        or exists (select 1 from app.prefill_links x where x.organization_id = p_org and x.lead_id = p_id)
        -- RVW-245 (021721): put on a campaign's recipient list (any row but one the sweep skipped; an import makes none)
        or exists (select 1 from public.campaign_recipients x where x.organization_id = p_org and x.lead_id = p_id and x.status <> 'skipped')
        -- CMP-04: enrolled in a sequence (an import enrolls none)
        or exists (select 1 from public.sequence_enrollments x where x.organization_id = p_org and x.lead_id = p_id);
  elsif p_type = 'contact' then
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.contact_id = p_id)
        -- ORD-01: an order is always made after the import
        or exists (select 1 from public.orders x where x.organization_id = p_org and p_id in (x.contact_id, x.delivery_contact_id))
        -- DOC-01: a document is always recorded after the import
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.contact_id = p_id
                     -- GAP-12: the job's own opening balance is part of the import
                     and x.import_job_id is distinct from p_job)
        -- PAY-01: a payment is always recorded after the import
        or exists (select 1 from public.payments x where x.organization_id = p_org and x.contact_id = p_id)
        -- EXP-01: an expense is always recorded after the import (it names the contact as its supplier)
        or exists (select 1 from public.expenses x where x.organization_id = p_org and x.supplier_contact_id = p_id)
        -- LNK-02: a payment link is always made after the import
        or exists (select 1 from public.payment_links x where x.organization_id = p_org and x.contact_id = p_id)
        -- COL-05: a hold is always set after the import
        or exists (select 1 from public.customer_holds x where x.organization_id = p_org and x.contact_id = p_id)
        -- PL-04 (lane w5-a): a special price is always set after the import
        or exists (select 1 from public.customer_prices x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-64 (COL-03): a payment promise is always recorded after the import: on the customer, or on one of its
        -- documents (the job's own opening balance included, which the document line above leaves out)
        or exists (select 1 from public.payment_promises x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.payment_promises x
                     join public.accounting_documents ad on ad.organization_id = x.organization_id and ad.id = x.document_id
                    where x.organization_id = p_org and ad.contact_id = p_id)
        -- RET-04 / RET-03: a referral link or a recommendation score is always made after the import
        or exists (select 1 from public.referral_links x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.nps_responses x where x.organization_id = p_org and x.contact_id = p_id)
        -- RET-03 (977) א: a survey sent to the contact is always made after the import
        or exists (select 1 from app.nps_requests x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.consents x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.contact_channels x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        -- put on a deal later, or a deal from outside this import points at it
        or exists (select 1 from public.deal_contacts x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.contact_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- CON-05: a company linked, or a role changed, after the import
        or exists (select 1 from public.contact_companies x where x.organization_id = p_org and x.contact_id = p_id
                     and greatest(x.created_at, x.updated_at) > p_since)
        -- CON-06: a relation made after the import, on either side
        or exists (select 1 from public.contact_relations x where x.organization_id = p_org
                     and p_id in (x.contact_id, x.related_contact_id) and x.created_at > p_since)
        -- SEG-01: put in a static segment after the import
        or exists (select 1 from public.segment_members x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        -- PKG-01 (review finding 7): a punch card opened for it (the card would go with the contact); GAP-12: the job's
        -- own imported card is part of the import until someone uses, moves or changes it (an imported entry is no use)
        or exists (select 1 from public.punch_cards x where x.organization_id = p_org and x.contact_id = p_id
                     and (x.import_job_id is null or x.import_job_id is distinct from p_job or x.status <> 'active' or x.transferred_at is not null
                          or x.updated_at <> x.created_at
                          or exists (select 1 from public.punch_card_uses u
                                      where u.organization_id = p_org and u.card_id = x.id and not u.imported)))
        -- PKG-06: named as the service recipient of a line, or the payer of a card
        or exists (select 1 from public.quote_lines x where x.organization_id = p_org and x.recipient_contact_id = p_id)
        or exists (select 1 from public.order_lines x where x.organization_id = p_org and x.recipient_contact_id = p_id)
        or exists (select 1 from public.punch_cards x where x.organization_id = p_org and x.payer_contact_id = p_id)
        -- SUB-01: a recurring billing of the contact
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-91: a message sent or received (MSG-03), or a prefill link made for it (BIZ-05), as app.sample_untouched
        or exists (select 1 from public.messages x where x.organization_id = p_org and x.contact_id = p_id)
        -- TKT-01: a ticket opened for it (an import opens none)
        or exists (select 1 from public.tickets x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-245 (021721): a project opened for it, or put on a campaign's recipient list (an import makes neither)
        or exists (select 1 from public.projects x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.campaign_recipients x where x.organization_id = p_org and x.contact_id = p_id and x.status <> 'skipped')
        -- CMP-04: enrolled in a sequence (an import enrolls none)
        or exists (select 1 from public.sequence_enrollments x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from app.prefill_links x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request on the contact (an import makes none)
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (x.source ->> 'contact_id' = p_id::text or (x.source ->> 'kind' = 'contact' and x.source ->> 'id' = p_id::text)));
  elsif p_type = 'company' then
    -- a contact, deal or company from outside this import points at it (made later, or moved onto it later)
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.orders x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.customer_holds x where x.organization_id = p_org and x.company_id = p_id)
        -- PL-04 (lane w5-a): a special price is always set after the import
        or exists (select 1 from public.customer_prices x where x.organization_id = p_org and x.company_id = p_id)
        -- TKT-01: a ticket of the company
        or exists (select 1 from public.tickets x where x.organization_id = p_org and x.company_id = p_id)
        -- RVW-245 (021721): a project of the company (an import makes none)
        or exists (select 1 from public.projects x where x.organization_id = p_org and x.company_id = p_id)
        -- RVW-64 (COL-03): a payment promise on the company, or on one of its documents (its opening balance included)
        or exists (select 1 from public.payment_promises x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.payment_promises x
                     join public.accounting_documents ad on ad.organization_id = x.organization_id and ad.id = x.document_id
                    where x.organization_id = p_org and ad.company_id = p_id)
        -- GAP-12: a company's opening balance recorded outside this import
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.contacts x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.companies x where x.organization_id = p_org and x.parent_company_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- CON-05: someone linked to it, or given a role there, after the import; links of this import's own contacts
        -- (written in a later chunk of it) are not work
        or exists (select 1 from public.contact_companies x where x.organization_id = p_org and x.company_id = p_id
                     and greatest(x.created_at, x.updated_at) > p_since
                     and not exists (select 1 from public.contacts k
                                      where k.organization_id = p_org and k.id = x.contact_id and k.import_job_id = p_job))
        -- SUB-01: a recurring billing of the company
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.company_id = p_id)
        -- EXP-01: an expense naming the company as its supplier
        or exists (select 1 from public.expenses x where x.organization_id = p_org and x.supplier_company_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request whose customer is the company
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null and x.source ->> 'company_id' = p_id::text);
  elsif p_type = 'deal' then
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.orders x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.payments x where x.organization_id = p_org and x.deal_id = p_id)
        -- EXP-01: an expense recorded on the deal
        or exists (select 1 from public.expenses x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.deal_lines x where x.organization_id = p_org and x.deal_id = p_id and x.created_at > p_since)
        or exists (select 1 from public.deal_contacts x where x.organization_id = p_org and x.deal_id = p_id and x.created_at > p_since)
        -- a follow-up deal from outside this import points at it (DEAL-11)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.previous_deal_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- SUB-03: a recurring billing made from the deal
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.deal_id = p_id)
        -- RVW-245 (021721): a project opened from the deal, a stage checklist item ticked on it, or a commission split of it
        -- (an import makes none of them)
        or exists (select 1 from public.projects x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.deal_stage_checks x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.commission_splits x where x.organization_id = p_org and x.deal_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request on the deal
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (x.source ->> 'deal_id' = p_id::text or (x.source ->> 'kind' = 'deal' and x.source ->> 'id' = p_id::text)));
  end if;
  return false;
end;
$function$;
revoke all on function app.import_record_worked(uuid, text, uuid, timestamptz, uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';
