-- =============================================================================
-- EML-07 and plans: the owner's answers (997) ב and (999) א, 28 December 2026
-- =============================================================================
-- (997) ב: a new lead (or, with leads off, a contact) that a shared inbox makes gets a lead source of its own inbox, named
-- "אימייל: <the inbox's label>" (e.g. "אימייל: info"), instead of CAP-14's "אימייל" (which stays for the leads- address).
-- * app.shared_inboxes.source_id (server only, composite FK to public.lead_sources on delete set null of the column, added
--   not valid here and validated in 021926): the inbox's source, made once by the server through
--   app.shared_inbox_lead_source(org, local part) (definer, no grants; app.qr_lead_source's shape): the stored source while it
--   exists (so renaming the source, or the inbox, keeps it), else a source of the business with exactly that name, else a new
--   one of kind 'shared_inbox'; made again after the source is deleted (the FK clears the column). It runs in its own exception
--   block and answers null on any error but 40P01/40001/55P03, so the email then takes "אימייל" as before and is never lost.
-- * public.email_inbound (021911's body, the latest) sets the transaction-local setting app.shared_inbox_source to that
--   source around its intake calls for a shared inbox only, and clears it right after them.
-- * app.intake_qr_source (021093's body, the latest) is intake's one source decision (public.intake_submit for the new record
--   and the CAP-08 route, app.activities_inquiry_source for a repeat inquiry's last source): for a form of kind 'email' it
--   answers the setting's source when the setting names a source that a shared inbox of the same business holds; every other
--   case is unchanged. So the source goes through intake's own path; intake_submit itself is unchanged.
-- (999) א: plan key `shared_inbox` in basic and up (as `email_inbound`); personal and the hidden free plan stay without it.
-- app.plan_key_defaults() is unchanged (its latest body is 021910's, shared_inbox false). public.plans_public: 021851's body
-- (the latest) with 'shared_inbox' added to the closed landing list after 'email_inbound' (PLAN_CAPABILITIES' built, non-core
-- keys; test 344's pin). Nothing else changed in it.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- (999) א: the plans
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "shared_inbox": false } },
  "basic": { "limits": {}, "features": { "shared_inbox": true } },
  "pro": { "limits": {}, "features": { "shared_inbox": true } },
  "business": { "limits": {}, "features": { "shared_inbox": true } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

-- ----------------------------------------------------------------------------
-- (997) ב: the inbox's own lead source
-- ----------------------------------------------------------------------------
alter table app.shared_inboxes add column if not exists source_id uuid;
create index if not exists shared_inboxes_org_source_idx on app.shared_inboxes (organization_id, source_id);
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'shared_inboxes_source_fk'
                    and conrelid = 'app.shared_inboxes'::regclass) then
    alter table app.shared_inboxes add constraint shared_inboxes_source_fk foreign key (organization_id, source_id)
      references public.lead_sources (organization_id, id) on delete set null (source_id) not valid;
  end if;
end;
$$;

create or replace function app.shared_inbox_lead_source(p_org uuid, p_local text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_inbox uuid;
  v_label text;
  v_held uuid;
  v_source uuid;
  v_name text;
  v_state text;
begin
  if p_org is null or p_local is null then
    return null;
  end if;
  begin
    select s.id, s.source_id into v_inbox, v_held from app.shared_inboxes s
     where s.organization_id = p_org and s.local_part = p_local;
    if v_inbox is null then
      return null;
    end if;
    -- the cheap path: the inbox already holds its source (no lock)
    if v_held is not null
       and exists (select 1 from public.lead_sources l where l.organization_id = p_org and l.id = v_held) then
      return v_held;
    end if;
    -- one find-or-make at a time per inbox, so two emails never make the source twice
    perform pg_advisory_xact_lock(hashtextextended('shared_inbox_source:' || v_inbox::text, 0));
    select s.label, s.source_id into v_label, v_held from app.shared_inboxes s
     where s.organization_id = p_org and s.id = v_inbox;
    if v_held is not null
       and exists (select 1 from public.lead_sources l where l.organization_id = p_org and l.id = v_held) then
      return v_held;
    end if;
    v_name := 'אימייל: ' || v_label;
    select l.id into v_source from public.lead_sources l
     where l.organization_id = p_org and btrim(l.name) = v_name
     order by l.is_active desc, (l.kind = 'shared_inbox') desc, l.created_at
     limit 1;
    if v_source is null then
      insert into public.lead_sources (organization_id, name, kind)
      values (p_org, v_name, 'shared_inbox')
      returning id into v_source;
    end if;
    update app.shared_inboxes s set source_id = v_source
     where s.organization_id = p_org and s.id = v_inbox and s.source_id is distinct from v_source;
    return v_source;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state in ('40P01', '40001', '55P03') then
      raise;
    end if;
    -- never fails the email: it then takes CAP-14's "אימייל" source
    raise warning 'shared inbox source not made (%): %', p_org, v_state;
    return null;
  end;
end;
$$;
revoke all on function app.shared_inbox_lead_source(uuid, text) from public, anon, authenticated, service_role;

-- 021093's body plus the shared inbox's source for a form of kind 'email' (marked "EML-07 (997) ב")
create or replace function app.intake_qr_source(p_org uuid, p_kind text, p_source uuid, p_attr jsonb) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_inbox_source uuid;
begin
  -- EML-07 (997) ב: public.email_inbound names the shared inbox's own source for its intake calls (transaction-local); it
  -- counts only when a shared inbox of this business holds that source
  if p_kind = 'email' then
    v_inbox_source := app.safe_uuid(nullif(current_setting('app.shared_inbox_source', true), ''));
    if v_inbox_source is not null
       and exists (select 1 from app.shared_inboxes s where s.organization_id = p_org and s.source_id = v_inbox_source)
       and exists (select 1 from public.lead_sources l where l.organization_id = p_org and l.id = v_inbox_source) then
      return v_inbox_source;
    end if;
  end if;
  if jsonb_typeof(p_attr) is distinct from 'object' or (p_attr ->> 'utm_source') is distinct from 'qr' then
    return p_source;
  end if;
  if p_kind = 'card' or (p_kind in ('form', 'booking') and p_source is null) then
    return app.qr_lead_source(p_org);
  end if;
  return p_source;
end;
$$;
revoke all on function app.intake_qr_source(uuid, text, uuid, jsonb) from public, anon, authenticated, service_role;

-- public.plans_public: 021851's body; 'shared_inbox' added to the closed landing list after 'email_inbound' (test 344's pin)
CREATE OR REPLACE FUNCTION public.plans_public()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'key', p.key,
        'name', p.name_he,
        'price_monthly_agorot', p.price_monthly_agorot,
        'price_annual_agorot', p.price_annual_agorot,
        'price_unit', p.price_unit,
        'availability', p.availability,
        'position', p.position,
        'limits', (
          select coalesce(jsonb_object_agg(l.key, l.value), '{}'::jsonb)
            from jsonb_each(case when jsonb_typeof(p.limits) = 'object' then p.limits else '{}'::jsonb end) l
           where l.key in ('max_users', 'max_records', 'storage_gb')
             and jsonb_typeof(l.value) in ('number', 'null')
        ),
        'features', (
          select coalesce(jsonb_agg(c.key order by c.n), '[]'::jsonb)
            from unnest(array[
              -- landing-capabilities: built, non-core keys of PLAN_CAPABILITIES (unit test compares)
              'products', 'discounts', 'customer_prices', 'bulk_price_update', 'coupons', 'quotes', 'quote_reminders',
              'quote_alternatives', 'documents', 'payments', 'collection', 'balances', 'group_balance', 'booking_page',
              'booking_team_pages', 'business_card', 'public_page', 'prefill_links', 'qr_codes', 'site_widget', 'money_waiting',
              'daily_digest', 'instant_reply', 'goals', 'campaign_costs', 'punch_cards', 'recurring_billing', 'recurring_auto_charge',
              'segments', 'campaigns', 'auto_reassign', 'lead_distribution', 'meta_leads', 'email_inbound', 'shared_inbox', 'email_tracking',
              'meeting_reminders', 'signatures', 'sms', 'review_requests', 'hebrew_dates', 'nps_surveys', 'referral_links', 'orders',
              'order_delivery', 'projects', 'time_tracking', 'webhook_intake', 'api_access', 'custom_reports', 'dashboards',
              'goals_per_rep', 'custom_roles', 'record_sharing', 'accountant_access', 'expenses', 'stage_checklists', 'call_scripts',
              'forecast_categories', 'commissions', 'tickets', 'knowledge_base', 'customer_portal', 'booking_waitlist',
              'cancellation_policy', 'group_classes', 'granular_permissions', 'validation_rules', 'computed_fields', 'approvals',
              'branches', 'automation_flows', 'view_seats', 'remove_built_with'
              -- end landing-capabilities
            ]::text[]) with ordinality c(key, n)
           where jsonb_typeof(p.features) = 'object'
             and p.features -> c.key = 'true'::jsonb
        )
      )
      order by p.position, p.key
    ),
    '[]'::jsonb
  )
  from public.plans p
  where p.availability in ('available', 'coming_soon')
$function$;
revoke all on function public.plans_public() from public, anon, authenticated, service_role;
grant execute on function public.plans_public() to anon, authenticated;

-- ----------------------------------------------------------------------------
-- public.email_inbound: 021911's body plus the setting around the intake calls (marked "EML-07 (997) ב")
-- ----------------------------------------------------------------------------
create or replace function public.email_inbound(p_provider text, p_local_part text, p_email jsonb, p_sender_aligned boolean)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_local text := lower(btrim(coalesce(p_local_part, '')));
  v_aligned boolean := coalesce(p_sender_aligned, false);
  v_provider text;
  v_route record;
  v_id text;
  v_from text;
  v_from_name text;
  v_reply text;
  v_reply_name text;
  v_sender text;
  v_name text;
  v_subject text;
  v_text text;
  v_at timestamptz;
  v_attachments integer;
  v_addresses text[];
  v_token text;
  v_result jsonb;
  v_lead uuid;
  v_contact uuid;
  v_message uuid;
  v_user_email text;
  v_rec record;
  v_entries integer := 0;
  v_n integer;
  v_state text;
  v_hint text;
  v_status text;
  -- the attachments (021550): the first BCC entry, and the uploads the webhook is handed
  v_activity uuid;
  v_first_activity uuid;
  -- owner (811) א: the record of the first BCC entry, named on every other entry of the same email
  v_first_lead uuid;
  v_first_contact uuid;
  v_uploads jsonb := '[]'::jsonb;
  -- owner (807) ב: a reply to a business that cannot write (read-only, suspended, waiting for deletion) is forwarded only
  v_unstored boolean := false;
  v_forwarded text;
begin
  if p_provider is null or p_provider !~ '^[a-z0-9_-]{1,30}$' then
    return jsonb_build_object('status', 'refused', 'reason', 'provider');
  end if;
  v_provider := p_provider || '_inbound';
  if jsonb_typeof(p_email) is distinct from 'object' then
    return jsonb_build_object('status', 'refused', 'reason', 'input');
  end if;
  v_id := btrim(coalesce(p_email ->> 'id', ''));
  if v_id !~ '^[!-~]{1,200}$' then
    return jsonb_build_object('status', 'refused', 'reason', 'input');
  end if;
  -- the limits are taken before this call by public.email_inbound_rate_take, in its own short transaction

  select * into v_route from app.email_inbound_route(v_local) limit 1;
  if v_route.organization_id is null or not v_route.active then
    -- one counter for the whole platform (counts only)
    perform app.email_inbound_unknown_note();
    return jsonb_build_object('status', 'unknown_address');
  end if;

  -- CAP-14's switch: while it is off a leads- address takes nothing (counted)
  if v_route.kind = 'intake' and not app.email_lead_intake_on() then
    perform app.email_inbound_drop_note(v_route.organization_id, 'intake_closed');
    return jsonb_build_object('status', 'intake_closed');
  end if;

  -- owner (807) ב: a reply (reply+) to a business that still exists, is not cancelled and cannot write is NOT stored on the
  -- record (no messages row) but IS forwarded to the person; BCC and leads- mail there stay refused (not stored)
  -- review 1 (021911): a reply (reply+) is taken under either inbound key, so a shared inbox's answers come back
  v_unstored := v_route.kind = 'reply'
                and (app.org_has_feature(v_route.organization_id, 'email_inbound')
                     or app.org_has_feature(v_route.organization_id, 'shared_inbox'))
                and not app.org_writable(v_route.organization_id) and app.email_reply_forward_open(v_route.organization_id);
  -- the plan key and the business's state
  -- EML-07: a shared inbox (inbox-) has its own plan key and takes mail like intake (app.org_takes_leads)
  if not v_unstored and (not (app.org_has_feature(v_route.organization_id,
                                                 case when v_route.kind = 'shared' then 'shared_inbox' else 'email_inbound' end)
                              or (v_route.kind = 'reply' and app.org_has_feature(v_route.organization_id, 'shared_inbox')))
     or (v_route.kind in ('intake', 'shared') and not app.org_takes_leads(v_route.organization_id))
     or (v_route.kind not in ('intake', 'shared') and not app.org_writable(v_route.organization_id))) then
    perform app.email_inbound_drop_note(v_route.organization_id, 'not_taken');
    return jsonb_build_object('status', 'not_taken');
  end if;

  -- EML-03: a BCC entry is written as the person, so its From must be proven (a From header alone is forgeable)
  if v_route.kind = 'bcc' and not v_aligned then
    perform app.email_inbound_drop_note(v_route.organization_id, 'unverified');
    return jsonb_build_object('status', 'unverified_sender');
  end if;

  v_from := app.email_inbound_address(p_email #> '{from,address}');
  v_from_name := app.email_inbound_line(p_email #> '{from,name}', 200);
  v_reply := app.email_inbound_address(p_email #> '{reply_to,address}');
  v_reply_name := app.email_inbound_line(p_email #> '{reply_to,name}', 200);
  v_subject := app.email_inbound_line(p_email -> 'subject', 255);
  v_text := app.email_inbound_text(p_email -> 'text', 20000);
  v_attachments := case when jsonb_typeof(p_email -> 'attachments') = 'number'
                        then least(1000::numeric, greatest(0::numeric, floor((p_email ->> 'attachments')::numeric)))::integer
                        else 0 end;
  v_at := app.email_inbound_time(p_email ->> 'date');

  begin
    -- once per business, provider, message and address (inside the block: a failed attempt can be tried again)
    insert into app.email_inbound_seen (organization_id, provider, provider_message_id, local_part)
    values (v_route.organization_id, v_provider, v_id, v_local)
    on conflict do nothing;
    get diagnostics v_n = row_count;
    if v_n = 0 then
      return jsonb_build_object('status', 'duplicate');
    end if;

    if v_route.kind in ('intake', 'shared') then
      -- CAP-14 and EML-07 (the same rules): the sender is the Reply-To address when present (a forwarded inquiry), else From
      v_sender := coalesce(v_reply, v_from);
      v_name := case when v_reply is not null then v_reply_name else v_from_name end;
      if v_sender is null then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      -- the sender counts as proven only when it IS the aligned From address: no Reply-To, or a Reply-To equal to From
      -- (alignment proves the From domain, never a Reply-To); otherwise unaligned for the attach decision and the record
      v_aligned := v_aligned and v_from is not null and (v_reply is null or v_reply = v_from);
      v_token := app.email_intake_form(v_route.organization_id);
      -- EML-07 (997) ב: a shared inbox's mail takes the inbox's own source through intake's path (app.intake_qr_source);
      -- null (or an error inside it) leaves the setting empty, so the email form's "אימייל" applies as before
      if v_route.kind = 'shared' then
        perform set_config('app.shared_inbox_source',
                           coalesce(app.shared_inbox_lead_source(v_route.organization_id, v_local)::text, ''), true);
      end if;
      if v_aligned then
        v_result := public.intake_submit(v_token, 'email',
                      jsonb_strip_nulls(jsonb_build_object(
                        'full_name', v_name,
                        'email', v_sender,
                        'message', nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''))),
                      null, 'email-inbound', false);
      else
        -- an unproven sender never attaches anything to an EXISTING lead or contact. Intake runs once with the text; when
        -- it answers 'duplicate' (its repeat path matched a record) that attempt is undone and intake runs again with no
        -- message, so the existing record gets only a bare inquiry entry and no text of the sender's
        begin
          v_result := public.intake_submit(v_token, 'email',
                        jsonb_strip_nulls(jsonb_build_object(
                          'full_name', v_name,
                          'email', v_sender,
                          'message', nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''))),
                        null, 'email-inbound', false);
          if v_result ->> 'status' = 'duplicate' then
            raise exception 'email intake again' using errcode = 'P0001', hint = 'email:bare_inquiry';
          end if;
        exception when others then
          get stacked diagnostics v_hint = pg_exception_hint;
          if v_hint is distinct from 'email:bare_inquiry' then
            raise;
          end if;
          v_result := public.intake_submit(v_token, 'email',
                        jsonb_strip_nulls(jsonb_build_object('full_name', v_name, 'email', v_sender)),
                        null, 'email-inbound', false);
          -- EML-07 (997) ב: the setting lives only around the intake calls
          perform set_config('app.shared_inbox_source', '', true);
          return jsonb_build_object('status', 'stored');
        end;
      end if;
      -- EML-07 (997) ב: the setting lives only around the intake calls
      perform set_config('app.shared_inbox_source', '', true);
      if v_result ->> 'contact_id' ~ '^[0-9a-f-]{36}$' then
        v_contact := (v_result ->> 'contact_id')::uuid;
      elsif v_result ->> 'lead_id' ~ '^[0-9a-f-]{36}$' then
        v_lead := (v_result ->> 'lead_id')::uuid;
      else
        raise exception 'email entry not stored' using errcode = 'P0001', hint = 'email:failed';
      end if;
      -- a record in the bin that intake answered gets nothing
      if (v_contact is not null and exists (select 1 from public.contacts c where c.organization_id = v_route.organization_id
                                               and c.id = v_contact and c.deleted_at is not null))
         or (v_contact is null and exists (select 1 from public.leads l where l.organization_id = v_route.organization_id
                                              and l.id = v_lead and l.deleted_at is not null)) then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
    elsif v_route.kind = 'reply' then
      -- EML-04: the record of the sent email's message row (it moves with conversions and merges)
      select m.lead_id, m.contact_id into v_lead, v_contact from public.messages m
       where m.organization_id = v_route.organization_id and m.job_id = v_route.job_id
         and m.channel = 'email' and m.direction = 'outbound';
      if v_lead is null and v_contact is null then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      if (v_contact is not null and not exists (select 1 from public.contacts c where c.organization_id = v_route.organization_id
                                                  and c.id = v_contact and c.deleted_at is null))
         or (v_lead is not null and not exists (select 1 from public.leads l where l.organization_id = v_route.organization_id
                                                  and l.id = v_lead and l.deleted_at is null)) then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      if v_unstored then
        -- (807) ב: nothing is kept on the record; the text waits server-only on the forward rows until their jobs end
        v_forwarded := app.email_reply_forward_send(v_route.organization_id, null, v_route.job_id,
                                                    encode(sha256(convert_to(substr(v_local, 7), 'UTF8')), 'hex'),
                                                    case when v_contact is null then v_lead end, v_contact, v_subject, v_text,
                                                    v_aligned, coalesce(v_reply, v_from));
        if v_forwarded = 'queued' then
          return jsonb_build_object('status', 'forwarded');
        end if;
        -- independent review: nobody got it, so nothing at all was kept (counted; the forward's own reason counted too)
        perform app.email_inbound_drop_note(v_route.organization_id, 'forward_none');
        return jsonb_build_object('status', 'not_kept');
      end if;
    else
      -- EML-03: only the person's own sent mail (From = their sign-in address, proven above), only while an active
      -- non-viewer member
      if not exists (select 1 from public.memberships m
                      where m.organization_id = v_route.organization_id and m.user_id = v_route.user_id
                        and m.status = 'active' and m.role <> 'viewer') then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      select lower(btrim(u.email)) into v_user_email from auth.users u where u.id = v_route.user_id;
      if v_from is null or v_user_email is null or v_from <> v_user_email then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      select coalesce(array_agg(distinct a), '{}') into v_addresses
        from (select app.email_inbound_address(x) as a
                from jsonb_array_elements(
                       case when jsonb_typeof(p_email -> 'to') = 'array' then p_email -> 'to' else '[]'::jsonb end
                       || case when jsonb_typeof(p_email -> 'cc') = 'array' then p_email -> 'cc' else '[]'::jsonb end) x
               limit 100) y
       where a is not null and a <> v_user_email;
      if cardinality(v_addresses) = 0 then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      for v_rec in
        select r.lead_id, r.contact_id from (
          select l.id as lead_id, null::uuid as contact_id, l.created_at from public.leads l
           where l.organization_id = v_route.organization_id and l.deleted_at is null and l.converted_at is null
             and lower(btrim(l.email)) = any (v_addresses)
          union
          select null::uuid, c.id, c.created_at from public.contacts c
           where c.organization_id = v_route.organization_id and c.deleted_at is null
             and (lower(btrim(c.email)) = any (v_addresses)
                  or c.id in (select ch.contact_id from public.contact_channels ch
                               where ch.organization_id = v_route.organization_id and ch.kind = 'email'
                                 and lower(btrim(ch.value)) = any (v_addresses)))
        ) r
        order by r.created_at desc, coalesce(r.lead_id, r.contact_id)
        limit 50
      loop
        exit when v_entries >= 20;
        -- a person's write on the record: only where the person may EDIT it (the edit rule, an edit share, the PRM-03
        -- edit scope)
        continue when not app.email_bcc_edit_ok(v_route.organization_id, v_rec.lead_id, v_rec.contact_id, v_route.user_id);
        insert into public.activities (organization_id, type, lead_id, contact_id, body, metadata, occurred_at, created_by)
        values (v_route.organization_id, 'email', v_rec.lead_id, v_rec.contact_id,
                left(app.ai_step_mention_plain(coalesce(
                  nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''), '(אימייל בלי תוכן)')), 10000),
                jsonb_build_object('kind', 'email_bcc', 'attachments', v_attachments)
                  -- owner (811) א: the files are kept once, on the first entry; every other entry of an email with attachments
                  -- names that entry and its record (server-written; the timeline links to it only for a reader of that record)
                  || case when v_first_activity is not null and coalesce(v_attachments, 0) > 0
                          then jsonb_build_object('attachments_on', jsonb_strip_nulls(jsonb_build_object(
                                 'activity_id', v_first_activity, 'lead_id', v_first_lead, 'contact_id', v_first_contact)))
                          else '{}'::jsonb end,
                v_at, v_route.user_id)
        returning id into v_activity;
        if v_first_activity is null then
          v_first_activity := v_activity;
          v_first_lead := v_rec.lead_id;
          v_first_contact := v_rec.contact_id;
        end if;
        v_entries := v_entries + 1;
      end loop;
      if v_entries = 0 then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      -- 021550: the attachments are kept once, as files of the first entry (the newest matching record), never per entry
      v_uploads := app.email_attachments_note(v_route.organization_id, null, v_first_activity, p_email -> 'attachment_files', true);
      if jsonb_array_length(v_uploads) > 0 then
        return jsonb_build_object('status', 'stored', 'entries', v_entries, 'uploads', v_uploads);
      end if;
      return jsonb_build_object('status', 'stored', 'entries', v_entries);
    end if;

    -- intake and reply: the email as an inbound message of the record, with its text and the sender's verdict
    insert into public.messages (organization_id, lead_id, contact_id, channel, direction, status, provider,
                                 provider_message_id, occurred_at)
    values (v_route.organization_id, case when v_contact is null then v_lead end, v_contact, 'email', 'inbound', 'received',
            v_provider, v_id, v_at)
    on conflict on constraint messages_provider_unique do nothing
    returning id into v_message;
    if v_message is null then
      -- the same provider message is already kept (another of our addresses took it): undo this attempt, keep nothing
      raise exception 'email already kept' using errcode = 'P0001', hint = 'email:duplicate';
    end if;
    insert into public.email_messages (organization_id, message_id, lead_id, contact_id, direction, subject, body,
                                       attachment_count, sender_verified, occurred_at)
    values (v_route.organization_id, v_message, case when v_contact is null then v_lead end, v_contact, 'inbound',
            v_subject, v_text, v_attachments, v_aligned, v_at);
    if v_route.kind = 'shared' then
      -- EML-07: the conversation goes to a member by the inbox's own assignment (its own exception block: never fails the email)
      perform app.shared_inbox_assign(v_route.organization_id, v_local, case when v_contact is null then v_lead end, v_contact);
    end if;
    if v_route.kind = 'reply' then
      -- owner (783) א: the reply also goes to the person's own mailbox (its own exception block; counted when nobody)
      -- owners (806) א, (808) ג: the customer's address goes with it as the forward's Reply-To (judged at compose)
      perform app.email_reply_forward_send(v_route.organization_id, v_message, v_route.job_id,
                                           encode(sha256(convert_to(substr(v_local, 7), 'UTF8')), 'hex'),
                                           null, null, null, null, v_aligned, coalesce(v_reply, v_from));
    end if;
    -- 021550: the attachments, as files of the record the message is kept on (the webhook uploads, then records each)
    -- delta review: a CAP-14 (leads-) email is never proven for the byte caps, whatever its alignment (any stranger's
    -- mailbox passes DMARC); an EML-04 reply is proven by the provider's raw DMARC verdict, since the reply token already
    -- limits who can write there
    v_uploads := app.email_attachments_note(v_route.organization_id, v_message, null, p_email -> 'attachment_files',
                                            v_route.kind = 'reply' and v_aligned);
    if jsonb_array_length(v_uploads) > 0 then
      return jsonb_build_object('status', 'stored', 'uploads', v_uploads);
    end if;
    return jsonb_build_object('status', 'stored');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
    if v_hint = 'email:duplicate' then
      return jsonb_build_object('status', 'duplicate');
    elsif v_hint = 'rate_limited' or v_state in ('40P01', '40001', '55P03') then
      v_status := 'retry';
    elsif v_hint = 'email:refused' then
      v_status := 'refused';
    elsif v_hint = 'email:ignored' then
      v_status := 'ignored';
    else
      v_status := 'failed';
      raise warning 'inbound email not stored (%): %', v_route.organization_id, v_state;
    end if;
  end;
  if v_status <> 'retry' then
    perform app.email_inbound_drop_note(v_route.organization_id, v_status);
  end if;
  return jsonb_build_object('status', v_status);
end;
$$;
revoke all on function public.email_inbound(text, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.email_inbound(text, text, jsonb, boolean) to service_role;
-- lead intake's exception to the server role's 8 seconds (owner (660) א)
alter function public.email_inbound(text, text, jsonb, boolean) set statement_timeout = '60s';

notify pgrst, 'reload schema';
