-- =============================================================================
-- HEB-07 follow-up: the unsubscribe and preferences pages (CNS-09 / CNS-10) in the customer's language
-- =============================================================================
-- Owner (533) ב: a customer who prefers English sees the pages a business sends them in English. 021464 and 021466 did it
-- for the quote, order, signature, statement, document and booking-manage pages and listed "English unsubscribe and
-- preferences pages" as a follow-up. This file is that follow-up, by 021466's pattern:
--
-- * app.consent_preference_links keeps the language of its customer in a server-only column `customer_locale` ('he' |
--   'en', null = not known yet; schema app, no grants). A BEFORE INSERT OR UPDATE trigger sets it from the live person
--   (app.customer_locale_live with the link's contact, else its lead; null when the record is gone) whenever one is found,
--   and otherwise keeps what it held. Like 021466 it runs only when it can matter: when the link is made, on an update while
--   the link holds no language yet (a view counts one call on the link row, so an older link fills on its next view), and
--   when the person's language changes (AFTER UPDATE OF preferred_locale triggers on contacts and leads touch that
--   person's link rows, at most three per record: one per channel, under app.customer_locale_refresh). A purge or a merge
--   empties the link's record (on delete set null), and the link keeps answering in the language it kept.
-- * public.consent_preferences_public (021221's body) answers one more key, `locale`, from app.customer_locale_kept: the
--   live person's language while one is found, else the link's kept one, else Hebrew. Nothing else in its answer changes;
--   the rate-limited answer is unchanged. public.consent_preferences_submit is NOT changed (as the decide functions of the
--   other pages, it answers statuses only; the RFC 8058 one-click post keeps its plain answer).
--
-- Links made before this file hold no language until their next update (no rows are rewritten here).
-- No statement starts with drop; nothing is deleted; every statement is safe to run twice.

alter table app.consent_preference_links add column if not exists customer_locale text check (customer_locale in ('he', 'en'));

create or replace function app.consent_preference_links_keep_locale() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  new.customer_locale := coalesce(
    case when new.contact_id is not null or new.lead_id is not null
         then app.customer_locale_live(new.organization_id, new.contact_id, new.lead_id, null) end,
    new.customer_locale);
  return new;
end;
$$;
revoke all on function app.consent_preference_links_keep_locale() from public, anon, authenticated, service_role;
create or replace trigger consent_preference_links_keep_locale before insert or update on app.consent_preference_links
  for each row when (new.customer_locale is null or current_setting('app.customer_locale_refresh', true) = 'on')
  execute function app.consent_preference_links_keep_locale();

-- a person's language changed: their preference links look again (one per channel, so at most three a record)
create or replace function app.consent_preference_links_refresh_locale(p_org uuid, p_contact uuid, p_lead uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_lock_timeout text := current_setting('lock_timeout');
begin
  perform set_config('app.customer_locale_refresh', 'on', true);
  perform set_config('lock_timeout', '2s', true);
  begin
    if p_contact is not null then
      update app.consent_preference_links l set customer_locale = l.customer_locale
       where l.organization_id = p_org and l.contact_id = p_contact;
    end if;
    if p_lead is not null then
      update app.consent_preference_links l set customer_locale = l.customer_locale
       where l.organization_id = p_org and l.lead_id = p_lead;
    end if;
  exception
    when others then
      -- as 021466 (review N5): a lock wait past 2 s or a deadlock skips the refresh and keeps the person's save; the live
      -- person still decides on the page, and the kept language follows on the next change
      raise warning 'consent_preference_links_refresh_locale: % (business %)', sqlstate, p_org;
  end;
  perform set_config('lock_timeout', v_lock_timeout, true);
  perform set_config('app.customer_locale_refresh', '', true);
end;
$$;
revoke all on function app.consent_preference_links_refresh_locale(uuid, uuid, uuid) from public, anon, authenticated, service_role;

create or replace function app.contacts_preference_links_locale() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.consent_preference_links_refresh_locale(new.organization_id, new.id, null);
  return null;
end;
$$;
revoke all on function app.contacts_preference_links_locale() from public, anon, authenticated, service_role;
create or replace trigger contacts_zz_preference_links_locale after update of preferred_locale on public.contacts
  for each row when (old.preferred_locale is distinct from new.preferred_locale)
  execute function app.contacts_preference_links_locale();

create or replace function app.leads_preference_links_locale() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.consent_preference_links_refresh_locale(new.organization_id, null, new.id);
  return null;
end;
$$;
revoke all on function app.leads_preference_links_locale() from public, anon, authenticated, service_role;
create or replace trigger leads_zz_preference_links_locale after update of preferred_locale on public.leads
  for each row when (old.preferred_locale is distinct from new.preferred_locale)
  execute function app.leads_preference_links_locale();

-- ----------------------------------------------------------------------------
-- The page's ONE read: 021221's body; HEB-07 adds `locale` (the live person's, else the link's kept one, else Hebrew)
-- ----------------------------------------------------------------------------
create or replace function public.consent_preferences_public(p_token text, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_token app.consent_preference_tokens;
  v_org public.organizations;
  v_built_with boolean;
  v_channels jsonb;
  v_full boolean := false;
  v_row record;
  v_link app.consent_preference_links;
begin
  v_token := app.consent_preference_find(p_token);
  if not app.consent_preference_count(v_token.link_id, p_ip_hash) then
    return jsonb_build_object('rate_limited', true);
  end if;
  v_channels := '[]'::jsonb;
  -- review 1: the token's own channel only; the page never tells which other channels hold an address
  for v_row in select * from app.consent_preference_channels(v_token) c where c.own loop
    v_full := v_row.full_page;
    -- the channel and its state only: never the address or its hash
    v_channels := v_channels || jsonb_build_array(jsonb_build_object(
      'channel', v_row.channel, 'state', v_row.state, 'can_turn_on', v_row.can_turn_on));
  end loop;
  select * into v_org from public.organizations o where o.id = v_token.organization_id;
  begin
    v_built_with := coalesce(app.show_built_with(v_token.organization_id), true);
  exception when others then
    v_built_with := true;
  end;
  -- HEB-07: the link's record (by the link's own business) and the language it kept; only the language leaves
  select * into v_link from app.consent_preference_links l
   where l.id = v_token.link_id and l.organization_id = v_token.organization_id;
  -- the business's display name and brand, and the channels: nothing about the person or the record
  return jsonb_build_object(
    'business', v_org.name,
    'brand', jsonb_build_object('logo', v_org.logo_path, 'color', v_org.brand_color),
    'built_with', v_built_with,
    'channel', v_token.channel,
    'full', v_full,
    -- owner (250) ב, (232) א: a staff link past its 7 days only unsubscribes; the page says so (as for an older link)
    'unsubscribe_only', v_full and app.consent_preference_staff_closed(v_token),
    'channels', v_channels,
    'locale', app.customer_locale_kept(v_token.organization_id, v_link.contact_id, v_link.lead_id, null, v_link.customer_locale));
end;
$$;
revoke all on function public.consent_preferences_public(text, text) from public, anon, authenticated;
grant execute on function public.consent_preferences_public(text, text) to service_role;
