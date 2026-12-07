-- =============================================================================
-- API-03: the purge of Idempotency-Keys older than 24 hours
-- =============================================================================
-- Its own small file because it holds a delete (the connector refuses one): the owner pastes it in the SQL Editor after
-- _public_api.sql, whose wrapper app.run_api_idempotency_purge() (pg_cron 'crm-api-idempotency-purge', hourly) calls this
-- function once it exists. A row holds a key id, the caller's Idempotency-Key, a request hash and the answer given (ids
-- and fields of one record). At most p_limit rows a run, oldest first. Safe to run twice.

create or replace function app.purge_api_idempotency(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select i.api_key_id, i.idem_key
      from app.api_idempotency i
     where i.created_at < now() - interval '24 hours'
     order by i.created_at
     limit greatest(coalesce(p_limit, 0), 0)
     for update skip locked
  )
  delete from app.api_idempotency i
   using gone g
   where i.api_key_id = g.api_key_id and i.idem_key = g.idem_key;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.purge_api_idempotency(integer) from public, anon, authenticated, service_role;
