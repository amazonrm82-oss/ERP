import { afterAll, describe, expect, it } from "vitest";

import { asAdmin, closePool, pgError } from "./helpers";

afterAll(closePool);

/**
 * ANS-645 (owner (645) ב, migration _service_role_statement_timeout.sql): the server role stops a statement after 8
 * seconds; the long batch functions of the OPS-04 worker carry their own exception, which PostgREST lifts to the
 * transaction before the call (a function's own SET clause does not lengthen the statement already running).
 */
const EXCEPTIONS = {
  // ANS-660 (owner (660) א, migration _service_role_answer_timeouts.sql): email and SMS composing, lead intake and the
  // customer's own answers (accepting a quote, signing)
  "public.booking_manage_cancel": "60s",
  "public.booking_manage_change": "60s",
  "public.booking_manage_confirm": "60s",
  "public.booking_submit": "60s",
  "public.business_card_submit": "60s",
  "public.business_page_submit": "60s",
  "public.computed_number_run": "60s",
  "public.consent_preferences_submit": "60s",
  "public.computed_refresh_run": "60s",
  "public.digest_job_compose": "60s",
  "public.email_job_compose": "60s",
  "public.intake_submit": "60s",
  "public.invoice_documents_record": "60s",
  "public.meta_lead_finish": "60s",
  "public.order_public_decide": "60s",
  "public.prefill_public_submit": "60s",
  "public.quote_public_answer": "60s",
  "public.quote_public_question": "60s",
  "public.quote_signed_pdf_public_store": "60s",
  "public.signature_pdf_public_store": "60s",
  "public.signature_public_sign": "60s",
  "public.site_widget_submit": "60s",
  "public.sms_job_compose": "60s",
  // WA-03 (migration _whatsapp_inbound.sql): the WhatsApp webhook makes new leads through intake_submit
  "public.whatsapp_inbound": "60s",
  // CAP-14 / EML-03 / EML-04 (migration _inbound_email.sql): the inbound email webhook makes new leads through intake_submit
  "public.email_inbound": "60s",
  // CAP-13 (migration _ad_platform_leads.sql, owner (818) א): Google Ads and TikTok leads go through intake_submit
  "public.google_lead_submit": "60s",
  "public.tiktok_lead_finish": "60s",
  // TKT-05 (migration _ticket_satisfaction_survey.sql, owner (1031) א): the customer's answer on a secret link ((660) א's rule)
  "public.ticket_survey_public_submit": "60s",
  // TKT-02 portal tickets (migration _portal_ticket_submit.sql): the customer opens a ticket on a secret link ((660) א's rule)
  "public.portal_ticket_submit": "60s",
  // CMP-06 (migration _landing_pages.sql): a landing page's lead form goes through intake_submit ((660) א's rule)
  "public.landing_page_submit": "60s",
};

describe("ANS-645: the server role's statement timeout", () => {
  it("service_role carries statement_timeout = 8s", async () => {
    const settings = await asAdmin(async (q) =>
      (
        await q<{ s: string[] }>(
          "select coalesce(s.setconfig, '{}') as s from pg_db_role_setting s join pg_roles r on r.oid = s.setrole where r.rolname = 'service_role' and s.setdatabase = 0",
        )
      ).rows.flatMap((row) => row.s),
    );
    expect(settings).toContain("statement_timeout=8s");
  });

  it("only the batch functions, the composers, lead intake and the customer answers carry an exception, each its own statement_timeout", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ name: string; timeout: string }>(
          `select n.nspname || '.' || p.proname as name, substring(c from '^statement_timeout=(.*)$') as timeout
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join unnest(p.proconfig) c
            where n.nspname in ('public', 'app') and c like 'statement_timeout=%'
            order by 1`,
        )
      ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.timeout]))).toEqual(EXCEPTIONS);
    // each is a service_role function (called by the worker with the service key)
    const granted = await asAdmin(async (q) =>
      (
        await q<{ name: string }>(
          `select n.nspname || '.' || p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname || '.' || p.proname = any($1) and has_function_privilege('service_role', p.oid, 'execute')`,
          [Object.keys(EXCEPTIONS)],
        )
      ).rows.map((r) => r.name),
    );
    expect(granted.sort()).toEqual(Object.keys(EXCEPTIONS).sort());
    // and none of them is a client's: the exception lengthens only the server role's calls
    const client = await asAdmin(async (q) =>
      (
        await q<{ name: string }>(
          `select n.nspname || '.' || p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname || '.' || p.proname = any($1)
              and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`,
          [Object.keys(EXCEPTIONS)],
        )
      ).rows.map((r) => r.name),
    );
    expect(client).toEqual([]);
  });

  it("the exception works only when lifted before the call (what PostgREST does), never from inside the function", async () => {
    // a function with its own longer timeout, called under a short one: still stopped
    const inside = await pgError(
      asAdmin(async (q) => {
        await q("create or replace function pg_temp.ans645_sleep() returns int language plpgsql set statement_timeout = '5s' as $$ begin perform pg_sleep(0.4); return 1; end $$");
        await q("set local statement_timeout = '100ms'");
        await q("select pg_temp.ans645_sleep()");
      }),
    );
    expect(inside.code).toBe("57014");
    // the same value set by a statement before the call (PostgREST's hoisting of the function's setting): runs to the end
    const lifted = await asAdmin(async (q) => {
      await q("create or replace function pg_temp.ans645_sleep() returns int language plpgsql set statement_timeout = '5s' as $$ begin perform pg_sleep(0.4); return 1; end $$");
      await q("set local statement_timeout = '100ms'");
      await q("select set_config('statement_timeout', '5s', true)");
      return (await q<{ r: number }>("select pg_temp.ans645_sleep() as r")).rows[0].r;
    });
    expect(lifted).toBe(1);
  });
});
