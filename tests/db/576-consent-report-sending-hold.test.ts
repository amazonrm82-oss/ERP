import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

/**
 * CNS-11: the business's consents and unsubscribes report (invoker, owners and admins), the platform's alert on abnormal
 * unsubscribe or complaint rates (staff, aal2, logged, counts only) and the platform owner's hold on a business's
 * customer sending, which the one rule app.customer_sending_paused reads and the business cannot lift.
 */
describe("consent report and the platform's sending hold (CNS-11)", () => {
  type U = { id: string };
  let owner: U;
  let admin: U;
  let member: U;
  let outsider: U;
  let support: U;
  let readonly: U;
  let platformOwner: U;
  let org: string;
  let quietOrg: string;
  let contact: string;
  const staff: string[] = [];
  // the report reads days in the business zone (Asia/Jerusalem), so the dates are that zone's, never UTC's (else the test
  // fails from 22:00 UTC, when messages made now fall on the next local day)
  const zoneDay = (at: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date(at));
  const today = zoneDay(Date.now());
  const monthAgo = zoneDay(Date.now() - 30 * 86_400_000);

  const report = (who: U, o = org, from = monthAgo, to = today) =>
    asUser(who.id, async (q) => (await q<{ r: Record<string, unknown> }>("select public.report_consents($1, $2::date, $3::date) as r", [o, from, to])).rows[0].r);
  const paused = (o: string) => asAdmin(async (q) => (await q<{ p: boolean }>("select app.customer_sending_paused($1) as p", [o])).rows[0].p);
  const setHold = (who: U, held: boolean, o = org, reason = "שיעור הסרות חריג") =>
    asMfaUser(who.id, async (q) => (await q<{ r: { held: boolean; changed: boolean } }>("select public.platform_set_sending_hold($1, $2, $3) as r", [o, held, reason])).rows[0].r);
  const alerts = (who: U, days = 30) =>
    asMfaUser(who.id, async (q) => (await q<{ r: { businesses: Array<Record<string, unknown>> } }>("select public.platform_consent_alerts($1) as r", [days])).rows[0].r);

  async function addBlock(q: Query, o: string, reason: string, n: number, channel = "email") {
    for (let i = 0; i < n; i += 1) {
      await q(
        "insert into public.consent_blocklist (organization_id, kind, channel, address_hash, reason) values ($1::uuid, $2, $3, md5($4::text || $5::text || $1::text) || md5($5::text), $4::text)",
        [o, channel === "email" ? "email" : "phone", channel, reason, String(i)],
      );
    }
  }

  beforeAll(async () => {
    owner = await createUser("cns11-owner");
    org = await createOrg(owner.id, "עסק הסרות");
    admin = await addMember(org, owner.id, "admin", "cns11-admin");
    member = await addMember(org, owner.id, "member", "cns11-member");
    outsider = await createUser("cns11-outsider");
    quietOrg = await createOrg(outsider.id, "עסק שקט");
    support = await createUser("cns11-support");
    readonly = await createUser("cns11-readonly");
    platformOwner = await createUser("cns11-platform-owner");
    for (const [who, role] of [[support, "support"], [readonly, "readonly"], [platformOwner, "owner"]] as const) {
      staff.push(who.id);
      await asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role", [who.id, role]));
    }
    contact = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'רות') returning id", [org])).rows[0].id,
    );
    await asAdmin(async (q) => {
      for (let i = 0; i < 120; i += 1) {
        await q("insert into public.messages (organization_id, contact_id, channel, direction, status) values ($1, $2, 'email', 'outbound', 'sent')", [org, contact]);
      }
      await q("insert into public.messages (organization_id, contact_id, channel, direction, status) values ($1, $2, 'email', 'outbound', 'failed')", [org, contact]);
      await q("insert into public.messages (organization_id, contact_id, channel, direction, status) values ($1, $2, 'sms', 'inbound', 'received')", [org, contact]);
      await addBlock(q, org, "unsubscribe_link", 4);
      await addBlock(q, org, "sms_reply", 1, "sms");
      await addBlock(q, org, "complaint", 1);
      await addBlock(q, org, "other", 2);
      await q(
        "insert into public.consents (organization_id, contact_id, subject_type, subject_id, channel, state, source, hash_version) values ($1, $2, 'contact', $2, 'email', 'withdrawn', 'unsubscribe', 0)",
        [org, contact],
      );
      // the quiet business has unsubscribes too but sent nothing: under the bar
      await addBlock(q, quietOrg, "unsubscribe_link", 2);
    });
  });

  afterAll(async () => {
    await asAdmin(async (q) => {
      await q("delete from app.platform_staff where user_id = any($1)", [staff]);
      await q("delete from app.platform_sending_holds where organization_id = any($1)", [[org, quietOrg]]);
    });
  });

  it("the report counts by channel, reason, state and source, and works out the unsubscribe rate", async () => {
    const r = (await report(owner)) as {
      allowed: boolean;
      totals: { sent: number; unsubscribes: number; complaints: number; unsubscribe_rate: number };
      channels: Array<{ channel: string; sent: number; unsubscribes: number; unsubscribe_rate: number | null }>;
      blocklist: Array<{ reason: string; count: number }>;
      consents: Array<{ channel: string; state: string; source: string; count: number }>;
    };
    expect(r.allowed).toBe(true);
    expect(r.totals.sent).toBe(120);
    expect(r.totals.unsubscribes).toBe(5);
    expect(r.totals.complaints).toBe(1);
    expect(Number(r.totals.unsubscribe_rate)).toBeCloseTo(4.17, 2);
    const email = r.channels.find((c) => c.channel === "email")!;
    expect(email).toMatchObject({ sent: 120, unsubscribes: 4 });
    const sms = r.channels.find((c) => c.channel === "sms")!;
    expect(sms.sent).toBe(0);
    expect(sms.unsubscribe_rate).toBeNull();
    expect(r.blocklist.find((b) => b.reason === "other")?.count).toBe(2);
    expect(r.consents).toContainEqual({ channel: "email", state: "withdrawn", source: "unsubscribe", count: 1 });
    expect((await report(admin)).allowed).toBe(true);
  });

  it("only owners and admins get the report; the period is bounded", async () => {
    expect(await report(member)).toEqual({ allowed: false });
    expect(await report(outsider)).toEqual({ allowed: false });
    const bad = await pgError(report(owner, org, "2025-01-01", today));
    expect(bad.hint).toBe("report:days");
    const prosecdef = await asAdmin(async (q) => (await q<{ d: boolean }>("select prosecdef as d from pg_proc where oid = 'public.report_consents(uuid,date,date)'::regprocedure")).rows[0].d);
    expect(prosecdef).toBe(false);
  });

  it("the platform's alert lists the abnormal business, counts only, logged; staff without aal2 or others are refused", async () => {
    const before = await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int as n from app.platform_log where action = 'consents.alerts_read'")).rows[0].n);
    const got = await alerts(support);
    const row = got.businesses.find((b) => b.organization_id === org)!;
    expect(row).toMatchObject({ name: "עסק הסרות", sent: 120, unsubscribes: 5, complaints: 1, held: false });
    expect(Object.keys(row).sort()).toEqual(["complaint_rate", "complaints", "held", "name", "organization_id", "sent", "unsubscribe_rate", "unsubscribes"]);
    expect(got.businesses.some((b) => b.organization_id === quietOrg)).toBe(false);
    expect((await alerts(readonly)).businesses.some((b) => b.organization_id === org)).toBe(true);
    const after = await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int as n from app.platform_log where action = 'consents.alerts_read'")).rows[0].n);
    expect(after).toBe(before + 2);
    expect((await pgError(asUser(support.id, (q) => q("select public.platform_consent_alerts(30)")))).code).toBe("42501");
    expect((await pgError(asMfaUser(owner.id, (q) => q("select public.platform_consent_alerts(30)")))).code).toBe("42501");
    expect((await pgError(alerts(support, 3))).code).toBe("22023");
  });

  it("the alert counts only active blocklist entries (a removed, resubscribed or superseded one is left out)", async () => {
    await asAdmin((q) =>
      q("update public.consent_blocklist set removed_at = now(), removed_reason = 'resubscribed' where organization_id = $1 and reason = 'unsubscribe_link' and id in (select id from public.consent_blocklist where organization_id = $1 and reason = 'unsubscribe_link' limit 2)", [org]),
    );
    const row = (await alerts(support)).businesses.find((b) => b.organization_id === org);
    expect(row?.unsubscribes).toBe(3);
  });

  it("only the platform owner and support hold a business's sending; the one rule reads it; the business cannot lift it", async () => {
    expect(await paused(org)).toBe(false);
    // owner (950) ב: support holds and releases too (aal2, logged); readonly never
    expect((await pgError(setHold(readonly, true))).code).toBe("42501");
    expect((await pgError(asUser(support.id, (q) => q("select public.platform_set_sending_hold($1, true, 'x')", [org])))).code).toBe("42501");
    expect(await setHold(support, true, quietOrg, "תמיכה בלילה")).toEqual({ held: true, changed: true });
    expect(await paused(quietOrg)).toBe(true);
    expect(await setHold(support, false, quietOrg, "תמיכה בלילה")).toEqual({ held: false, changed: true });
    expect(await paused(quietOrg)).toBe(false);
    const supportLog = await asAdmin(async (q) =>
      (await q<{ action: string; actor: string }>("select action, actor_id as actor from app.platform_log where organization_id = $1 and action like 'sending_hold.%' order by id", [quietOrg])).rows,
    );
    expect(supportLog).toEqual([
      { action: "sending_hold.set", actor: support.id },
      { action: "sending_hold.release", actor: support.id },
    ]);
    expect((await pgError(asUser(platformOwner.id, (q) => q("select public.platform_set_sending_hold($1, true, 'x')", [org])))).code).toBe("42501");
    expect((await pgError(setHold(platformOwner, true, org, " "))).code).toBe("22023");
    expect(await setHold(platformOwner, true)).toEqual({ held: true, changed: true });
    expect(await setHold(platformOwner, true)).toEqual({ held: true, changed: false });
    expect(await paused(org)).toBe(true);
    expect(await paused(quietOrg)).toBe(false);

    // the business pauses and resumes its own pause: the hold stays
    await asUser(owner.id, (q) => q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'יום אבל')", [org]));
    await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
    expect(await paused(org)).toBe(true);
    // the business has no way to the hold's table
    expect((await pgError(asUser(owner.id, (q) => q("update app.platform_sending_holds set held = false where organization_id = $1", [org])))).code).toBe("42501");

    // a member reads only whether it is held and since when; an outsider gets null
    const seen = await asUser(member.id, async (q) => (await q<{ r: Record<string, unknown> | null }>("select public.sending_hold_for($1) as r", [org])).rows[0].r);
    expect(seen?.held).toBe(true);
    expect(Object.keys(seen ?? {}).sort()).toEqual(["held", "since"]);
    expect(await asUser(outsider.id, async (q) => (await q<{ r: unknown }>("select public.sending_hold_for($1) as r", [org])).rows[0].r)).toBeNull();
    expect((await alerts(support)).businesses.find((b) => b.organization_id === org)?.held).toBe(true);
    const staffRead = await asMfaUser(readonly.id, async (q) => (await q<{ r: Record<string, unknown> }>("select public.platform_sending_hold($1) as r", [org])).rows[0].r);
    expect(staffRead).toMatchObject({ held: true, reason: "שיעור הסרות חריג" });

    expect(await setHold(platformOwner, false)).toEqual({ held: false, changed: true });
    expect(await paused(org)).toBe(false);
    const log = await asAdmin(async (q) =>
      (await q<{ action: string }>("select action from app.platform_log where organization_id = $1 and action like 'sending_hold.%' order by id", [org])).rows.map((r) => r.action),
    );
    expect(log).toEqual(["sending_hold.set", "sending_hold.release"]);
  });

  it("a message job waits while held and is cancelled once the hold passed 24 hours (the hold's own start, not an old pause)", async () => {
    // an old pause of the business, long resumed, does not make a fresh hold look old
    await asAdmin((q) => q("update public.org_sending_pauses set paused_at = now() - interval '10 days', resumed_at = now() - interval '9 days' where organization_id = $1", [org]));
    await setHold(platformOwner, true);
    const since = (o: string) => asAdmin(async (q) => (await q<{ s: string | null }>("select app.customer_sending_paused_since($1) as s", [o])).rows[0].s);
    const fresh = await since(org);
    expect(fresh).not.toBeNull();
    expect(Date.now() - new Date(fresh!).getTime()).toBeLessThan(60_000);
    await asAdmin((q) => q("update app.platform_sending_holds set held_at = now() - interval '2 days' where organization_id = $1", [org]));
    expect(Date.now() - new Date((await since(org))!).getTime()).toBeGreaterThan(86_400_000);
    await setHold(platformOwner, false);
    expect(await since(org)).toBeNull();
  });

  it("nothing of it is reachable by clients beyond the narrow functions", async () => {
    for (const fn of ["app.platform_sending_held(uuid)", "app.customer_sending_paused_since(uuid)", "app.consent_alert_thresholds()"]) {
      for (const role of ["anon", "authenticated", "service_role"]) {
        const can = await asAdmin(async (q) => (await q<{ c: boolean }>("select has_function_privilege($1, $2, 'execute') as c", [role, fn])).rows[0].c);
        expect(can, `${fn} ${role}`).toBe(false);
      }
    }
    for (const fn of ["public.report_consents(uuid,date,date)", "public.platform_consent_alerts(integer)", "public.platform_set_sending_hold(uuid,boolean,text)", "public.sending_hold_for(uuid)"]) {
      const anon = await asAdmin(async (q) => (await q<{ c: boolean }>("select has_function_privilege('anon', $1, 'execute') as c", [fn])).rows[0].c);
      expect(anon, fn).toBe(false);
    }
    // the alert writes the platform log, so it is volatile (PostgREST runs a stable function read-only)
    const volatility = await asAdmin(async (q) => (await q<{ v: string }>("select provolatile as v from pg_proc where oid = 'public.platform_consent_alerts(integer)'::regprocedure")).rows[0].v);
    expect(volatility).toBe("v");
    const rls = await asAdmin(async (q) => (await q<{ r: boolean }>("select relrowsecurity as r from pg_class where oid = 'app.platform_sending_holds'::regclass")).rows[0].r);
    expect(rls).toBe(true);
  });
});
