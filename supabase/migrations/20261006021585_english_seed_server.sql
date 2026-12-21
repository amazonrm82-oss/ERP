-- =============================================================================
-- RVW-190 (weekly review 2026-12-11): the English DRAFT notice templates are seeded as the server
-- =============================================================================
-- app.seed_english_notice_templates (021465) runs inside the transaction of whoever woke it: a person who saved a lead or
-- contact preferring English (triggers contacts_zz_seed_english / leads_zz_seed_english), or a server seeder adding a Hebrew
-- marked template. Its message_templates inserts were audited with that person as the actor, as if they had added the
-- templates. Lead's choice: the seeded templates are the server's. The function is 021465's body with one change only: the
-- JWT claims (request.jwt.claims and request.jwt.claim.sub) are set aside right before the insert loop and put back right
-- after it, only when they were set (the pattern of 020940's create_quote and 021364's in-person deposit), so auth.uid() is
-- null for the inserts and their audit entries carry no actor. message_templates has no created_by column. The caps, the
-- 40-template room, the lock taken only right before an insert, app.english_template_seeds (once each) and the wording are
-- unchanged; every insert still sits in its own block and the two trigger wrappers still catch any error, so a seed never
-- fails the person's own write. A GUC set in a block that rolls back is rolled back with it, so the claims are never left
-- cleared after an error. Still not moved to the queue.
-- No statement starts with drop; nothing is deleted; safe to run twice.

-- p_kind / p_channel narrow the seed to one counterpart (null = every one); p_english_customer = the caller knows the
-- business has a customer who prefers English (the trigger on that customer's row)
create or replace function app.seed_english_notice_templates(p_org uuid, p_kind text default null, p_channel text default null,
                                                             p_english_customer boolean default false)
returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_added integer := 0;
  -- review 2: every path leaves 10 places for the Hebrew seeders and the owner
  v_room constant integer := 40;
  -- RVW-190: the JWT claims of the person whose save woke the seed, set aside around the inserts
  v_claims text;
  v_claim_sub text;
begin
  -- review 5: only a business that exists and can write
  if p_org is null or not coalesce(app.org_writable(p_org), false) then
    return 0;
  end if;
  -- delta review 3: a business already at the room returns at once
  if (select count(*) from public.message_templates t where t.organization_id = p_org) >= v_room then
    return 0;
  end if;
  -- review 4: nothing left to seed (each counterpart seeded once, or an English one held) = return before anything else
  if not exists (select 1 from app.english_notice_texts() e
                  where (p_kind is null or e.notice_kind = p_kind) and (p_channel is null or e.channel = p_channel)
                    and exists (select 1 from public.message_templates t
                                 where t.organization_id = p_org and t.notice_kind = e.notice_kind and t.channel = e.channel
                                   and t.locale <> 'en')
                    and not exists (select 1 from app.english_template_seeds s
                                     where s.organization_id = p_org and s.notice_kind = e.notice_kind and s.channel = e.channel)
                    and not exists (select 1 from public.message_templates t
                                     where t.organization_id = p_org and t.notice_kind = e.notice_kind and t.channel = e.channel
                                       and t.locale = 'en')) then
    return 0;
  end if;
  -- only a business with a live lead or contact who prefers English
  if not p_english_customer
     and not exists (select 1 from public.contacts c
                      where c.organization_id = p_org and c.preferred_locale = 'en' and c.deleted_at is null)
     and not exists (select 1 from public.leads l
                      where l.organization_id = p_org and l.preferred_locale = 'en' and l.deleted_at is null) then
    return 0;
  end if;
  -- an English marked template the business already holds counts as seeded
  insert into app.english_template_seeds (organization_id, notice_kind, channel)
  select distinct p_org, t.notice_kind, t.channel from public.message_templates t
   where t.organization_id = p_org and t.notice_kind is not null and t.locale = 'en'
  on conflict do nothing;
  -- RVW-190: the templates are the server's, not the person's whose save woke the seed: the inserts run with no person (no
  -- audit actor), the claims put back after the loop only when they were set (020940's create_quote, 021364's pattern)
  v_claims := current_setting('request.jwt.claims', true);
  v_claim_sub := current_setting('request.jwt.claim.sub', true);
  if v_claims is not null then
    perform set_config('request.jwt.claims', '', true);
  end if;
  if v_claim_sub is not null then
    perform set_config('request.jwt.claim.sub', '', true);
  end if;
  for v_row in
    select e.* from app.english_notice_texts() e
     where (p_kind is null or e.notice_kind = p_kind) and (p_channel is null or e.channel = p_channel)
       -- the counterpart of a Hebrew marked template the business holds
       and exists (select 1 from public.message_templates t
                    where t.organization_id = p_org and t.notice_kind = e.notice_kind and t.channel = e.channel and t.locale <> 'en')
       and not exists (select 1 from app.english_template_seeds s
                        where s.organization_id = p_org and s.notice_kind = e.notice_kind and s.channel = e.channel)
     order by e.n
  loop
    -- review 4: the cheap checks first, without the lock
    exit when (select count(*) from public.message_templates t where t.organization_id = p_org) >= v_room;
    -- a template of the business already holds the name: skipped until the next try
    continue when exists (select 1 from public.message_templates t where t.organization_id = p_org and lower(t.name) = lower(v_row.name));
    -- the cap's own lock (app.message_templates_cap), only right before an insert; the count judged again under it
    perform pg_advisory_xact_lock(hashtextextended('message_templates:' || p_org::text, 0));
    exit when (select count(*) from public.message_templates t where t.organization_id = p_org) >= v_room;
    -- delta review 2: judged again under the lock (another writer may have taken the name or seeded it meanwhile)
    continue when exists (select 1 from public.message_templates t where t.organization_id = p_org and lower(t.name) = lower(v_row.name));
    continue when exists (select 1 from app.english_template_seeds s
                           where s.organization_id = p_org and s.notice_kind = v_row.notice_kind and s.channel = v_row.channel);
    begin
      insert into public.message_templates (organization_id, name, channel, message_type, subject, body, locale, notice_kind,
                                            wording_version)
      values (p_org, v_row.name, v_row.channel, v_row.message_type, v_row.subject, v_row.body, 'en', v_row.notice_kind,
              'en-draft-1');
      insert into app.english_template_seeds (organization_id, notice_kind, channel)
      values (p_org, v_row.notice_kind, v_row.channel)
      on conflict do nothing;
      v_added := v_added + 1;
    exception when others then
      raise warning 'English template % not seeded for business % (SQLSTATE %)', v_row.n, p_org, sqlstate;
    end;
  end loop;
  if v_claims is not null then
    perform set_config('request.jwt.claims', v_claims, true);
  end if;
  if v_claim_sub is not null then
    perform set_config('request.jwt.claim.sub', v_claim_sub, true);
  end if;
  return v_added;
end;
$$;
revoke all on function app.seed_english_notice_templates(uuid, text, text, boolean) from public, anon, authenticated, service_role;
