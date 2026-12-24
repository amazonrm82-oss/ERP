-- =============================================================================
-- BIZ-06 completion: scanning a document (lead's choices; owner questions in DECISIONS.md)
-- =============================================================================
-- Beside the business card scan (021489), a photo of a document (an order form, a letter, a filled inquiry form) becomes
-- proposed fields of a NEW lead or contact for the person to confirm, including the inquiry's text for a lead's message
-- field. Same path as the card scan: runAiAction with the person's own session, the image in memory only, never stored,
-- logged or written to public.ai_usage_log; nothing is saved until the person saves the create form.
--
-- Owner (866) ב (24 December 2026): a document scan weighs 2 credits (an image of a page costs about twice a short text
-- action). app.ai_action_credits() is 021489's body with "document_scan": 2 added; every other key is unchanged
-- (tests/unit/ai-layer.test.ts compares it with AI_ACTIONS). This departs from 021627's "every action weighs 1", so:
-- * public.ai_credit_take (021627's body, two changes): when the included credits do not cover the weight, the whole weight is
--   drawn from the bought balance as before; when neither covers it but some credits are left, the refusal is
--   'ai:credits_short' ("the credits left do not cover this action"), not "used up"; and the month is marked warned (100%)
--   by a bought action only when nothing included is left, so the last included credit's use still judges the stop notice.
-- * app.ai_credit_notice (021627's body): the 0 notice of the bought balance says "AI stops" only when nothing included is
--   left this month; else it says how many included credits remain and that a heavier action will not run.
-- ai_credit_draw, ai_credit_refund, ai_usage_finish and app.ai_usage_expire already move each row's own weight (unchanged).
-- public.ai_usage_log.action is checked only by its shape ('^[a-z_]{1,40}$'), so no constraint changes.
-- Safe to run twice.

create or replace function app.ai_action_credits() returns jsonb
language sql immutable
set search_path = ''
as $$
  select '{
    "record_summary": 1,
    "draft_message": 1,
    "extract_fields": 1,
    "voice_note": 1,
    "setup_suggest": 1,
    "import_suggest": 1,
    "next_actions": 1,
    "automation_draft": 1,
    "card_scan": 1,
    "document_scan": 2
  }'::jsonb
$$;
revoke all on function app.ai_action_credits() from public, anon, authenticated, service_role;

-- owner (866) ב: the 0 notice says "AI stops" only when nothing included is left this month
create or replace function app.ai_credit_notice(p_org uuid, p_kind text, p_balance integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_title text;
  v_body text;
  v_count integer := 0;
  v_quota numeric;
  v_used integer;
  v_left integer;
begin
  if p_kind = 'low' then
    v_title := 'נשארו מעט קרדיטי AI שנרכשו';
    v_body := 'נשארו ' || p_balance || ' קרדיטי AI שנרכשו. כשהם והקרדיטים הכלולים בחבילה החודש נגמרים, פעולות ה-AI נעצרות. '
              || 'רכישת קרדיטים: "הגדרות > חבילה ושימוש".';
  elsif p_kind = 'zero' then
    -- 021629 (owner (866) ב): an action of 2 may be charged to the bought balance while the month still holds 1 included
    -- credit; then "AI stops" would not be true. The stop wording (857 ג) only when nothing included is left.
    v_quota := app.ai_credit_quota(p_org);
    select coalesce((select u.credits from app.ai_usage_months u where u.organization_id = p_org and u.month = app.ai_month(p_org)), 0)
      into v_used;
    v_left := case when v_quota is null then null else greatest(trunc(v_quota)::integer - v_used, 0) end;
    if v_left is not null and v_left >= 1 then
      v_title := 'הקרדיטים שנרכשו נגמרו';
      v_body := 'נגמרו קרדיטי ה-AI שנרכשו. נשארו ' || v_left || ' קרדיטים כלולים בחבילה החודש: הם מכסים פעולות שדורשות עד '
                || v_left || ' קרדיטים, ופעולה שדורשת יותר לא תרוץ. רכישת קרדיטים: "הגדרות > חבילה ושימוש".';
    else
      v_title := 'קרדיטי ה-AI של החודש נגמרו';
      v_body := 'נגמרו גם הקרדיטים הכלולים בחבילה החודש וגם הקרדיטים שנרכשו, ולכן פעולות ה-AI נעצרות עד תחילת החודש הבא, '
                || 'עד רכישת קרדיטים או עד הגדלת החבילה: "הגדרות > חבילה ושימוש".';
    end if;
  else
    return 0;
  end if;
  insert into public.notifications (organization_id, user_id, type, title, body)
  select m.organization_id, m.user_id, 'system', v_title, v_body
    from public.memberships m
   where m.organization_id = p_org and m.status = 'active' and m.role = 'owner';
  get diagnostics v_count = row_count;
  return v_count;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'ai_credit_notice: % (business %)', sqlstate, p_org;
    return 0;
end;
$$;
revoke all on function app.ai_credit_notice(uuid, text, integer) from public, anon, authenticated, service_role;

-- owner (866) ב: a refusal that names a short balance, and the 100% mark only when nothing included is left
create or replace function public.ai_credit_take(p_org uuid, p_action text, p_input_trimmed boolean default false) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role public.membership_role;
  v_credits integer;
  v_quota numeric;
  v_month date;
  v_row app.ai_usage_months%rowtype;
  v_used integer;
  v_id uuid;
  v_title text;
  v_token text;
  v_recent integer;
  v_bought boolean;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  v_role := app.membership_role(p_org);
  if v_role is null or v_role = 'viewer' then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the business is read-only' using errcode = 'P0001', hint = 'ai:read_only';
  end if;
  if not app.ai_enabled(p_org) then
    raise exception 'AI is switched off in this business' using errcode = 'P0001', hint = 'ai:off';
  end if;
  -- (714) ב: nothing runs before the AI subprocessor entry is in force
  if not app.ai_processor_in_force() then
    raise exception 'AI opens once its subprocessor entry is in force' using errcode = 'P0001', hint = 'ai:not_yet';
  end if;
  v_credits := (app.ai_action_credits() ->> coalesce(p_action, ''))::integer;
  if v_credits is null then
    raise exception 'unknown AI action' using errcode = '22023', hint = 'ai:action';
  end if;

  -- review L2: at most app.ai_rate_per_hour() actions a person an hour in a business (one decision per person); every
  -- row counts, an expired one included
  perform pg_advisory_xact_lock(hashtextextended('ai_rate:' || p_org::text || ':' || auth.uid()::text, 0));
  select count(*) into v_recent from public.ai_usage_log l
   where l.organization_id = p_org and l.user_id = auth.uid() and l.created_at > now() - interval '1 hour';
  if v_recent >= app.ai_rate_per_hour() then
    raise exception 'too many AI actions this hour' using errcode = 'P0001', hint = 'ai:rate';
  end if;

  -- (715) ב: the business's unfinished reservations older than 10 minutes go back to their months first
  perform app.ai_usage_expire(p_org, 200);

  v_quota := app.ai_credit_quota(p_org);
  v_month := app.ai_month(p_org);
  insert into app.ai_usage_months (organization_id, month) values (p_org, v_month)
  on conflict (organization_id, month) do nothing;
  select * into v_row from app.ai_usage_months
   where organization_id = p_org and month = v_month for update;

  -- BIL-13 (021627, owner (822) א): the plan's included credits of the month first, with the action's weight; when they do
  -- not cover it, the action's weight is drawn from the bought balance (below, once the usage row exists)
  v_bought := v_quota is not null and v_row.credits + v_credits > v_quota;
  if v_bought then
    v_used := v_row.credits;
  else
    update app.ai_usage_months set credits = credits + v_credits
     where organization_id = p_org and month = v_month
    returning credits into v_used;
  end if;

  -- review H1: a one-time token for the server's finish; only its SHA-256 is kept
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into public.ai_usage_log (organization_id, user_id, action, credits, month, input_trimmed, finish_token_sha256, paid_from)
  values (p_org, auth.uid(), p_action, v_credits, v_month, coalesce(p_input_trimmed, false),
          encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), case when v_bought then 'bought' else 'plan' end)
  returning id into v_id;
  if v_bought and not app.ai_credit_draw(p_org, v_id, v_credits) then
    -- 021629 (owner (866) ב, an action may weigh more than 1): when some credits are left (included this month or bought)
    -- but not enough for this action's weight, the refusal says so; lighter actions still run
    if (v_quota is not null and trunc(v_quota) - v_row.credits >= 1)
       or coalesce((select b.balance from app.ai_credit_balances b where b.organization_id = p_org), 0) >= 1 then
      raise exception 'the credits left do not cover this AI action' using errcode = 'P0001', hint = 'ai:credits_short';
    end if;
    raise exception 'the monthly AI credits are used up' using errcode = 'P0001', hint = 'limit:ai_credits';
  end if;
  -- delta review: an action paid from bought credits means the month's included credits no longer cover it; the month is
  -- marked as warned (the 100% rule), and the stop notice goes from app.ai_credit_move only when the balance reaches 0 (857 ג).
  -- The month row is already held, so the lock order stays month row then balance row.
  -- 021629: only when nothing of the month's included credits is left (an action of 2 may be paid from bought credits while
  -- 1 included credit is still there; that credit's use then reaches 100% and judges the stop notice as usual)
  if v_bought and v_row.warned_100_at is null and trunc(v_quota) - v_row.credits < 1 then
    update app.ai_usage_months set warned_100_at = now(), warned_80_at = coalesce(warned_80_at, now())
     where organization_id = p_org and month = v_month;
  end if;

  -- the owners and admins hear once at 80% and once at 100% of the month's quota
  if not v_bought and v_quota is not null and v_quota > 0 then
    v_title := null;
    if v_used >= v_quota and v_row.warned_100_at is null then
      update app.ai_usage_months set warned_100_at = now(), warned_80_at = coalesce(warned_80_at, now())
       where organization_id = p_org and month = v_month;
      -- BIL-13 (857) ג: "actions stop" only when no bought credit is left either; else no notice (856's covers them)
      if coalesce((select b.balance from app.ai_credit_balances b where b.organization_id = p_org), 0) = 0 then
        v_title := 'קרדיטי ה-AI של החודש נגמרו';
      end if;
    elsif v_used >= ceil(v_quota * 0.8) and v_row.warned_80_at is null then
      update app.ai_usage_months set warned_80_at = now()
       where organization_id = p_org and month = v_month;
      v_title := 'נוצלו 80% מקרדיטי ה-AI של החודש';
    end if;
    if v_title is not null then
      insert into public.notifications (organization_id, user_id, type, title, body)
      select p_org, m.user_id, 'system', v_title,
             'נוצלו ' || v_used || ' מתוך ' || trunc(v_quota)::bigint || ' קרדיטים החודש. כשהם נגמרים, פעולות ה-AI נעצרות עד תחילת החודש הבא או עד הגדלת החבילה.'
        from public.memberships m
       where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin');
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'usage_id', v_id,
    'finish_token', v_token,
    'credits', v_credits,
    'paid_from', case when v_bought then 'bought' else 'plan' end,
    'credits_left', case when v_quota is null then null else greatest(trunc(v_quota)::bigint - v_used, 0) end,
    'bought_left', coalesce((select b.balance from app.ai_credit_balances b where b.organization_id = p_org), 0));
end;
$$;
revoke all on function public.ai_credit_take(uuid, text, boolean) from public, anon;
grant execute on function public.ai_credit_take(uuid, text, boolean) to authenticated;
