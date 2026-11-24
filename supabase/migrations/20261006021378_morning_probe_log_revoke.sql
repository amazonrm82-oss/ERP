-- DOC-06, owner (500) א, 24 November 2026: the temporary Morning sandbox probe (/admin/morning-probe, tag TEMP-DOC06-PROBE) is
-- removed from the app. Its log function stays (the lines it wrote stay in app.platform_log, append-only), but no person may call
-- it any more: authenticated loses the execute grant 021370 and 021375 gave (public and anon never had it; the service role
-- keeps the default grant, and the body refuses any caller without the platform owner's aal2 session).
-- Nothing else changes. Safe to run twice.

revoke all on function public.platform_log_morning_probe(uuid, text, text, text, text[], jsonb) from authenticated;
