import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type R = Record<string, unknown>;

const HOUR = 3_600_000;
const inHours = (h: number) => new Date(Date.now() + h * HOUR).toISOString();

/**
 * PKG-05: classes. A meeting with a capacity takes enrollments: enrolled while there is room, else waitlisted; a cancel hands
 * the place to the first one waiting; attendance uses a punch card entry (attended) or runs PKG-04's no-show action (absent).
 */
describe("group classes (PKG-05)", () => {
  let owner: U, rep: U, other: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let type: string;
  const contacts: string[] = [];
  let card: string;

  const setFeatures = (o: string, f: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [o, JSON.stringify(f)]));
  const newClass = (startsAt: string, capacity = 2, by: U = rep) =>
    asUser(by.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.meetings (organization_id, title, starts_at, ends_at, meeting_type_id, capacity) values ($1, 'יוגה', $2, $2::timestamptz + interval '1 hour', $3, $4) returning id",
          [org, startsAt, type, capacity],
        )
      ).rows[0].id,
    );
  const enroll = (meeting: string, contact: string, by: U = rep) =>
    asUser(by.id, async (q) =>
      (await q<{ id: string; status: string }>("insert into public.class_enrollments (organization_id, meeting_id, contact_id) values ($1, $2, $3) returning id, status", [org, meeting, contact])).rows[0],
    );
  const set = (id: string, patch: string, by: U = rep) => asUser(by.id, (q) => q(`update public.class_enrollments set ${patch} where id = $1`, [id]));
  const row = (id: string) =>
    asAdmin(async (q) => (await q<R>("select status, attendance, punch_card_use_id, cancelled_by from public.class_enrollments where id = $1", [id])).rows[0]);
  const liveUses = () => asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from public.punch_card_uses where card_id = $1 and returned_at is null", [card])).rows[0].n);

  beforeAll(async () => {
    owner = await createUser("gc-owner");
    org = await createOrg(owner.id, "סטודיו");
    rep = await addMember(org, owner.id, "member", "gc-rep");
    other = await addMember(org, owner.id, "member", "gc-other");
    viewer = await addMember(org, owner.id, "viewer", "gc-viewer");
    outsider = await createUser("gc-outsider");
    otherOrg = await createOrg(outsider.id, "סטודיו אחר");
    await setFeatures(org, { punch_cards: true, products: true });
    type = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.meeting_types (organization_id, name, duration_minutes) values ($1, 'שיעור קבוצתי', 60) returning id", [org])).rows[0].id,
    );
    for (const name of ["דנה", "רון", "טל"]) {
      contacts.push(await asUser(rep.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, $2) returning id", [org, name])).rows[0].id));
    }
    card = await asAdmin(async (q) => {
      const product = (
        await q<{ id: string }>(
          "insert into public.products (organization_id, name, kind, price_agorot, punch_entries, punch_meeting_type_ids) values ($1, 'כרטיסיית שיעורים', 'punch_card', 50000, 10, array[$2::uuid]) returning id",
          [org, type],
        )
      ).rows[0].id;
      return (
        await q<{ id: string }>(
          "insert into public.punch_cards (organization_id, contact_id, product_id, name, entries_total, status, activated_at) values ($1, $2, $3, 'כרטיסייה', 10, 'active', now() - interval '1 day') returning id",
          [org, contacts[0], product],
        )
      ).rows[0].id;
    });
  });

  it("the key is basic and up (owner (967) ב); a capacity needs it; a class has no lead or contact of its own", async () => {
    const rows = await asAdmin(async (q) => (await q<{ key: string; f: boolean | null }>("select key, (features ->> 'group_classes')::boolean f from public.plans")).rows);
    const expected: Record<string, boolean> = { free: false, personal: false, basic: true, pro: true, business: true };
    for (const r of rows) expect(r.f, r.key).toBe(expected[r.key]);
    await setFeatures(org, { group_classes: false });
    expect((await pgError(newClass(inHours(48)))).hint).toBe("feature:group_classes");
    await setFeatures(org, { group_classes: true });
    expect((await pgError(newClass(inHours(48), 1))).code).toBe("23514");
    expect(
      (await pgError(asUser(rep.id, (q) => q("insert into public.meetings (organization_id, title, starts_at, ends_at, contact_id, capacity) values ($1, 'x', now() + interval '1 day', now() + interval '1 day 1 hour', $2, 5)", [org, contacts[0]])))).code,
    ).toBe("23514");
  });

  it("owner (964) ב: a weekly series copies the capacity to every meeting; each meeting changes on its own", async () => {
    await setFeatures(org, { group_classes: true });
    const day = (h: number) => ({ starts_at: inHours(h), ends_at: inHours(h + 1) });
    const made = await asUser(rep.id, async (q) =>
      (
        await q<{ r: { ids: string[] } }>("select public.create_meeting_series($1, $2, $3, '{}') as r", [
          org,
          JSON.stringify({ title: "יוגה שבועית", meeting_type_id: type, capacity: 8 }),
          JSON.stringify([day(24 * 3), day(24 * 10), day(24 * 17)]),
        ])
      ).rows[0].r,
    );
    expect(made.ids).toHaveLength(3);
    const caps = async () =>
      asAdmin(async (q) => (await q<{ id: string; capacity: number }>("select id, capacity from public.meetings where id = any($1) order by series_index", [made.ids])).rows.map((r) => r.capacity));
    expect(await caps()).toEqual([8, 8, 8]);
    await asUser(rep.id, (q) => q("update public.meetings set capacity = 12 where id = $1", [made.ids[1]]));
    expect(await caps()).toEqual([8, 12, 8]);
    // a series still judges each capacity: out of range is refused, and a non-number is invalid
    expect(
      (await pgError(asUser(rep.id, (q) => q("select public.create_meeting_series($1, $2, $3, '{}')", [org, JSON.stringify({ title: "x", capacity: 1 }), JSON.stringify([day(200), day(368)])])))).code,
    ).toBe("23514");
    expect(
      (await pgError(asUser(rep.id, (q) => q("select public.create_meeting_series($1, $2, $3, '{}')", [org, JSON.stringify({ title: "x", capacity: "many" }), JSON.stringify([day(200), day(368)])])))).hint,
    ).toBe("meeting_series:invalid");
    // without the key the series is refused as a single class is
    await setFeatures(org, { group_classes: false });
    try {
      expect(
        (await pgError(asUser(rep.id, (q) => q("select public.create_meeting_series($1, $2, $3, '{}')", [org, JSON.stringify({ title: "x", capacity: 5 }), JSON.stringify([day(200), day(368)])])))).hint,
      ).toBe("feature:group_classes");
    } finally {
      await setFeatures(org, { group_classes: true });
    }
  });

  it("enrolled while there is room, then waitlisted; one live enrollment per person; a cancel moves the first one waiting up", async () => {
    const m = await newClass(inHours(48));
    expect((await enroll(m, contacts[0])).status).toBe("enrolled");
    expect((await enroll(m, contacts[1])).status).toBe("enrolled");
    const third = await enroll(m, contacts[2]);
    expect(third.status).toBe("waitlisted");
    expect((await pgError(enroll(m, contacts[0]))).code).toBe("23505");
    // a person may not enrol a waiting one into a full class, nor set waitlisted
    expect((await pgError(set(third.id, "status = 'enrolled'"))).hint).toBe("class:full");
    const firstId = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.class_enrollments where meeting_id = $1 and contact_id = $2", [m, contacts[0]])).rows[0].id);
    expect((await pgError(set(firstId, "status = 'waitlisted'"))).hint).toBe("class:status");
    // the capacity never goes below the people enrolled
    expect((await pgError(asUser(rep.id, (q) => q("update public.meetings set capacity = 1 where id = $1", [m])))).hint).toBe("class:capacity_below");
    expect((await pgError(asUser(rep.id, (q) => q("update public.meetings set capacity = null where id = $1", [m])))).hint).toBe("class:has_enrollments");
    await set(firstId, "status = 'cancelled'");
    expect(await row(firstId)).toMatchObject({ status: "cancelled", cancelled_by: rep.id });
    expect((await row(third.id)).status).toBe("enrolled");
    const notices = await asAdmin(async (q) => (await q<{ title: string }>("select title from public.notifications where organization_id = $1 and user_id = $2 and title = 'מקום התפנה בשיעור'", [org, rep.id])).rows);
    expect(notices).toHaveLength(1);
    // a cancelled enrollment changes no more
    expect((await pgError(set(firstId, "status = 'enrolled'"))).hint).toBe("class:cancelled");
  });

  it("attendance: only once the class started; attended uses an entry, unmarking gives it back", async () => {
    const ahead = await newClass(inHours(5), 5);
    const e = await enroll(ahead, contacts[0]);
    expect((await pgError(set(e.id, "attendance = 'attended'"))).hint).toBe("class:not_started");
    // a class under way (made earlier, as the server; enrollment is for classes still ahead)
    const now = await newClass(inHours(3), 5);
    const live = await enroll(now, contacts[0]);
    await asAdmin((q) => q("update public.meetings set starts_at = now() - interval '10 minutes', ends_at = now() + interval '50 minutes' where id = $1", [now]));
    const before = await liveUses();
    await set(live.id, "attendance = 'attended'");
    expect(await liveUses()).toBe(before + 1);
    expect((await row(live.id)).punch_card_use_id).not.toBeNull();
    await set(live.id, "attendance = null");
    expect(await liveUses()).toBe(before);
    expect((await row(live.id)).punch_card_use_id).toBeNull();
  });

  it("absent runs the no-show policy for that person; a cancel runs nothing (delta item 3)", async () => {
    await setFeatures(org, { cancellation_policy: true });
    await asUser(owner.id, (q) =>
      q("insert into public.cancellation_policies (organization_id, enabled, late_hours, late_cancel_action, no_show_action, fee_agorot) values ($1, true, 24, 'fee', 'use_entry', 6000)", [org]),
    );
    const m = await newClass(inHours(3), 5);
    const a = await enroll(m, contacts[0]);
    const b = await enroll(m, contacts[1]);
    const c = await enroll(m, contacts[2]);
    // a late cancel records nothing automatic: by a staff member (review item 2), and with no session either (classes have no
    // customer link, so only "absent" runs the policy)
    await set(c.id, "status = 'cancelled'");
    await asAdmin((q) => q("update public.class_enrollments set status = 'cancelled' where id = $1", [b.id]));
    expect(await asAdmin(async (q) => (await q("select 1 from public.meeting_policy_events where enrollment_id = any($1::uuid[])", [[b.id, c.id]])).rowCount)).toBe(0);
    // absent: an entry of the card
    await asAdmin((q) => q("update public.meetings set starts_at = now() - interval '10 minutes', ends_at = now() + interval '50 minutes' where id = $1", [m]));
    const before = await liveUses();
    await set(a.id, "attendance = 'absent'");
    expect(await liveUses()).toBe(before + 1);
    const kinds = await asAdmin(async (q) => (await q<{ policy_kind: string }>("select u.policy_kind from public.punch_card_uses u where u.enrollment_id = $1 and u.returned_at is null", [a.id])).rows);
    expect(kinds).toEqual([{ policy_kind: "no_show" }]);
    // marked attended after all: the policy's entry goes back and the attendance's own entry is used
    await set(a.id, "attendance = 'attended'");
    expect(await liveUses()).toBe(before + 1);
    const after = await asAdmin(async (q) => (await q<{ policy_kind: string | null }>("select u.policy_kind from public.punch_card_uses u where u.enrollment_id = $1 and u.returned_at is null", [a.id])).rows);
    expect(after).toEqual([{ policy_kind: null }]);
  });

  it("who reads and writes a roster: the class's readers read, its editors write; viewers and outsiders neither", async () => {
    const m = await newClass(inHours(72), 5);
    const e = await enroll(m, contacts[2]);
    // another member reads the class (business-wide visibility) but may not edit it
    const readsClass = await asUser(other.id, async (q) => (await q("select 1 from public.meetings where id = $1", [m])).rowCount);
    expect(await asUser(other.id, async (q) => (await q("select 1 from public.class_enrollments where id = $1", [e.id])).rowCount)).toBe(readsClass);
    expect(await asUser(other.id, async (q) => (await q("update public.class_enrollments set status = 'cancelled' where id = $1", [e.id])).rowCount)).toBe(0);
    expect((await pgError(enroll(m, contacts[0], viewer))).code).toBe("42501");
    expect((await pgError(enroll(m, contacts[0], outsider))).code).toBe("42501");
    expect(await asUser(outsider.id, async (q) => (await q("select 1 from public.class_enrollments where organization_id = $1", [org])).rowCount)).toBe(0);
    // no delete for anyone; the owner of the business edits every class
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.class_enrollments where id = $1", [e.id])))).code).toBe("42501");
    expect(await asUser(owner.id, async (q) => (await q("update public.class_enrollments set status = 'cancelled' where id = $1 returning id", [e.id])).rowCount)).toBe(1);
    // the screen's question
    expect(await asUser(rep.id, async (q) => (await q<{ ok: boolean }>("select public.class_editable($1, $2) ok", [org, m])).rows[0].ok)).toBe(true);
    expect(await asUser(viewer.id, async (q) => (await q<{ ok: boolean }>("select public.class_editable($1, $2) ok", [org, m])).rows[0].ok)).toBe(false);
    void otherOrg;
  });

  it("an ordinary meeting or a class that ended takes no enrollment", async () => {
    const plain = await asUser(rep.id, async (q) =>
      (await q<{ id: string }>("insert into public.meetings (organization_id, title, starts_at, ends_at) values ($1, 'פגישה', now() + interval '1 day', now() + interval '1 day 1 hour') returning id", [org])).rows[0].id,
    );
    expect((await pgError(enroll(plain, contacts[0]))).hint).toBe("class:not_class");
    const past = await newClass(inHours(4), 5);
    await asAdmin((q) => q("update public.meetings set starts_at = now() - interval '3 hours', ends_at = now() - interval '2 hours' where id = $1", [past]));
    expect((await pgError(enroll(past, contacts[0]))).hint).toBe("class:closed");
  });

  it("attendance in a business that cannot write uses no entry (review item 7)", async () => {
    const m = await newClass(inHours(3), 5);
    const e = await enroll(m, contacts[0]);
    await asAdmin((q) => q("update public.meetings set starts_at = now() - interval '10 minutes', ends_at = now() + interval '50 minutes' where id = $1", [m]));
    const status = await asAdmin(async (q) => (await q<{ status: string }>("select status from public.organizations where id = $1", [org])).rows[0].status);
    const before = await liveUses();
    await asAdmin(async (q) => {
      await q("update public.organizations set status = 'read_only' where id = $1", [org]);
      await q("update public.class_enrollments set attendance = 'attended' where id = $1", [e.id]);
      await q("update public.organizations set status = $2 where id = $1", [org, status]);
    });
    expect(await liveUses()).toBe(before);
    expect((await row(e.id)).punch_card_use_id).toBeNull();
  });

  it("a roster never shows a person the reader cannot read (review item 8)", async () => {
    const m = await newClass(inHours(120), 5);
    const e = await enroll(m, contacts[1]);
    // `other` takes part in the class (reads it) but, with records visible to their owners only, not rep's contact
    await asUser(rep.id, (q) => q("insert into public.meeting_participants (organization_id, meeting_id, user_id) values ($1, $2, $3)", [org, m, other.id]));
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    try {
      expect(await asUser(other.id, async (q) => (await q("select 1 from public.meetings where id = $1", [m])).rowCount)).toBe(1);
      expect(await asUser(other.id, async (q) => (await q("select 1 from public.contacts where id = $1", [contacts[1]])).rowCount)).toBe(0);
      expect(await asUser(other.id, async (q) => (await q("select 1 from public.class_enrollments where id = $1", [e.id])).rowCount)).toBe(0);
      expect(await asUser(rep.id, async (q) => (await q("select 1 from public.class_enrollments where id = $1", [e.id])).rowCount)).toBe(1);
      // delta item 4: the true counts reach whoever reads the class (counts only), so no one sees room that is not there
      await enroll(m, contacts[2]);
      const counts = (u: U) =>
        asUser(u.id, async (q) =>
          (await q<{ meeting_id: string; enrolled: number; waitlisted: number }>("select * from public.class_counts($1, array[$2::uuid])", [org, m])).rows,
        );
      expect(await asUser(other.id, async (q) => (await q("select 1 from public.class_enrollments where meeting_id = $1", [m])).rowCount)).toBe(0);
      expect(await counts(other)).toEqual([{ meeting_id: m, enrolled: 2, waitlisted: 0 }]);
      expect(await counts(rep)).toEqual([{ meeting_id: m, enrolled: 2, waitlisted: 0 }]);
      // a member of the business who does not read the class, and an outsider: nothing
      expect(await counts(viewer)).toEqual([]);
      expect(await asUser(outsider.id, async (q) => (await q("select * from public.class_counts($1, array[$2::uuid])", [org, m])).rowCount)).toBe(0);
      // a full class with one waiting: the waiting one counts too
      const full = await newClass(inHours(130), 2);
      await enroll(full, contacts[0]);
      await enroll(full, contacts[1]);
      await enroll(full, contacts[2]);
      expect(await asUser(rep.id, async (q) => (await q<{ enrolled: number; waitlisted: number }>("select enrolled, waitlisted from public.class_counts($1, array[$2::uuid])", [org, full])).rows)).toEqual([
        { enrolled: 2, waitlisted: 1 },
      ]);
    } finally {
      await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
  });

  it("a person's erasure erases their waitlist entries', enrollments' and policy events' entries and the waive reason (review item 5)", async () => {
    const lead = await asUser(rep.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.leads (organization_id, status_id, full_name) select $1, s.id, 'ליד למחיקה' from public.lead_statuses s where s.organization_id = $1 order by s.is_default desc, s.position limit 1 returning id",
          [org],
        )
      ).rows[0].id,
    );
    const m = await newClass(inHours(3), 5);
    const e = await asUser(rep.id, async (q) =>
      (await q<{ id: string }>("insert into public.class_enrollments (organization_id, meeting_id, lead_id) values ($1, $2, $3) returning id", [org, m, lead])).rows[0].id,
    );
    await asAdmin((q) => q("update public.meetings set starts_at = now() - interval '10 minutes', ends_at = now() + interval '50 minutes' where id = $1", [m]));
    // absent: the policy's no-show (use_entry; a lead holds no card, so an event with note no_person)
    await set(e, "attendance = 'absent'");
    const event = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.meeting_policy_events where enrollment_id = $1", [e])).rows[0].id);
    await asUser(owner.id, (q) => q("select public.meeting_policy_waive($1, $2, 'ליד למחיקה ביקש')", [org, event]));
    const page = await asUser(rep.id, async (q) =>
      (await q<{ id: string }>("insert into public.booking_pages (organization_id, user_id, title, meeting_type_id, is_active) values ($1, $2, 'דף', $3, false) returning id", [org, rep.id, type])).rows[0].id,
    );
    const entry = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.booking_waitlist_entries (organization_id, page_id, wanted_on, lead_id) values ($1, $2, current_date + 2, $3) returning id", [org, page, lead])).rows[0].id,
    );
    await asAdmin(async (q) => {
      await q("delete from public.leads where id = $1", [lead]);
      await q("select app.audit_erase_core($1, 'leads', $2, null)", [org, lead]);
    });
    const left = await asAdmin(async (q) =>
      (
        await q<{ entity_type: string }>(
          "select entity_type from public.audit_log where organization_id = $1 and entity_id = any($2::uuid[]) and changes is distinct from '{\"erased\": true}'::jsonb",
          [org, [e, event, entry]],
        )
      ).rows,
    );
    expect(left).toEqual([]);
    const total = await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from public.audit_log where organization_id = $1 and entity_id = any($2::uuid[])", [org, [e, event, entry]])).rows[0].n);
    expect(total).toBeGreaterThan(2);
    // the event went with the person (cascade): nothing of it, its waive reason included, is left outside erased entries
    expect(await asAdmin(async (q) => (await q("select 1 from public.meeting_policy_events where id = $1", [event])).rowCount)).toBe(0);
  });

  it("conversion moves a lead's enrollment to its contact; the helpers are the server's only", async () => {
    const m = await newClass(inHours(96), 5);
    const lead = await asUser(rep.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.leads (organization_id, status_id, full_name) select $1, s.id, 'ליד לשיעור' from public.lead_statuses s where s.organization_id = $1 order by s.is_default desc, s.position limit 1 returning id",
          [org],
        )
      ).rows[0].id,
    );
    const e = await asUser(rep.id, async (q) =>
      (await q<{ id: string }>("insert into public.class_enrollments (organization_id, meeting_id, lead_id) values ($1, $2, $3) returning id", [org, m, lead])).rows[0].id,
    );
    await asUser(rep.id, (q) => q("select public.convert_lead($1, false)", [lead]));
    const moved = await asAdmin(async (q) =>
      (await q<{ lead_id: string | null; contact_id: string | null }>("select lead_id, contact_id from public.class_enrollments where id = $1", [e])).rows[0],
    );
    expect(moved.lead_id).toBeNull();
    expect(moved.contact_id).not.toBeNull();
    const granted = await asAdmin(async (q) =>
      (
        await q<{ f: string }>(
          `select f from unnest(array['app.class_enrollments_check()', 'app.class_enrollments_after()', 'app.meetings_class_check()',
                    'app.enrollment_cancellation_policy(public.class_enrollments, public.meetings, text)']) f,
                  unnest(array['anon', 'authenticated', 'service_role']) r
            where has_function_privilege(r, f, 'execute')`,
        )
      ).rows,
    );
    expect(granted).toEqual([]);
  });
});
