-- =============================================================================
-- 021386 CAPTCHA on the public forms only during a flood (CAP-12)
-- =============================================================================
-- Owner (509) א, 25 November 2026: Cloudflare Turnstile (verified by our server, src/features/auth/turnstile-server.ts) on
-- the public forms (the hosted lead form /f/<token>, the site widget's form, the business page's form, the business card's
-- form), shown ONLY during a flood. The database decides, from the counters intake_submit already keeps: the rows of
-- public.form_submissions (spam and too-large bodies included) of the form behind the link.
--
-- public.public_form_captcha_needed(kind, token, ip_hash): security definer, service_role only, read only, answers a
-- boolean and nothing else (unknown token, wrong kind = false, so it tells nothing a visitor could not learn from the form
-- itself). True when, in the last 10 minutes,
--   * the sender (the same keyed IP hash the submit route sends, scoped exactly as intake_submit sees it: as is for the
--     hosted form, app.site_widget_sender / app.business_card_sender / app.business_page_sender for the others) has
--     app.public_form_captcha_sender_at() = 5 submissions on that form (half of intake_submit's 10), or
--   * the form has app.public_form_captcha_form_at() = 50 submissions from anyone (intake_submit's own cap is 500 an hour).
-- Both reads use the existing index form_submissions_rate_idx (form_id, ip_hash, created_at desc) /
-- form_submissions_form_idx (form_id, created_at desc). Nothing is written. intake_submit and the four public functions
-- are unchanged.
-- No statement starts with drop; no delete; safe to run twice.

create or replace function app.public_form_captcha_sender_at() returns integer
language sql immutable
set search_path = ''
as $$ select 5 $$;
revoke all on function app.public_form_captcha_sender_at() from public, anon, authenticated, service_role;

create or replace function app.public_form_captcha_form_at() returns integer
language sql immutable
set search_path = ''
as $$ select 50 $$;
revoke all on function app.public_form_captcha_form_at() from public, anon, authenticated, service_role;

create or replace function public.public_form_captcha_needed(p_kind text, p_token text, p_ip_hash text default null)
returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_form   uuid;
  v_sender text;
  v_owner  uuid;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{32}$' then
    return false;
  end if;
  if p_kind = 'form' then
    select f.id into v_form from public.forms f where f.token = p_token and f.kind = 'form';
    v_sender := p_ip_hash;
  elsif p_kind = 'widget' then
    select w.id into v_owner from public.site_widgets w where w.token = p_token;
    select f.id into v_form from public.forms f
     where v_owner is not null and f.site_widget_id = v_owner and f.kind = 'widget';
    v_sender := app.site_widget_sender(v_owner, p_ip_hash);
  elsif p_kind = 'card' then
    select c.id into v_owner from public.business_cards c where c.token = p_token;
    select f.id into v_form from public.forms f
     where v_owner is not null and f.business_card_id = v_owner and f.kind = 'card';
    v_sender := app.business_card_sender(v_owner, p_ip_hash);
  elsif p_kind = 'page' then
    select b.id into v_owner from public.business_pages b where b.token = p_token;
    select f.id into v_form from public.forms f
     where v_owner is not null and f.business_page_id = v_owner and f.kind = 'page';
    v_sender := app.business_page_sender(v_owner, p_ip_hash);
  else
    return false;
  end if;
  if v_form is null then
    return false;
  end if;
  if v_sender is not null and (
    select count(*) from (
      select 1 from public.form_submissions s
       where s.form_id = v_form and s.ip_hash = v_sender and s.created_at > now() - interval '10 minutes'
       limit app.public_form_captcha_sender_at()
    ) x
  ) >= app.public_form_captcha_sender_at() then
    return true;
  end if;
  return (
    select count(*) from (
      select 1 from public.form_submissions s
       where s.form_id = v_form and s.created_at > now() - interval '10 minutes'
       limit app.public_form_captcha_form_at()
    ) x
  ) >= app.public_form_captcha_form_at();
end;
$$;
revoke all on function public.public_form_captcha_needed(text, text, text) from public, anon, authenticated;
grant execute on function public.public_form_captcha_needed(text, text, text) to service_role;
