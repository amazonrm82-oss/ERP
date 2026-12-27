-- =============================================================================
-- Backlog item 24 (owner, 25 December 2026): a quarterly reminder in the platform admin panel to re-check Meta's WhatsApp
-- cost on /admin/costs (1 January, April, July, October)
-- =============================================================================
-- Design (lead's choices): from the first day of each calendar quarter (Asia/Jerusalem, the platform's zone) the admin
-- dashboard and the costs page show the platform owner and finance a card until one of them marks the quarter as checked.
-- No email, no notice to businesses.
-- * app.platform_cost_reviews: one row per quarter that was checked (who, when). RLS on, no grants (schema app).
-- * public.platform_meta_cost_review(): the current quarter and whether it was checked (owner and finance, aal2 through
--   app.require_platform). A read; not logged.
-- * public.platform_meta_cost_checked(p_quarter): marks the quarter the card showed; refuses any quarter but the current one
--   (a page left open across a quarter's change never marks the new quarter; hint meta_cost:quarter). Marking twice keeps
--   the first mark. Logged in app.platform_log as 'meta_cost.checked' with the quarter.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

create table if not exists app.platform_cost_reviews (
  quarter    date primary key check (quarter = date_trunc('quarter', quarter)::date),
  checked_by uuid references auth.users (id) on delete set null,
  checked_at timestamptz not null default now()
);
comment on table app.platform_cost_reviews is
  'Backlog 24: the calendar quarters (Asia/Jerusalem) in which platform staff re-checked Meta''s WhatsApp cost';
alter table app.platform_cost_reviews enable row level security;
revoke all on app.platform_cost_reviews from public, anon, authenticated, service_role;

-- the current calendar quarter's first day in the platform's zone
create or replace function app.platform_current_quarter() returns date
language sql stable
set search_path = ''
as $$
  select date_trunc('quarter', (now() at time zone 'Asia/Jerusalem')::date)::date
$$;
revoke all on function app.platform_current_quarter() from public, anon, authenticated, service_role;

-- {quarter, checked, checked_at}: the card shows while checked is false
create or replace function public.platform_meta_cost_review() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_quarter date;
  v_at timestamptz;
begin
  perform app.require_platform(array['finance']);
  v_quarter := app.platform_current_quarter();
  select r.checked_at into v_at from app.platform_cost_reviews r where r.quarter = v_quarter;
  return jsonb_build_object('quarter', v_quarter, 'checked', v_at is not null, 'checked_at', v_at);
end;
$$;
revoke all on function public.platform_meta_cost_review() from public, anon;
grant execute on function public.platform_meta_cost_review() to authenticated;

create or replace function public.platform_meta_cost_checked(p_quarter date) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_quarter date;
  v_new integer;
begin
  perform app.require_platform(array['finance']);
  v_quarter := app.platform_current_quarter();
  if p_quarter is null or p_quarter <> v_quarter then
    raise exception 'only the current quarter can be marked' using errcode = '22023', hint = 'meta_cost:quarter';
  end if;
  insert into app.platform_cost_reviews (quarter, checked_by) values (v_quarter, auth.uid())
  on conflict (quarter) do nothing;
  get diagnostics v_new = row_count;
  if v_new > 0 then
    perform app.log_platform('meta_cost.checked', null, jsonb_build_object('quarter', v_quarter));
  end if;
end;
$$;
revoke all on function public.platform_meta_cost_checked(date) from public, anon;
grant execute on function public.platform_meta_cost_checked(date) to authenticated;
