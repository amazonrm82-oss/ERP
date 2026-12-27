-- =============================================================================
-- CNS-11 follow-up, owner's answer (950) ב of 27 December 2026: support staff hold a business's sending too
-- =============================================================================
-- (950) ב: support can stop a business's sending at night without waiting for the platform owner. public.platform_set_sending_hold
-- (021705's body; the latest) lets the platform owner AND support (app.require_platform(array['support']): aal2 as every
-- platform_* function) place or release the hold; finance and readonly still only read it (public.platform_sending_hold).
-- Every change is logged in app.platform_log as before (sending_hold.set | sending_hold.release, with the reason; the actor
-- is the log's own staff column) and the hold's changed_by names who changed it. Every other line unchanged. Safe to run twice.

create or replace function public.platform_set_sending_hold(p_org uuid, p_held boolean, p_reason text) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
  v_current boolean;
begin
  -- (950) ב: the platform owner and support (app.require_platform always lets the owner in; aal2 required)
  perform app.require_platform(array['support']);
  if p_held is null or char_length(v_reason) not between 1 and 500 then
    raise exception 'a state and a reason (1..500) are required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations o where o.id = p_org) then
    raise exception 'organization not found' using errcode = 'P0002';
  end if;
  select h.held into v_current from app.platform_sending_holds h where h.organization_id = p_org for update;
  if v_current is null and p_held then
    insert into app.platform_sending_holds (organization_id, held, reason, held_at, changed_by)
    values (p_org, true, v_reason, now(), auth.uid())
    on conflict (organization_id) do nothing;
    if found then
      perform app.log_platform('sending_hold.set', p_org, jsonb_build_object('reason', v_reason));
      return jsonb_build_object('held', true, 'changed', true);
    end if;
    select h.held into v_current from app.platform_sending_holds h where h.organization_id = p_org for update;
  end if;
  if coalesce(v_current, false) = p_held then
    return jsonb_build_object('held', p_held, 'changed', false);
  end if;
  -- a new hold starts its own clock (held_at now, no release); a release keeps the start and stamps its end
  update app.platform_sending_holds
     set held = p_held, reason = v_reason, changed_by = auth.uid(), changed_at = now(),
         held_at = case when p_held then now() else held_at end,
         released_at = case when p_held then null else now() end
   where organization_id = p_org;
  perform app.log_platform(case when p_held then 'sending_hold.set' else 'sending_hold.release' end, p_org,
    jsonb_build_object('reason', v_reason));
  return jsonb_build_object('held', p_held, 'changed', true);
end;
$$;
revoke all on function public.platform_set_sending_hold(uuid, boolean, text) from public, anon;
grant execute on function public.platform_set_sending_hold(uuid, boolean, text) to authenticated;

notify pgrst, 'reload schema';
