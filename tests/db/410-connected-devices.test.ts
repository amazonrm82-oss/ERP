import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asAnon, asService, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

// USR-13 (owner, 24 November 2026, answer (497) א): the person's connected devices and signing out one of them.
// public.my_sessions lists only the caller's own sessions (no address); public.account_session_sign_out removes one OTHER
// session of the caller (its refresh tokens go with it), never the current one, never another person's, 20 tries an hour.

type U = { id: string; email: string };
type Answer = { ok: boolean; reason?: string; retry_seconds?: number };

let alice: U;
let bob: U;

async function newSession(userId: string, userAgent = "Chrome"): Promise<string> {
  return asAdmin(async (q) => {
    const id = (await q<{ id: string }>("insert into auth.sessions (user_id, user_agent, ip) values ($1, $2, '10.1.2.3') returning id", [userId, userAgent])).rows[0].id;
    await q("insert into auth.refresh_tokens (token, user_id, session_id) values ($1, $2, $3)", [`t-${id}`, userId, id]);
    return id;
  });
}

const signOut = (userId: string, current: string | null, target: string | null, extra: Record<string, unknown> = {}) =>
  asUser(
    userId,
    async (q) => (await q<{ r: Answer }>("select public.account_session_sign_out($1) as r", [target])).rows[0].r,
    { ...(current ? { session_id: current } : {}), ...extra },
  );

const sessionsOf = (userId: string, current: string, extra: Record<string, unknown> = {}) =>
  asUser(
    userId,
    async (q) => (await q<{ r: Array<Record<string, unknown>> }>("select public.my_sessions() as r")).rows[0].r,
    { session_id: current, ...extra },
  );

const rowsOf = (sessionId: string) =>
  asAdmin(async (q) => ({
    session: await count(q, "select 1 from auth.sessions where id = $1", [sessionId]),
    tokens: await count(q, "select 1 from auth.refresh_tokens where session_id = $1", [sessionId]),
  }));

beforeAll(async () => {
  alice = await createUser("devices-alice");
  bob = await createUser("devices-bob");
});

afterAll(async () => {
  await asAdmin(async (q) => {
    await q("delete from auth.sessions where user_id = any($1)", [[alice.id, bob.id]]);
    await q("delete from app.account_session_signouts where user_id = any($1)", [[alice.id, bob.id]]);
    await q("delete from app.account_session_labels where user_id = any($1)", [[alice.id, bob.id]]);
  });
  await closePool();
});

describe("USR-13 connected devices", () => {
  it("lists only the caller's own sessions, with the current one marked and no address", async () => {
    const mine = await newSession(alice.id, "Firefox");
    const other = await newSession(alice.id, "Safari");
    const bobs = await newSession(bob.id, "Edge");
    const list = await sessionsOf(alice.id, mine);
    const ids = list.map((s) => s.id);
    expect(ids).toContain(mine);
    expect(ids).toContain(other);
    expect(ids).not.toContain(bobs);
    expect(list.find((s) => s.id === mine)?.is_current).toBe(true);
    expect(list.find((s) => s.id === other)?.is_current).toBe(false);
    expect(list.every((s) => !("ip" in s))).toBe(true);
    expect(JSON.stringify(list)).not.toContain("10.1.2.3");
  });

  it("keeps a device name for the current session only, and only for sessions that still exist", async () => {
    const mine = await newSession(alice.id);
    const other = await newSession(alice.id);
    const label = (current: string, text: string) =>
      asUser(alice.id, async (q) => (await q<{ r: boolean }>("select public.account_session_label($1) as r", [text])).rows[0].r, { session_id: current });
    expect(await label(mine, "Chrome ב-Windows")).toBe(true);
    expect(await label(other, "Safari ב-iPhone")).toBe(true);
    const list = await sessionsOf(alice.id, mine);
    expect(list.find((s) => s.id === mine)?.label).toBe("Chrome ב-Windows");
    expect(list.find((s) => s.id === other)?.label).toBe("Safari ב-iPhone");
    // a name with anything else is refused
    expect((await pgError(label(mine, "<script>"))).hint).toBe("account:device_label");
    // a token naming someone else's session, or none, writes nothing
    const bobs = await newSession(bob.id);
    expect(await label(bobs, "Edge ב-Mac")).toBe(false);
    expect(await asUser(alice.id, async (q) => (await q<{ r: boolean }>("select public.account_session_label('Edge') as r")).rows[0].r)).toBe(false);
    // a session that ended loses its name on the next write
    await asAdmin((q) => q("delete from auth.sessions where id = $1", [other]));
    expect(await label(mine, "Chrome ב-Windows")).toBe(true);
    const kept = await asAdmin(async (q) => (await q<{ labels: Record<string, string> }>("select labels from app.account_session_labels where user_id = $1", [alice.id])).rows[0].labels);
    expect(Object.keys(kept)).toContain(mine);
    expect(Object.keys(kept)).not.toContain(other);
  });

  it("signs out another session of the caller: the row and its refresh tokens go, one platform log line with ids only", async () => {
    const mine = await newSession(alice.id);
    const other = await newSession(alice.id);
    expect(await rowsOf(other)).toEqual({ session: 1, tokens: 1 });
    expect(await signOut(alice.id, mine, other)).toEqual({ ok: true });
    expect(await rowsOf(other)).toEqual({ session: 0, tokens: 0 });
    expect(await rowsOf(mine)).toEqual({ session: 1, tokens: 1 });
    const log = await asAdmin(async (q) =>
      (await q<{ details: Record<string, unknown>; organization_id: string | null }>(
        "select details, organization_id from app.platform_log where actor_id = $1 and action = 'account.session_signout' order by id desc limit 1",
        [alice.id],
      )).rows[0],
    );
    expect(log).toEqual({ details: { session_id: other }, organization_id: null });
    // gone already: not found
    expect(await signOut(alice.id, mine, other)).toEqual({ ok: false, reason: "not_found" });
  });

  it("never signs out another person's session, nor the current one, nor any when the token names none", async () => {
    const mine = await newSession(alice.id);
    const bobs = await newSession(bob.id);
    expect(await signOut(alice.id, mine, bobs)).toEqual({ ok: false, reason: "not_found" });
    expect(await rowsOf(bobs)).toEqual({ session: 1, tokens: 1 });
    expect(await signOut(alice.id, mine, mine)).toEqual({ ok: false, reason: "current" });
    // a token that names no session cannot tell the current one apart: its own reason, nothing removed
    const other = await newSession(alice.id);
    expect(await signOut(alice.id, null, other)).toEqual({ ok: false, reason: "no_session" });
    expect(await signOut(alice.id, null, mine)).toEqual({ ok: false, reason: "no_session" });
    expect(await rowsOf(other)).toEqual({ session: 1, tokens: 1 });
    expect(await rowsOf(mine)).toEqual({ session: 1, tokens: 1 });
    // the removal itself has no grants, and refuses the same cases when the owner calls it
    expect((await pgError(asUser(alice.id, (q) => q("select app.account_session_remove($1)", [bobs]), { session_id: mine }))).code).toBe("42501");
    const direct = await asAdmin(async (q) => {
      await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: alice.id, session_id: mine })]);
      return {
        bobs: (await q<{ r: boolean }>("select app.account_session_remove($1) as r", [bobs])).rows[0].r,
        current: (await q<{ r: boolean }>("select app.account_session_remove($1) as r", [mine])).rows[0].r,
      };
    });
    expect(direct).toEqual({ bobs: false, current: false });
    expect(await rowsOf(bobs)).toEqual({ session: 1, tokens: 1 });
  });

  it("answers 'not_available' until the hand-pasted removal exists", async () => {
    const mine = await newSession(alice.id);
    const other = await newSession(alice.id);
    const answer = await pgError(
      asAdmin(async (q) => {
        await q("alter function app.account_session_remove(uuid) rename to account_session_remove_hidden");
        await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: alice.id, role: "authenticated", session_id: mine })]);
        await q("set local role authenticated");
        const r = (await q<{ r: Answer }>("select public.account_session_sign_out($1) as r", [other])).rows[0].r;
        throw Object.assign(new Error(JSON.stringify(r)), { code: "rollback" });
      }),
    );
    expect(JSON.parse(answer.message)).toEqual({ ok: false, reason: "not_available" });
    expect(await rowsOf(other)).toEqual({ session: 1, tokens: 1 });
    expect(await asAdmin((q) => count(q, "select 1 from pg_proc where proname = 'account_session_remove'"))).toBe(1);
  });

  it("allows 20 sign-outs an hour per person", async () => {
    const user = await createUser("devices-rate");
    const mine = await newSession(user.id);
    for (let i = 0; i < 20; i += 1) {
      const other = await newSession(user.id);
      expect(await signOut(user.id, mine, other)).toEqual({ ok: true });
    }
    const last = await newSession(user.id);
    const refused = await signOut(user.id, mine, last);
    expect(refused.reason).toBe("rate");
    expect(refused.retry_seconds).toBeGreaterThan(0);
    expect(await rowsOf(last)).toEqual({ session: 1, tokens: 1 });
    // a new window
    await asAdmin((q) => q("update app.account_session_signouts set window_start = now() - interval '61 minutes' where user_id = $1", [user.id]));
    expect(await signOut(user.id, mine, last)).toEqual({ ok: true });
    await asAdmin(async (q) => {
      await q("delete from auth.sessions where user_id = $1", [user.id]);
      await q("delete from app.account_session_signouts where user_id = $1", [user.id]);
    });
  });

  it("needs the second step where it is required, and refuses staff with a support session open", async () => {
    const careful = await createUser("devices-mfa");
    const mine = await newSession(careful.id);
    const other = await newSession(careful.id);
    await asAdmin((q) => q("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [careful.id]));
    expect((await pgError(signOut(careful.id, mine, other))).hint).toBe("mfa:aal2_required");
    expect(
      await asUser(careful.id, async (q) => (await q<{ r: Answer }>("select public.account_session_sign_out($1) as r", [other])).rows[0].r, { session_id: mine, aal: "aal2" }),
    ).toEqual({ ok: true });

    const staff = await createUser("devices-staff");
    const owner = await createUser("devices-owner");
    const org = await createOrg(owner.id);
    const staffSession = await newSession(staff.id);
    const staffOther = await newSession(staff.id);
    const aal2 = { aal: "aal2" };
    await asAdmin(async (q) => {
      await q("insert into app.platform_staff (user_id, role) values ($1, 'support')", [staff.id]);
      const grant = (await q<{ id: string }>("insert into public.support_access_grants (organization_id, granted_by, expires_at) values ($1, $2, now() + interval '1 day') returning id", [org, owner.id])).rows[0].id;
      await q("insert into app.support_sessions (organization_id, grant_id, staff_user_id) values ($1, $2, $3)", [org, grant, staff.id]);
    });
    expect((await pgError(signOut(staff.id, staffSession, staffOther, aal2))).hint).toBe("account:support_session");
    expect((await pgError(sessionsOf(staff.id, staffSession, aal2))).hint).toBe("account:support_session");
    // the rule of app.support_session: without the platform role (here: no second step, so no role) it is not a support session
    expect((await sessionsOf(staff.id, staffSession)).length).toBe(2);
    expect(await rowsOf(staffOther)).toEqual({ session: 1, tokens: 1 });
    // the grant ended: the staff member manages their own devices again
    await asAdmin((q) => q("update public.support_access_grants set revoked_at = now() where organization_id = $1", [org]));
    expect((await sessionsOf(staff.id, staffSession, aal2)).length).toBe(2);
    await asAdmin(async (q) => {
      await q("delete from app.platform_staff where user_id = $1", [staff.id]);
      await q("delete from auth.sessions where user_id = any($1)", [[careful.id, staff.id]]);
      await q("delete from app.account_session_signouts where user_id = $1", [careful.id]);
      await q("delete from auth.mfa_factors where user_id = $1", [careful.id]);
      await q("delete from public.organizations where id = $1", [org]);
    });
  });

  it("is closed to visitors and the service role; the new tables have no client grants", async () => {
    for (const sql of [
      "select public.my_sessions()",
      "select public.account_session_label('Chrome')",
      "select public.account_session_sign_out(gen_random_uuid())",
    ]) {
      expect((await pgError(asAnon((q) => q(sql)))).code).toBe("42501");
      expect((await pgError(asService((q) => q(sql)))).code).toBe("42501");
    }
    const grants = await asAdmin(async (q) =>
      (await q<{ grantee: string; routine_name: string }>(
        `select grantee, routine_name from information_schema.routine_privileges
          where routine_name in ('my_sessions', 'account_session_label', 'account_session_sign_out', 'account_session_remove')
            and grantee not in ('postgres') order by routine_name, grantee`,
      )).rows,
    );
    expect(grants).toEqual([
      { grantee: "authenticated", routine_name: "account_session_label" },
      { grantee: "authenticated", routine_name: "account_session_sign_out" },
      { grantee: "authenticated", routine_name: "my_sessions" },
    ]);
    for (const table of ["app.account_session_labels", "app.account_session_signouts"]) {
      for (const role of ["anon", "authenticated", "service_role"]) {
        expect(await asAdmin(async (q) => (await q<{ r: boolean }>("select has_table_privilege($1, $2, 'select') as r", [role, table])).rows[0].r)).toBe(false);
      }
    }
  });
});
