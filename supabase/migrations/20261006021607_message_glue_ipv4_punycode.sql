-- =============================================================================
-- MSG-02 follow-up: an IPv4 address or a punycode ending glued to Hebrew or Arabic letters is a link
-- =============================================================================
-- 021162 left two gaps (CLAUDE.md, "Glued addresses ... Follow-ups"): a token is the run of ASCII letters and digits,
-- Hebrew and Arabic letters, "." "-" "@", so an IPv4 address or a punycode (xn--) ending written right next to a Hebrew
-- or Arabic word was one token that no rule read as a link:
--   * app.message_part_link (021160's body) judged an IPv4 address only when the whole part was one. It now takes off
--     Hebrew or Arabic letters glued at either end, with or without a hyphen, before that test ("1.2.3.4שלום",
--     "שלום1.2.3.4", "1.2.3.4-שלום", "ב1.2.3.4" are links; "1.2.3.256שלום" and "1.2.3שלום" are not). Mirrors partLink().
--   * app.message_domain_suffix (021162's body) read a top-level label glued to those letters as its ASCII part only
--     when it was 2..63 ASCII letters; a punycode label ("evil.xn--p1aiשלום", "evil.xn--p1ai-שלום") is now read the same
--     way, so it is a link, and an address on it glued to Hebrew ("x@evil.xn--p1aiשלום") is a glued address, as
--     "x@evil.comשלום" already was. Mirrors domainSuffix().
-- Nothing that was a link becomes allowed; marketing templates are still not judged. Every statement is safe to run
-- twice. RE-RUNNING 021160 OR 021162 REQUIRES RE-RUNNING THIS FILE AFTER IT.

-- ----------------------------------------------------------------------------
-- A punycode ending glued to Hebrew or Arabic letters is its ASCII part (021162's body plus one line)
-- ----------------------------------------------------------------------------
create or replace function app.message_domain_suffix(p text) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_labels text[] := string_to_array(coalesce(p, ''), '.');
  v_n integer := cardinality(string_to_array(coalesce(p, ''), '.'));
  v_len integer;
  v_from integer;
begin
  if v_n < 2 then
    return null;
  end if;
  -- a top-level label glued to Hebrew or Arabic letters ("evil.comשלום"), or joined to them by a hyphen
  -- ("evil.com-שלום"), is its ASCII part
  v_labels[v_n] := regexp_replace(v_labels[v_n], '^([a-z]{2,63})-?[א-תء-ي]+$', '\1');
  -- a punycode top-level label glued to them the same way ("evil.xn--p1aiשלום", "evil.xn--p1ai-שלום") is its ASCII part too
  v_labels[v_n] := regexp_replace(v_labels[v_n], '^(xn--[a-z0-9-]*[a-z0-9])-?[א-תء-ي]+$', '\1');
  -- owner (110) ב: only an ending on the closed list, or punycode
  if not (app.message_link_tld(v_labels[v_n]) or v_labels[v_n] ~ '^xn--[a-z0-9-]{1,59}$')
     or app.message_file_extension(v_labels[v_n]) then
    return null;
  end if;
  v_len := char_length(v_labels[v_n]);
  v_from := v_n;
  for i in reverse v_n - 1 .. 1 loop
    exit when char_length(v_labels[i]) not between 1 and 63
           or v_labels[i] !~ '^[a-z0-9א-תء-ي]([a-z0-9א-תء-ي-]*[a-z0-9א-תء-ي])?$'
           or v_len + 1 + char_length(v_labels[i]) > 253;
    v_len := v_len + 1 + char_length(v_labels[i]);
    v_from := i;
  end loop;
  if v_from = v_n then
    return null;
  end if;
  return array_to_string(v_labels[v_from:v_n], '.');
end;
$$;
revoke all on function app.message_domain_suffix(text) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- An IPv4 address glued to Hebrew or Arabic letters is a link (021160's body; the IPv4 test reads the part without them)
-- ----------------------------------------------------------------------------
create or replace function app.message_part_link(p_part text, p_own text) returns boolean
language plpgsql immutable
set search_path = ''
as $$
declare
  -- a Hebrew or Arabic prefix joined by a hyphen ("ב-biz.co.il") is not part of the host
  v text := regexp_replace(lower(btrim(coalesce(p_part, ''), '.-')), '^[א-תء-ي]+-', '');
  v_domain text;
  v_ip text;
begin
  if v like 'www.%' then
    return not app.message_host_own(v, p_own);
  end if;
  -- an IPv4 address, also with Hebrew or Arabic letters glued to it, with or without a hyphen ("1.2.3.4שלום",
  -- "שלום1.2.3.4", "1.2.3.4-שלום")
  v_ip := regexp_replace(regexp_replace(v, '^[א-תء-ي]+-?', ''), '-?[א-תء-ي]+$', '');
  if v_ip ~ '^[0-9]{1,3}[.][0-9]{1,3}[.][0-9]{1,3}[.][0-9]{1,3}$'
     and (select bool_and(o::integer <= 255) from unnest(string_to_array(v_ip, '.')) o) then
    return true;
  end if;
  v_domain := app.message_domain_suffix(v);
  return v_domain is not null and not app.message_host_own(v_domain, p_own);
end;
$$;
revoke all on function app.message_part_link(text, text) from public, anon, authenticated;

notify pgrst, 'reload schema';
