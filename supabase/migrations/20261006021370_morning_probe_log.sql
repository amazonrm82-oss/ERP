-- TEMP-DOC06-PROBE (owner (500) א, 24 November 2026): the platform owner's one-off Morning sandbox probe
-- (/admin/morning-probe) writes one line to app.platform_log when it starts and one when it ends, ids and outcome codes only:
-- the business id, Morning's client id and document ids, and each step's outcome (with Morning's HTTP status). Never a key,
-- a token, a name, an amount or anything Morning answered beyond those ids. The probe's start line is written with the
-- person's own session BEFORE the stored key is touched, so the database confirms the caller is the platform owner with aal2.
-- Remove after DOC-06 sandbox checks are verified (a later migration revokes the grant; the log lines stay, append-only).
-- Safe to run twice.

create or replace function public.platform_log_morning_probe(
  p_org uuid,
  p_phase text,
  p_result text,
  p_client_id text,
  p_document_ids text[],
  p_steps jsonb
) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_key text;
  v_value jsonb;
begin
  perform app.require_platform(array['owner']);
  if p_org is null or p_phase is null or p_phase not in ('start', 'end') then
    raise exception 'morning probe: bad arguments' using errcode = '22023';
  end if;
  if p_result is not null and p_result !~ '^[a-z_]{1,40}$' then
    raise exception 'morning probe: bad result' using errcode = '22023';
  end if;
  if p_client_id is not null and p_client_id !~ '^[A-Za-z0-9-]{1,64}$' then
    raise exception 'morning probe: bad client id' using errcode = '22023';
  end if;
  if p_document_ids is not null
     and (cardinality(p_document_ids) > 4
          or exists (select 1 from unnest(p_document_ids) d where d is null or d !~ '^[A-Za-z0-9-]{1,64}$')) then
    raise exception 'morning probe: bad document ids' using errcode = '22023';
  end if;
  if p_steps is not null then
    if jsonb_typeof(p_steps) <> 'object' then
      raise exception 'morning probe: bad steps' using errcode = '22023';
    end if;
    for v_key, v_value in select e.key, e.value from jsonb_each(p_steps) e loop
      if v_key not in ('client_create', 'invoice', 'invoice_read', 'receipt', 'receipt_retry', 'receipt_read',
                       'invoice_pdf', 'receipt_pdf', 'client_delete', 'client_deactivate')
         or jsonb_typeof(v_value) <> 'string'
         or (v_value #>> '{}') !~ '^(ok|refused|failed|skipped|aborted)(:[0-9]{3})?$' then
        raise exception 'morning probe: bad steps' using errcode = '22023';
      end if;
    end loop;
  end if;
  perform app.log_platform('morning_probe.' || p_phase, p_org,
    jsonb_strip_nulls(jsonb_build_object(
      'result', p_result,
      'client_id', p_client_id,
      'document_ids', case when p_document_ids is null then null else to_jsonb(p_document_ids) end,
      'steps', p_steps)));
end;
$$;
revoke all on function public.platform_log_morning_probe(uuid, text, text, text, text[], jsonb) from public, anon;
grant execute on function public.platform_log_morning_probe(uuid, text, text, text, text[], jsonb) to authenticated;
