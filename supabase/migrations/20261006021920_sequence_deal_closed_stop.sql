-- =============================================================================
-- Owner (992) ב: a contact's enrollment stops on a deal closed won or lost, not on any stage move
-- =============================================================================
-- app.sequence_stop_reason (021914's body): for a contact, the status stop holds only when one of the contact's live deals is
-- in a won or lost stage and was closed (deals.closed_at) after the enrollment; the stop reason is 'deal_closed'. A lead's
-- status stop is unchanged. The stop_reason column takes any short code (its check is a pattern). Safe to run twice; no statement starts
-- with drop, no row is deleted.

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
    -- owner (992) ב: only a deal of the contact closed won or lost after the enrollment (not any stage move)
    if p_seq.stop_on_status and exists (
         select 1 from public.deals d
           join public.stages st on st.organization_id = d.organization_id and st.id = d.stage_id
          where d.organization_id = p_enr.organization_id and d.contact_id = p_enr.contact_id and d.deleted_at is null
            and st.kind in ('won', 'lost') and d.closed_at > p_enr.enrolled_at) then
      return 'deal_closed';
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
