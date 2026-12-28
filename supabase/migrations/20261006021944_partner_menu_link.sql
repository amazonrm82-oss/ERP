-- =============================================================================
-- CHN-04, the owner's answer of 28 December 2026: (1023) ב
-- =============================================================================
-- (1023) ב: no extra screen on entry; the partner page (/app/partner) is reached from a link in the account menu, shown only to
-- a person whose account the platform owner linked to a partner. public.is_partner() (security definer, stable,
-- authenticated): true only when an app.partners row names auth.uid() (an index read, partners_user_idx); false with no session.
-- A boolean about the caller only; no row of anyone. No destructive statement, no escaped code point; safe to run twice.

create or replace function public.is_partner() returns boolean
language sql stable security definer
set search_path = ''
as $$
  select auth.uid() is not null and exists (select 1 from app.partners p where p.user_id = auth.uid())
$$;
revoke all on function public.is_partner() from public, anon;
grant execute on function public.is_partner() to authenticated;
