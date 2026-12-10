-- HEB-07, owner's answer (686) א: a one-time fill of the language kept on every link made before
-- _customer_locale_kept.sql (021466), from its live customer where one exists.
--
-- Each link table's BEFORE trigger (<table>_keep_locale) runs for a row whose customer_locale is null and sets it from the
-- live customer (app.customer_locale_live); a row with nobody live stays null (its page falls back to Hebrew, as before).
-- So the fill is a no-op update of the null rows: only rows where customer_locale is null are touched, an already filled
-- row is never rewritten, and running this file again changes nothing it changed before. The rows are walked by their
-- primary key in its own type, in batches of 1,000 (each batch one statement through the key's index). The whole file is
-- one transaction, so every row it updates stays locked until it commits (a link opened meanwhile waits for it). Ids and
-- the language only; nothing is deleted.
--
-- No statement starts with drop; nothing is deleted; every statement is safe to run twice.

do $$
declare
  v_table text;
  v_key text;
  v_type text;
  v_last text;
  v_batch text[];
begin
  foreach v_table in array array['quote_links', 'order_links', 'signature_links', 'document_links', 'booking_manage_links'] loop
    v_key := case v_table when 'quote_links' then 'quote_id' when 'order_links' then 'order_id'
                          when 'signature_links' then 'document_id' when 'document_links' then 'id'
                          else 'token_hash' end;
    -- the key's own type, so the cursor and the batch compare through its index
    select format_type(a.atttypid, a.atttypmod) into strict v_type
      from pg_attribute a
     where a.attrelid = format('app.%I', v_table)::regclass and a.attname = v_key and not a.attisdropped;
    v_last := null;
    loop
      execute format(
        'select array_agg(k::text order by k) from (select %1$I as k from app.%2$I
           where customer_locale is null and ($1::text is null or %1$I > $1::%3$s) order by %1$I limit 1000) b',
        v_key, v_table, v_type)
        into v_batch using v_last;
      exit when v_batch is null;
      execute format('update app.%2$I set customer_locale = customer_locale where customer_locale is null and %1$I = any ($1::%3$s[])',
                     v_key, v_table, v_type)
        using v_batch;
      v_last := v_batch[cardinality(v_batch)];
    end loop;
  end loop;
end;
$$;
