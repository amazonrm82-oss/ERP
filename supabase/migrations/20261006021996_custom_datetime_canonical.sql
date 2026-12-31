-- =============================================================================
-- LST-05 completion (review of lane/w6-gap-flt): a custom date with time is stored in one canonical form
-- =============================================================================
-- The list filter compares a custom datetime value as text (PostgREST cannot cast custom_fields->>key), so a value must
-- be stored the way the app writes it: JavaScript's toISOString(), UTC with milliseconds ("2026-07-01T07:00:00.000Z").
-- The database accepts any text that reads as a timestamptz (app.custom_value_ok), so the public API and an automation's
-- literal could store "2026-07-01 10:00+03" and the list would judge it by its text.
--
-- * app.custom_datetime_canonical() (trigger, definer, no grants): on insert, and on an update for keys whose value
--   changed, a string value of a datetime field of the row's business and record type that reads as a timestamptz, is
--   at most 40 characters (app.custom_value_ok's cap: a longer text is still refused by the check) and falls in years
--   1..9999 is rewritten as to_char(v at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'); anything else is left for
--   the check to judge. An unchanged stored value is never touched, so an unrelated update never trips a read-only field.
-- * Triggers <table>_cf_zz_datetime_canonical on leads, contacts, companies, deals and products: BEFORE insert or update
--   of custom_fields; by name after *_cf_defaults and *_cf_merge (a {"$merge"} patch is expanded first) and before
--   *_custom_fields_check, so the check and every later trigger see the canonical value. They see every write, the
--   server's included (only session_replication_role = replica skips them).
-- Existing rows are not rewritten (a bulk rewrite needs the owner); the hosted project held no datetime field when this
-- was written. Test 635.
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

create or replace function app.custom_datetime_canonical() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_object text;
  v_key text;
  v_value jsonb;
  v_ts timestamptz;
  v_out jsonb;
begin
  if new.custom_fields is null or jsonb_typeof(new.custom_fields) <> 'object' or new.custom_fields = '{}'::jsonb then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.custom_fields is not distinct from old.custom_fields then
    return new;
  end if;
  v_object := case tg_table_name when 'leads' then 'lead' when 'contacts' then 'contact' when 'companies' then 'company'
                                 when 'deals' then 'deal' when 'products' then 'product' end;
  if v_object is null then
    return new;
  end if;
  v_out := new.custom_fields;
  for v_key in
    select f.key from public.field_definitions f
     where f.organization_id = new.organization_id and f.object_type = v_object and f.field_type = 'datetime'
       and new.custom_fields ? f.key
  loop
    v_value := new.custom_fields -> v_key;
    if jsonb_typeof(v_value) <> 'string' or char_length(v_value #>> '{}') > 40 then
      continue;
    end if;
    if tg_op = 'UPDATE' and old.custom_fields is not null and jsonb_typeof(old.custom_fields) = 'object'
       and (old.custom_fields -> v_key) is not distinct from v_value then
      continue;
    end if;
    begin
      v_ts := (v_value #>> '{}')::timestamptz;
    exception when others then
      continue;
    end;
    if extract(year from (v_ts at time zone 'UTC')) not between 1 and 9999 then
      continue;
    end if;
    v_out := jsonb_set(v_out, array[v_key], to_jsonb(to_char(v_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
  end loop;
  new.custom_fields := v_out;
  return new;
end;
$$;
revoke all on function app.custom_datetime_canonical() from public, anon, authenticated, service_role;

create or replace trigger leads_cf_zz_datetime_canonical before insert or update of custom_fields on public.leads
  for each row execute function app.custom_datetime_canonical();
create or replace trigger contacts_cf_zz_datetime_canonical before insert or update of custom_fields on public.contacts
  for each row execute function app.custom_datetime_canonical();
create or replace trigger companies_cf_zz_datetime_canonical before insert or update of custom_fields on public.companies
  for each row execute function app.custom_datetime_canonical();
create or replace trigger deals_cf_zz_datetime_canonical before insert or update of custom_fields on public.deals
  for each row execute function app.custom_datetime_canonical();
create or replace trigger products_cf_zz_datetime_canonical before insert or update of custom_fields on public.products
  for each row execute function app.custom_datetime_canonical();
