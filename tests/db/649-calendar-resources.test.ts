import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

const HOUR = 3_600_000;
// a fixed future day at whole hours, so buffers line up
const BASE = Math.ceil((Date.now() + 30 * 24 * HOUR) / HOUR) * HOUR;
const at = (h: number) => new Date(BASE + h * HOUR).toISOString();

/**
 * CAL-17: rooms and equipment a meeting books. One planned meeting at a time per resource (CAL-05's overlap with buffers),
 * judged in the database; cancelled meetings and blocks hold nothing; a series books per occurrence, all or nothing.
 */
describe("calendar resources (CAL-17)", () => {
  let owner: U, rep: U, other: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let room: string, projector: string;

  const setFeatures = (o: string, f: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [o, JSON.stringify(f)]));
  const meeting = (from: number, to: number, by: U = rep, extra = "") =>
    asUser(by.id, async (q) =>
      (
        await q<{ id: string }>(
          `insert into public.meetings (organization_id, title, starts_at, ends_at${extra ? ", buffer_before_minutes, buffer_after_minutes" : ""}) values ($1, 'פגישה', $2, $3${extra ? `, ${extra}` : ""}) returning id`,
          [org, at(from), at(to)],
        )
      ).rows[0].id,
    );
  const book = (m: string, r: string, by: U = rep) =>
    asUser(by.id, (q) => q("insert into public.meeting_resources (organization_id, meeting_id, resource_id) values ($1, $2, $3)", [org, m, r]));

  beforeAll(async () => {
    owner = await createUser("cr-owner");
    org = await createOrg(owner.id, "קליניקה");
    rep = await addMember(org, owner.id, "member", "cr-rep");
    other = await addMember(org, owner.id, "member", "cr-other");
    viewer = await addMember(org, owner.id, "viewer", "cr-viewer");
    outsider = await createUser("cr-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await setFeatures(org, { calendar_resources: true });
    room = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.calendar_resources (organization_id, name, kind) values ($1, 'חדר טיפולים 1', 'room') returning id", [org])).rows[0].id,
    );
    projector = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.calendar_resources (organization_id, name, kind) values ($1, 'מקרן', 'equipment') returning id", [org])).rows[0].id,
    );
  });

  it("the key is off in every plan and in the defaults (owner (902) ב)", async () => {
    const rows = await asAdmin(async (q) => (await q<{ key: string; f: boolean | null }>("select key, (features ->> 'calendar_resources')::boolean f from public.plans")).rows);
    for (const r of rows) expect(r.f, r.key).toBe(false);
    expect(await asAdmin(async (q) => (await q<{ f: boolean }>("select (app.plan_key_defaults() -> 'features' ->> 'calendar_resources')::boolean f")).rows[0].f)).toBe(false);
  });

  it("the list: owners and admins write with the key; switching off and removing need no key; members read; outsiders nothing", async () => {
    // a member may not add
    expect((await pgError(asUser(rep.id, (q) => q("insert into public.calendar_resources (organization_id, name) values ($1, 'x')", [org])))).code).toBe("42501");
    // an outsider gets RLS's plain answer, never the plan's
    expect((await pgError(asUser(outsider.id, (q) => q("insert into public.calendar_resources (organization_id, name) values ($1, 'x')", [org])))).code).toBe("42501");
    expect(await asUser(outsider.id, async (q) => (await q("select id from public.calendar_resources where organization_id = $1", [org])).rowCount)).toBe(0);
    expect(await asUser(viewer.id, async (q) => (await q("select id from public.calendar_resources where organization_id = $1", [org])).rowCount)).toBe(2);
    const extra = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.calendar_resources (organization_id, name) values ($1, 'חדר 2') returning id", [org])).rows[0].id,
    );
    await setFeatures(org, { calendar_resources: false });
    try {
      expect((await pgError(asUser(owner.id, (q) => q("insert into public.calendar_resources (organization_id, name) values ($1, 'חדר 3')", [org])))).hint).toBe("feature:calendar_resources");
      expect((await pgError(asUser(owner.id, (q) => q("update public.calendar_resources set name = 'חדר ב' where id = $1", [extra])))).hint).toBe("feature:calendar_resources");
      await asUser(owner.id, (q) => q("update public.calendar_resources set is_active = false where id = $1", [extra]));
      expect((await pgError(asUser(owner.id, (q) => q("update public.calendar_resources set is_active = true where id = $1", [extra])))).hint).toBe("feature:calendar_resources");
      await asUser(owner.id, (q) => q("delete from public.calendar_resources where id = $1", [extra]));
    } finally {
      await setFeatures(org, { calendar_resources: true });
    }
    // names are unique ignoring case
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.calendar_resources (organization_id, name) values ($1, 'מקרן')", [org])))).code).toBe("23505");
  });

  it("at most 50 per business", async () => {
    const o = await createOrg(owner.id, "עסק מלא");
    await setFeatures(o, { calendar_resources: true });
    await asAdmin((q) => q("insert into public.calendar_resources (organization_id, name) select $1, 'r' || g from generate_series(1, 50) g", [o]));
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.calendar_resources (organization_id, name) values ($1, 'עוד')", [o])))).hint).toBe("calendar_resources:max");
  });

  it("one planned meeting at a time; buffers count like CAL-05; cancelling frees; re-planning is judged again", async () => {
    const a = await meeting(0, 1);
    await book(a, room);
    const b = await meeting(0.5, 1.5, other);
    const taken = await pgError(book(b, room, other));
    expect(taken.hint).toBe("meeting_resource:taken");
    // another resource is free
    await book(b, projector, other);
    // back to back is fine
    const c = await meeting(1, 2);
    await book(c, room);
    // a meeting falling into another's buffer is refused, two buffers may touch
    const d = await meeting(3, 4, rep, "0, 30");
    await book(d, room);
    const e = await meeting(4.25, 5, other);
    expect((await pgError(book(e, room, other))).hint).toBe("meeting_resource:taken");
    const f = await meeting(4.5, 5.5, other, "30, 0");
    await book(f, room, other);
    // cancelling frees the resource
    await asUser(other.id, (q) => q("update public.meetings set status = 'cancelled' where id = $1", [b]));
    await asUser(rep.id, (q) => q("update public.meetings set status = 'cancelled' where id = $1", [c]));
    const g = await meeting(1.25, 2, other);
    await book(g, room, other);
    // a cancelled meeting that returns to planned is judged again
    expect((await pgError(asUser(rep.id, (q) => q("update public.meetings set status = 'planned' where id = $1", [c])))).hint).toBe("meeting_resource:taken");
    // moving a meeting onto a held resource is refused, for every writer
    expect((await pgError(asUser(rep.id, (q) => q("update public.meetings set starts_at = $2, ends_at = $3 where id = $1", [d, at(0.75), at(1.25)])))).hint).toBe("meeting_resource:taken");
    expect((await pgError(asAdmin((q) => q("update public.meetings set starts_at = $2, ends_at = $3 where id = $1", [d, at(0.75), at(1.25)])))).hint).toBe("meeting_resource:taken");
    // a widened buffer is judged too
    expect((await pgError(asUser(rep.id, (q) => q("update public.meetings set buffer_after_minutes = 60 where id = $1", [a])))).hint).toBe("meeting_resource:taken");
    // a held meeting holds nothing
    await asUser(rep.id, (q) => q("update public.meetings set status = 'held' where id = $1", [a]));
    const h = await meeting(0, 0.5);
    await book(h, room);
  });

  it("blocks hold nothing; an inactive resource cannot be booked; the key is needed to book, not to remove", async () => {
    const block = await asUser(rep.id, async (q) =>
      (await q<{ id: string }>("insert into public.meetings (organization_id, title, starts_at, ends_at, is_block, reminder_minutes) values ($1, 'חסום', $2, $3, true, null) returning id", [org, at(20), at(21)])).rows[0].id,
    );
    expect((await pgError(book(block, room))).hint).toBe("meeting_resource:block");
    const off = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.calendar_resources (organization_id, name, is_active) values ($1, 'כבוי', false) returning id", [org])).rows[0].id,
    );
    const m = await meeting(22, 23);
    expect((await pgError(book(m, off))).hint).toBe("meeting_resource:inactive");
    await book(m, projector);
    await setFeatures(org, { calendar_resources: false });
    try {
      const n = await meeting(24, 25);
      expect((await pgError(book(n, room))).hint).toBe("feature:calendar_resources");
      expect(await asUser(rep.id, async (q) => (await q("delete from public.meeting_resources where meeting_id = $1", [m])).rowCount)).toBe(1);
    } finally {
      await setFeatures(org, { calendar_resources: true });
    }
  });

  it("links follow the meeting's rights; the picker answers free or taken only, to members", async () => {
    const m = await meeting(30, 31);
    // a viewer may not book; an outsider gets RLS's answer
    expect((await pgError(book(m, projector, viewer))).code).toBe("42501");
    expect((await pgError(asUser(outsider.id, (q) => q("insert into public.meeting_resources (organization_id, meeting_id, resource_id) values ($1, $2, $3)", [org, m, room])))).code).toBe("42501");
    await book(m, room);
    // a colleague who may not edit the meeting neither adds nor removes its resources
    expect((await pgError(book(m, projector, other))).code).toBe("42501");
    expect(await asUser(other.id, async (q) => (await q("delete from public.meeting_resources where meeting_id = $1", [m])).rowCount)).toBe(0);
    expect(await asUser(viewer.id, async (q) => (await q("delete from public.meeting_resources where meeting_id = $1", [m])).rowCount)).toBe(0);
    const picker = (by: U, exclude: string | null) =>
      asUser(by.id, async (q) =>
        (
          await q<{ r: { enabled: boolean; resources: Array<{ id: string; taken: boolean; held: boolean }> } }>(
            "select public.calendar_resources_for_meeting($1, $2, $3, 0, 0, $4) r",
            [org, at(30.5), at(31.5), exclude],
          )
        ).rows[0].r,
      );
    const seen = await picker(other, null);
    expect(seen.enabled).toBe(true);
    expect(seen.resources.find((r) => r.id === room)?.taken).toBe(true);
    expect(seen.resources.find((r) => r.id === projector)?.taken).toBe(false);
    expect(JSON.stringify(seen)).not.toContain(m);
    // the meeting's own editor sees its resource held and free for itself
    const own = await picker(rep, m);
    expect(own.resources.find((r) => r.id === room)).toMatchObject({ held: true, taken: false });
    expect((await pgError(picker(outsider, null))).code).toBe("42501");
  });

  it("a series books per occurrence, all or nothing", async () => {
    const day = (h: number) => ({ starts_at: at(h), ends_at: at(h + 1) });
    const made = await asUser(rep.id, async (q) =>
      (
        await q<{ r: { ids: string[] } }>("select public.create_meeting_series($1, $2, $3, '{}') as r", [
          org,
          JSON.stringify({ title: "טיפול שבועי", resource_ids: [room] }),
          JSON.stringify([day(100), day(268), day(436)]),
        ])
      ).rows[0].r,
    );
    expect(await asAdmin(async (q) => (await q("select 1 from public.meeting_resources where meeting_id = any($1) and resource_id = $2", [made.ids, room])).rowCount)).toBe(3);
    // the second week clashes: nothing is made
    const before = await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from public.meetings where organization_id = $1", [org])).rows[0].n);
    const clash = await pgError(
      asUser(other.id, (q) =>
        q("select public.create_meeting_series($1, $2, $3, '{}')", [org, JSON.stringify({ title: "x", resource_ids: [room] }), JSON.stringify([day(268.5), day(500)])]),
      ),
    );
    expect(clash.hint).toBe("meeting_resource:taken");
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from public.meetings where organization_id = $1", [org])).rows[0].n)).toBe(before);
    expect(
      (await pgError(asUser(rep.id, (q) => q("select public.create_meeting_series($1, $2, $3, '{}')", [org, JSON.stringify({ title: "x", resource_ids: ["nope"] }), JSON.stringify([day(600), day(768)])])))).hint,
    ).toBe("meeting_series:invalid");
  });

  it("a meeting type change brings its buffers, and the room is judged again", async () => {
    const wide = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.meeting_types (organization_id, name, duration_minutes, buffer_after_minutes) values ($1, 'טיפול ארוך', 60, 60) returning id", [org])).rows[0].id,
    );
    const a = await meeting(50, 51);
    await book(a, room);
    const b = await meeting(51.5, 52.5, other);
    await book(b, room, other);
    // the type's 60 minutes after would reach b: refused
    expect((await pgError(asUser(rep.id, (q) => q("update public.meetings set meeting_type_id = $2 where id = $1", [a, wide])))).hint).toBe("meeting_resource:taken");
  });

  it("someone who may not edit the meeting never learns that a room is taken", async () => {
    const a = await meeting(60, 61);
    await book(a, room);
    const b = await meeting(60, 61);
    // `other` may not edit rep's meeting b: RLS's plain answer, no hint or time
    const refused = await pgError(book(b, room, other));
    expect(refused.code).toBe("42501");
    expect(refused.hint ?? null).toBeNull();
    // a server write is still judged
    expect((await pgError(asAdmin((q) => q("insert into public.meeting_resources (organization_id, meeting_id, resource_id) values ($1, $2, $3)", [org, b, room])))).hint).toBe(
      "meeting_resource:taken",
    );
  });

  it("a link made while the same meeting is being moved waits, and sees the move (meeting row first, then the resource)", async () => {
    const held = await meeting(70, 71, other);
    await book(held, room, other);
    const moving = await meeting(80, 81);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let moved!: () => void;
    const movedDone = new Promise<void>((resolve) => (moved = resolve));
    // transaction A moves the meeting onto the held room's time and keeps its row lock until released
    const a = asAdmin(async (q) => {
      await q("update public.meetings set starts_at = $2, ends_at = $3 where id = $1", [moving, at(70.25), at(70.75)]);
      moved();
      await gate;
    });
    await movedDone;
    // transaction B links the room to the same meeting meanwhile: it must wait for A, then see the new time
    const b = pgError(book(moving, room));
    const waiting = async () =>
      asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()")).rows[0].n);
    for (let i = 0; i < 50 && (await waiting()) === 0; i += 1) await new Promise((r) => setTimeout(r, 50));
    expect(await waiting()).toBeGreaterThan(0);
    release();
    await a;
    expect((await b).hint).toBe("meeting_resource:taken");
  });

  it("a resource of another business cannot be booked", async () => {
    await setFeatures(otherOrg, { calendar_resources: true });
    const foreign = await asUser(outsider.id, async (q) =>
      (await q<{ id: string }>("insert into public.calendar_resources (organization_id, name) values ($1, 'חדר זר') returning id", [otherOrg])).rows[0].id,
    );
    const m = await meeting(40, 41);
    expect((await pgError(book(m, foreign))).code).toMatch(/^(23503|P0001)$/);
  });
});
