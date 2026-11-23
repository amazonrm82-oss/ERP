-- BIL-03, owner (464) ב, 23 November 2026: the binding of a saved payment method is signed with its own secret.
--
-- 021346's app.billing_token_bound checked the binding under a sub-key of push_dispatch_secret. The owner chose a separate
-- secret: app.settings billing_method_signing_secret holds the same value as the server's BILLING_METHOD_SIGNING_SECRET
-- (32 random bytes the owner makes and fills in both places; never written by a migration). push_dispatch_secret stays for
-- waking the server only and binds nothing now. The binding is HMAC-SHA256(secret, the same text as before:
-- 'mexuz-billing-token|' request id | ciphertext | last4 | exp_month | exp_year), with no sub-key. The secret is trimmed of
-- spaces, tabs and line ends on both sides; one missing, or shorter than 32 characters, binds nothing (fail closed: the
-- owner's session keeps no method, billing_method_record answers 'unavailable' as before). A binding is checked only in the
-- request that made it, so nothing stored depends on the old secret.
create or replace function app.billing_token_bound(p_request uuid, p_token jsonb) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  -- trimmed of spaces, tabs and line ends, as the server trims BILLING_METHOD_SIGNING_SECRET
  v_secret text := (select btrim(s.value, ' ' || chr(9) || chr(10) || chr(13)) from app.settings s
                     where s.key = 'billing_method_signing_secret');
  v_expected text;
begin
  if p_request is null or coalesce(length(v_secret), 0) < 32 or not app.billing_token_ok(p_token)
     or coalesce(p_token ->> 'binding', '') !~ '^[0-9a-f]{64}$' then
    return false;
  end if;
  v_expected := encode(extensions.hmac(
    convert_to('mexuz-billing-token|' || p_request::text || '|' || (p_token ->> 'ciphertext') || '|' || (p_token ->> 'last4')
               || '|' || (p_token ->> 'exp_month') || '|' || (p_token ->> 'exp_year'), 'UTF8'),
    convert_to(v_secret, 'UTF8'), 'sha256'), 'hex');
  return v_expected = (p_token ->> 'binding');
end;
$$;
revoke all on function app.billing_token_bound(uuid, jsonb) from public, anon, authenticated, service_role;
