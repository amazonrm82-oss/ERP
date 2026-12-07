-- =============================================================================
-- Weekly review of 7 December 2026: RVW-167 (the closed-for-an-hour notice of a team booking page)
-- =============================================================================
-- RVW-167 (low): app.booking_page_close_check (021436's body) told the team's own members flagged is_manager and the
-- owners, while the page is managed by the managers by role of its team or of a team above it and by admins. The notice
-- now goes to the page's rep (a rep page), the managers app.booking_team_page_managers (021444) names (a team page), and
-- the active owners and admins. A notice only; nothing else changes.
-- Every statement is safe to run twice; no statement deletes.

-- 021436's body; RVW-167 (marked)
create or replace function app.booking_page_close_check(p_page public.booking_pages) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if (select count(*) from app.booking_requests r
       where r.page_id = p_page.id and r.outcome = 'refused' and r.created_at > now() - interval '1 hour') < 200 then
    return;
  end if;
  insert into app.booking_page_closures as c (page_id, organization_id, closed_until)
  values (p_page.id, p_page.organization_id, now() + interval '1 hour')
  on conflict (page_id) do update set closed_until = excluded.closed_until, created_at = now()
   where c.closed_until <= now();
  if not found then
    return;
  end if;
  insert into public.notifications (organization_id, user_id, type, title, body)
  select p_page.organization_id, u.user_id, 'system', 'דף קביעת תור נסגר לשעה',
         left('הדף "' || p_page.title || '" קיבל הרבה ניסיונות קביעה שנכשלו בזמן קצר, ולכן נסגר לשעה. '
              || 'אחרי שעה הוא ייפתח שוב מעצמו.', 1000)
    from (select p_page.user_id as user_id
          union
          -- RVW-167: the managers who manage the team page (021444's rule: managers by role of the team or a team above it)
          select x.user_id from app.booking_team_page_managers(p_page.organization_id, p_page.team_id) as x(user_id)
           where p_page.team_id is not null
          union
          -- RVW-167: owners and admins
          select m.user_id from public.memberships m
           where m.organization_id = p_page.organization_id and m.role in ('owner', 'admin') and m.status = 'active') u
   where u.user_id is not null;
end;
$$;
revoke all on function app.booking_page_close_check(public.booking_pages) from public, anon, authenticated, service_role;
