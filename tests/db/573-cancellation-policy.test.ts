import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type R = Record<string, unknown>;

const HOUR = 3_600_000;
const inHours = (h: number) => new Date(Date.now() + h * HOUR).toISOString();

/**
 * PKG-04: the cancellation policy. A late cancel or a no-show of a planned meeting with a customer uses an entry of the
 * contact's punch card or makes a fee task; a paid CAL-16 deposit is kept as the fee, or (cancelled in time) gets a refund
 * task. Leaving cancelled / no_show, or a waive, gives the entry back and cancels the task. Plan key cancellation_policy.
 */
describe("cancellation policy (PKG-04)", () => {
  let owner: U, rep: U, manager: U, outsider: U;
  let org: string, otherOrg: string;
  let type: string;
  let contact: string;
  let card: string;

  const setFeatures = (o: string, f: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [o, JSON.stringify(f)]));
  const meeting = (startsAt: string, extra: R = {}) =>
    asUser(rep.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.meetings (organization_id, title, starts_at, ends_at, contact_id, meeting_type_id) values ($1, 'שיעור', $2, $2::timestamptz + interval '1 hour', $3, $4) returning id",
          [org, startsAt, extra.contact ?? contact, type],
        )
      ).rows[0].id,
    );
  const setStatus = (id: string, status: string, by: U = rep) => asUser(by.id, (q) => q("update public.meetings set status = $2 where id = $1", [id, status]));
  const events = (id: string) =>
    asAdmin(async (q) => (await q<R>("select kind, action, punch_card_use_id, fee_agorot, deposit_kept, task_id, note, waived_at, ended_at from public.meeting_policy_events where meeting_id = $1 order by created_at", [id])).rows);
  const liveUses = () => asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from public.punch_card_uses where card_id = $1 and returned_at is null", [card])).rows[0].n);

  beforeAll(async () => {
    owner = await createUser("cp-owner");
    org = await createOrg(owner.id, "עסק המדיניות");
    rep = await addMember(org, owner.id, "member", "cp-rep");
    manager = await addMember(org, owner.id, "manager", "cp-manager");
    outsider = await createUser("cp-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await setFeatures(org, { punch_cards: true, products: true });
    type = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.meeting_types (organization_id, name, duration_minutes) values ($1, 'שיעור', 60) returning id", [org])).rows[0].id,
    );
    contact = await asUser(rep.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'רות') returning id", [org])).rows[0].id);
    // a card of 5 entries for the type, activated now
    card = await asAdmin(async (q) => {
      const product = (
        await q<{ id: string }>(
          "insert into public.products (organization_id, name, kind, price_agorot, punch_entries, punch_meeting_type_ids) values ($1, 'כרטיסייה', 'punch_card', 50000, 5, array[$2::uuid]) returning id",
          [org, type],
        )
      ).rows[0].id;
      return (
        await q<{ id: string }>(
          "insert into public.punch_cards (organization_id, contact_id, product_id, name, entries_total, status, activated_at) values ($1, $2, $3, 'כרטיסייה', 5, 'active', now() - interval '1 day') returning id",
          [org, contact, product],
        )
      ).rows[0].id;
    });
  });

  it("the key is off everywhere; switching the policy on needs it, switching it off never does", async () => {
    const rows = await asAdmin(async (q) => (await q<{ f: boolean | null }>("select (features ->> 'cancellation_policy')::boolean f from public.plans")).rows);
    expect(rows.every((r) => r.f === false)).toBe(true);
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.cancellation_policies (organization_id, enabled, late_cancel_action) values ($1, true, 'use_entry')", [org])))).hint).toBe(
      "feature:cancellation_policy",
    );
    // a member or a manager may not make the business's row (RLS), nor another business's member
    for (const u of [rep, manager]) {
      expect((await pgError(asUser(u.id, (q) => q("insert into public.cancellation_policies (organization_id, late_hours) values ($1, 2)", [org])))).code, u.email).toBe("42501");
    }
    expect((await pgError(asUser(outsider.id, (q) => q("insert into public.cancellation_policies (organization_id, late_hours) values ($1, 2)", [org])))).code).toBe("42501");
    // a policy saved off needs no key
    await asUser(owner.id, (q) => q("insert into public.cancellation_policies (organization_id, late_cancel_action, no_show_action, fee_agorot) values ($1, 'use_entry', 'fee', 8000)", [org]));
    // a fee action needs a fee
    expect((await pgError(asUser(owner.id, (q) => q("update public.cancellation_policies set fee_agorot = null where organization_id = $1", [org])))).code).toBe("23514");
    // a member or a manager writes nothing (RLS: zero rows)
    for (const u of [rep, manager]) {
      expect((await asUser(u.id, (q) => q("update public.cancellation_policies set late_hours = 2 where organization_id = $1 returning id", [org]))).rowCount).toBe(0);
    }
    // another business's member reads nothing
    expect((await asUser(outsider.id, (q) => q("select id from public.cancellation_policies"))).rowCount).toBe(0);
    await setFeatures(org, { cancellation_policy: true });
    await asUser(owner.id, (q) => q("update public.cancellation_policies set enabled = true where organization_id = $1", [org]));
    // off again without the key: allowed; then on with it
    await setFeatures(org, { cancellation_policy: false });
    await asUser(owner.id, (q) => q("update public.cancellation_policies set enabled = false where organization_id = $1", [org]));
    expect((await pgError(asUser(owner.id, (q) => q("update public.cancellation_policies set enabled = true where organization_id = $1", [org])))).hint).toBe("feature:cancellation_policy");
    await setFeatures(org, { cancellation_policy: true });
    await asUser(owner.id, (q) => q("update public.cancellation_policies set enabled = true where organization_id = $1", [org]));
  });

  it("a late cancel uses an entry; moving back gives it back", async () => {
    const m = await meeting(inHours(5));
    await setStatus(m, "cancelled");
    expect(await liveUses()).toBe(1);
    const [e] = await events(m);
    expect(e).toMatchObject({ kind: "late_cancel", action: "use_entry", note: null });
    expect(e.punch_card_use_id).not.toBeNull();
    const kind = await asAdmin(async (q) => (await q<{ policy_kind: string }>("select policy_kind from public.punch_card_uses where id = $1", [e.punch_card_use_id])).rows[0].policy_kind);
    expect(kind).toBe("late_cancel");
    await setStatus(m, "planned");
    expect(await liveUses()).toBe(0);
    expect((await events(m))[0].ended_at).not.toBeNull();
  });

  it("a cancel in time does nothing; a no-show makes a fee task", async () => {
    const early = await meeting(inHours(48));
    await setStatus(early, "cancelled");
    expect(await events(early)).toEqual([]);
    const m = await meeting(inHours(-2));
    await setStatus(m, "no_show");
    const [e] = await events(m);
    expect(e).toMatchObject({ kind: "no_show", action: "fee", fee_agorot: 8000, deposit_kept: false });
    const task = await asAdmin(async (q) => (await q<{ title: string; owner_id: string; contact_id: string; status: string }>("select title, owner_id, contact_id, status from public.tasks where id = $1", [e.task_id])).rows[0]);
    expect(task).toEqual({ title: 'דמי אי-הגעה: 80 ש"ח', owner_id: rep.id, contact_id: contact, status: "open" });
  });

  it("a no-show marked held: PKG-02 uses its own entry after the policy's goes back", async () => {
    await asUser(owner.id, (q) => q("update public.cancellation_policies set no_show_action = 'use_entry' where organization_id = $1", [org]));
    const m = await meeting(inHours(-3));
    await setStatus(m, "no_show");
    expect(await liveUses()).toBe(1);
    await setStatus(m, "held");
    const uses = await asAdmin(async (q) => (await q<{ policy_kind: string | null }>("select policy_kind from public.punch_card_uses where meeting_id = $1 and returned_at is null", [m])).rows);
    expect(uses).toEqual([{ policy_kind: null }]);
    // the held meeting's entry stays counted
    await setStatus(m, "planned");
    await asUser(owner.id, (q) => q("update public.cancellation_policies set no_show_action = 'fee' where organization_id = $1", [org]));
  });

  it("a waive: owners, admins and managers who read the meeting; a reason; once", async () => {
    const m = await meeting(inHours(1));
    await setStatus(m, "cancelled");
    const id = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.meeting_policy_events where meeting_id = $1", [m])).rows[0].id);
    expect((await pgError(asUser(rep.id, (q) => q("select public.meeting_policy_waive($1, $2, 'לקוח קבוע')", [org, id])))).code).toBe("42501");
    expect((await pgError(asUser(outsider.id, (q) => q("select public.meeting_policy_waive($1, $2, 'x')", [org, id])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select public.meeting_policy_waive($1, $2, ' ')", [org, id])))).hint).toBe("meeting_policy:reason");
    const before = await liveUses();
    await asUser(owner.id, (q) => q("select public.meeting_policy_waive($1, $2, 'לקוח קבוע')", [org, id]));
    expect(await liveUses()).toBe(before - 1);
    const use = await asAdmin(async (q) => (await q<{ return_kind: string; return_reason: string }>("select return_kind, return_reason from public.punch_card_uses where meeting_id = $1", [m])).rows[0]);
    expect(use).toEqual({ return_kind: "manual", return_reason: "לקוח קבוע" });
    expect((await pgError(asUser(owner.id, (q) => q("select public.meeting_policy_waive($1, $2, 'שוב')", [org, id])))).hint).toBe("meeting_policy:ended");
  });

  it("who reads the events: whoever reads the meeting", async () => {
    expect((await asUser(rep.id, (q) => q("select id from public.meeting_policy_events where organization_id = $1", [org]))).rowCount).toBeGreaterThan(0);
    expect((await asUser(outsider.id, (q) => q("select id from public.meeting_policy_events"))).rowCount).toBe(0);
    expect((await pgError(asUser(owner.id, (q) => q("update public.meeting_policy_events set note = 'no_card' where organization_id = $1", [org])))).code).toBe("42501");
  });

  it("a paid deposit is kept as the fee; cancelled in time it gets a refund task", async () => {
    await setFeatures(org, { booking_deposits: true, payments: true, payment_links: true });
    await asAdmin((q) => q("insert into app.settings (key, value) values ('payment_links_fake', 'on') on conflict (key) do update set value = excluded.value"));
    const late = await meeting(inHours(2));
    const early = await meeting(inHours(72));
    // two paid deposit links, as LNK-02 and the webhook would leave them (the guards bypassed for the arrangement only)
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      for (const m of [late, early]) {
        const id = (
          await q<{ id: string }>(
            "insert into public.payment_links (organization_id, contact_id, amount_agorot, max_installments, expires_on, expires_at, provider, status, status_at) values ($1, $2, 5000, 1, current_date + 5, now() + interval '5 days', 'fake', 'paid', now()) returning id",
            [org, contact],
          )
        ).rows[0].id;
        await q("update public.meetings set deposit_link_id = $2 where id = $1", [m, id]);
      }
    });
    // a late cancel: the fee is the kept deposit (no task)
    await asUser(owner.id, (q) => q("update public.cancellation_policies set late_cancel_action = 'fee' where organization_id = $1", [org]));
    await setStatus(late, "cancelled");
    expect((await events(late))[0]).toMatchObject({ kind: "late_cancel", action: "fee", deposit_kept: true, fee_agorot: 5000, task_id: null });
    // in time: a refund task
    await setStatus(early, "cancelled");
    const [e] = await events(early);
    expect(e).toMatchObject({ kind: "early_cancel", action: "refund_deposit", fee_agorot: 5000 });
    const title = await asAdmin(async (q) => (await q<{ title: string }>("select title from public.tasks where id = $1", [e.task_id])).rows[0].title);
    expect(title).toBe('להחזיר מקדמה: 50 ש"ח');
  });

  it("the public pages show the policy; the helpers are the server's only", async () => {
    const extras = await asAdmin(async (q) => (await q<{ r: R }>("select app.booking_policy_public($1) r", [org])).rows[0].r);
    expect(extras).toEqual({ late_hours: 24, late_cancel: "fee", no_show: "fee", fee_agorot: 8000 });
    expect(await asAdmin(async (q) => (await q<{ r: R | null }>("select app.booking_policy_public($1) r", [otherOrg])).rows[0].r)).toBeNull();
    const granted = await asAdmin(async (q) =>
      (
        await q<{ f: string }>(
          `select f from unnest(array['app.booking_policy_public(uuid)', 'app.cancellation_policy_of(uuid)', 'app.meetings_cancellation_policy()',
                    'app.punch_card_for_meeting(uuid, uuid, uuid, timestamp with time zone)']) f,
                  unnest(array['anon', 'authenticated', 'service_role']) r
            where has_function_privilege(r, f, 'execute')`,
        )
      ).rows,
    );
    expect(granted).toEqual([]);
    void asService;
  });
});
