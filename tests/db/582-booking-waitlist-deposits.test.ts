import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type R = Record<string, unknown>;

const DAY = 86_400_000;
const ALL_WEEK = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [{ start: "09:00", end: "17:00" }]]));
const dayAhead = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00Z`).toISOString();

/**
 * CAL-16: the booking page's waitlist and deposit. Two new plan keys (booking_waitlist, booking_deposits), off everywhere.
 * Everything goes through the existing page functions (booking_submit, booking_page_public, booking_manage_public,
 * booking_manage_change) and LNK-02's payment links; no customer message is sent.
 */
describe("booking waitlist and deposit (CAL-16)", () => {
  let owner: U, rep: U, other: U, outsider: U;
  let org: string, otherOrg: string;
  let type: string;
  let pageId: string;
  let token: string;
  const target = dayAhead(3);

  const setFeatures = (o: string, f: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [o, JSON.stringify(f)]));
  const publicPage = (t: string) => asService(async (q) => (await q<{ r: R }>("select public.booking_page_public($1, $2) as r", [t, target])).rows[0].r);
  const submit = (t: string, startsAt: string | null, payload: R, ip: string | null = null) =>
    asService(async (q) => (await q<{ r: R }>("select public.booking_submit($1, $2, $3, $4, null, false) as r", [t, startsAt, JSON.stringify(payload), ip])).rows[0].r);
  const manage = (t: string) => asService(async (q) => (await q<{ r: R }>("select public.booking_manage_public($1, null, null) as r", [t])).rows[0].r);
  const person = (n: string) => ({ full_name: `ממתין ${n}`, phone: `050-77700${n.padStart(2, "0")}` });

  beforeAll(async () => {
    owner = await createUser("wl-owner");
    org = await createOrg(owner.id, "עסק ההמתנה");
    rep = await addMember(org, owner.id, "member", "wl-rep");
    other = await addMember(org, owner.id, "member", "wl-other");
    outsider = await createUser("wl-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await asAdmin(async (q) => {
      await q("insert into app.settings (key, value) values ('payment_links_fake', 'on') on conflict (key) do update set value = excluded.value");
      for (const o of [org, otherOrg]) {
        await q("update public.organizations set timezone = 'UTC' where id = $1", [o]);
        await q(
          `insert into public.org_calendar_settings (organization_id, rest_weekdays, holidays_rest, holiday_eves_rest, rest_occasions)
           values ($1, '{}', false, false, '{}')
           on conflict (organization_id) do update set rest_weekdays = '{}', holidays_rest = false, holiday_eves_rest = false, rest_occasions = '{}'`,
          [o],
        );
      }
      await q("update public.profiles set working_hours = $2, timezone = null where id = any($1::uuid[])", [[rep.id, other.id], JSON.stringify(ALL_WEEK)]);
    });
    type = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.meeting_types (organization_id, name, duration_minutes) values ($1, 'שיעור', 60) returning id", [org])).rows[0].id,
    );
    const page = await asUser(rep.id, async (q) =>
      (
        await q<{ id: string; token: string }>(
          "insert into public.booking_pages (organization_id, user_id, title, meeting_type_id, min_notice_minutes, max_days_ahead, slot_step_minutes) values ($1, $2, 'תור לשיעור', $3, 0, 14, 60) returning id, token",
          [org, rep.id, type],
        )
      ).rows[0],
    );
    pageId = page.id;
    token = page.token;
  });

  it("the two keys are basic and up (owner (967) ב) and off in the defaults", async () => {
    const rows = await asAdmin(async (q) => (await q<{ key: string; w: boolean | null; d: boolean | null }>("select key, (features ->> 'booking_waitlist')::boolean w, (features ->> 'booking_deposits')::boolean d from public.plans")).rows);
    expect(rows.length).toBeGreaterThan(0);
    const expected: Record<string, boolean> = { free: false, personal: false, basic: true, pro: true, business: true };
    for (const r of rows) expect([r.key, r.w, r.d]).toEqual([r.key, expected[r.key], expected[r.key]]);
    const defaults = await asAdmin(async (q) => (await q<{ f: R }>("select app.plan_key_defaults() -> 'features' f")).rows[0].f);
    expect(defaults).toMatchObject({ booking_waitlist: false, booking_deposits: false });
  });

  it("switching on needs the keys; switching off never does", async () => {
    // the trial's plan holds both keys since (967) ב: the overrides take them away
    await setFeatures(org, { booking_waitlist: false, booking_deposits: false });
    expect((await pgError(asUser(rep.id, (q) => q("update public.booking_pages set waitlist_enabled = true where id = $1", [pageId])))).hint).toBe("feature:booking_waitlist");
    expect((await pgError(asUser(rep.id, (q) => q("update public.booking_pages set deposit_agorot = 5000 where id = $1", [pageId])))).hint).toBe("feature:booking_deposits");
    await setFeatures(org, { booking_deposits: true, payments: false });
    expect((await pgError(asUser(rep.id, (q) => q("update public.booking_pages set deposit_agorot = 5000 where id = $1", [pageId])))).hint).toBe("feature:payments");
    await setFeatures(org, { booking_deposits: false, payments: true });
    await setFeatures(org, { booking_waitlist: true });
    await asUser(rep.id, (q) => q("update public.booking_pages set waitlist_enabled = true where id = $1", [pageId]));
    await setFeatures(org, { booking_waitlist: false });
    // off again without the key, and no change to an unrelated field is refused while on
    await asUser(rep.id, (q) => q("update public.booking_pages set title = 'תור לשיעור' where id = $1", [pageId]));
    await asUser(rep.id, (q) => q("update public.booking_pages set waitlist_enabled = false where id = $1", [pageId]));
    // the range of a deposit
    await setFeatures(org, { booking_waitlist: true, booking_deposits: true, payments: true, payment_links: true });
    expect((await pgError(asUser(rep.id, (q) => q("update public.booking_pages set deposit_agorot = 50 where id = $1", [pageId])))).code).toBe("23514");
    await asUser(rep.id, (q) => q("update public.booking_pages set waitlist_enabled = true where id = $1", [pageId]));
  });

  it("the page says it takes waitlist requests; a request makes one entry per person and day", async () => {
    expect(await publicPage(token)).toMatchObject({ waitlist: true });
    expect((await publicPage(token)).deposit_agorot).toBeUndefined();
    const reply = await submit(token, null, { ...person("1"), waitlist_on: target });
    expect(reply).toEqual({ status: "waitlisted", wanted_on: target, time_zone: "UTC" });
    // the same person and day again: still one entry
    expect((await submit(token, null, { ...person("1"), waitlist_on: target })).status).toBe("waitlisted");
    const entries = await asAdmin(async (q) => (await q<{ lead_id: string | null; contact_id: string | null; status: string }>("select lead_id, contact_id, status from public.booking_waitlist_entries where page_id = $1", [pageId])).rows);
    expect(entries).toHaveLength(1);
    expect(entries[0].status).toBe("waiting");
    expect(entries[0].lead_id).not.toBeNull();
    // the new lead belongs to the page's rep
    const lead = await asAdmin(async (q) => (await q<{ owner_id: string; full_name: string }>("select owner_id, full_name from public.leads where id = $1", [entries[0].lead_id])).rows[0]);
    expect(lead).toEqual({ owner_id: rep.id, full_name: "ממתין 1" });
    // a day outside the page's window, or nonsense, is an invalid time
    expect((await submit(token, null, { ...person("2"), waitlist_on: dayAhead(30) })).status).toBe("invalid_time");
    expect((await submit(token, null, { ...person("2"), waitlist_on: "2026-02-30" })).status).toBe("invalid_time");
    expect((await submit(token, null, { ...person("2"), waitlist_on: dayAhead(-1) })).status).toBe("invalid_time");
    // without a name or a phone, as a booking
    expect((await pgError(submit(token, null, { phone: "050-7770009", waitlist_on: target }))).hint).toBe("booking:full_name");
  });

  it("without the key or with the waitlist off, a request is refused", async () => {
    await setFeatures(org, { booking_waitlist: false });
    try {
      expect((await submit(token, null, { ...person("3"), waitlist_on: target })).status).toBe("waitlist_closed");
      expect((await publicPage(token)).waitlist).toBeUndefined();
    } finally {
      await setFeatures(org, { booking_waitlist: true });
    }
  });

  it("the page's managers read and close entries; others do not", async () => {
    const seenBy = async (u: U) => asUser(u.id, async (q) => (await q<{ id: string }>("select id from public.booking_waitlist_entries where organization_id = $1", [org])).rows.length);
    expect(await seenBy(rep)).toBe(1);
    expect(await seenBy(owner)).toBe(1);
    expect(await seenBy(other)).toBe(0);
    expect(await asUser(outsider.id, async (q) => (await q("select id from public.booking_waitlist_entries")).rows.length)).toBe(0);
    const id = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.booking_waitlist_entries where page_id = $1", [pageId])).rows[0].id);
    // another member changes nothing (RLS: zero rows)
    expect((await asUser(other.id, (q) => q("update public.booking_waitlist_entries set status = 'removed' where id = $1 returning id", [id]))).rowCount).toBe(0);
    // no client insert or delete
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.booking_waitlist_entries (organization_id, page_id, wanted_on, lead_id) select organization_id, page_id, wanted_on, lead_id from public.booking_waitlist_entries where id = $1", [id])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.booking_waitlist_entries where id = $1", [id])))).code).toBe("42501");
    // only status, only from waiting
    expect((await pgError(asUser(rep.id, (q) => q("update public.booking_waitlist_entries set wanted_on = wanted_on + 1 where id = $1", [id])))).code).toBe("42501");
    expect((await pgError(asUser(rep.id, (q) => q("update public.booking_waitlist_entries set status = 'waiting' where id = $1", [id])))).hint).toBe("booking_waitlist:status");
  });

  it("a real booking of the person closes their entry; a cancelled booking tells the rep how many wait", async () => {
    // person 4 waits for the target day; person 1 books 10:00 that day
    await submit(token, null, { ...person("4"), waitlist_on: target });
    const booked = await submit(token, at(target, "10:00"), person("1"));
    expect(booked.status).toBe("booked");
    const first = await asAdmin(async (q) => (await q<{ status: string; meeting_id: string | null }>("select e.status, e.meeting_id from public.booking_waitlist_entries e join public.leads l on l.id = e.lead_id where l.full_name = 'ממתין 1'")).rows[0]);
    expect(first.status).toBe("booked");
    expect(first.meeting_id).not.toBeNull();
    // the booking is cancelled through its personal link: the rep hears that one person waits for that day
    await asService((q) => q("select public.booking_manage_cancel($1, null)", [booked.manage_token]));
    const notice = await asAdmin(async (q) => (await q<{ body: string }>("select body from public.notifications where user_id = $1 and title = 'התפנה זמן ויש ממתינים'", [rep.id])).rows);
    expect(notice).toHaveLength(1);
    expect(notice[0].body).toContain("ממתין אחד");
    // a person closes the remaining entry: stamped with who and when
    await asUser(rep.id, (q) => q("update public.booking_waitlist_entries set status = 'removed' where status = 'waiting' and page_id = $1", [pageId]));
    const closed = await asAdmin(async (q) => (await q<{ closed_by: string; closed_at: string | null }>("select closed_by, closed_at from public.booking_waitlist_entries where status = 'removed'")).rows[0]);
    expect(closed.closed_by).toBe(rep.id);
    expect(closed.closed_at).not.toBeNull();
  });

  it("a conversion moves the lead's entries to its contact", async () => {
    await submit(token, null, { ...person("5"), waitlist_on: target });
    const lead = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where full_name = 'ממתין 5'")).rows[0].id);
    const contact = await asAdmin(async (q) => {
      const c = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'ממתין 5') returning id", [org])).rows[0].id;
      await q("update public.leads set converted_contact_id = $2, converted_at = now() where id = $1", [lead, c]);
      return c;
    });
    const e = await asAdmin(async (q) => (await q<{ lead_id: string | null; contact_id: string | null }>("select lead_id, contact_id from public.booking_waitlist_entries where contact_id = $1 or lead_id = $2", [contact, lead])).rows);
    expect(e).toEqual([{ lead_id: null, contact_id: contact }]);
  });

  it("at most app.booking_waitlist_hour_cap() new entries a page an hour; over it the sender is counted, the page never closes (review item 4)", async () => {
    const target = dayAhead(4);
    const already = await asAdmin(async (q) =>
      (await q<{ n: number }>("select count(*)::int n from public.booking_waitlist_entries where page_id = $1 and created_at > now() - interval '1 hour'", [pageId])).rows[0].n,
    );
    const rowsBefore = await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from app.booking_requests where page_id = $1 and outcome = 'invalid' and ip_hash is not null", [pageId])).rows[0].n);
    const replies = await asService(async (q) => {
      // a transaction may only lower the cap (30): one more entry, then the cap
      await q("select set_config('app.booking_waitlist_hour_cap', $1, true)", [String(already + 1)]);
      const out: R[] = [];
      for (const n of ["21", "22"]) {
        out.push((await q<{ r: R }>("select public.booking_submit($1, null, $2, $3, null, false) as r", [token, JSON.stringify({ ...person(n), waitlist_on: target }), `cap-sender-${n}`])).rows[0].r);
      }
      return out;
    });
    expect(replies.map((r) => r.status)).toEqual(["waitlisted", "waitlist_full"]);
    // both were counted for their senders (outcome invalid: the request and the refusal), never as a race that closes a page
    const rowsAfter = await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from app.booking_requests where page_id = $1 and outcome = 'invalid' and ip_hash is not null", [pageId])).rows[0].n);
    expect(rowsAfter - rowsBefore).toBe(2);
    expect(await asAdmin(async (q) => (await q("select 1 from app.booking_page_closures where page_id = $1 and closed_until > now()", [pageId])).rowCount)).toBe(0);
    // the cap is never raised above 30
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select set_config('app.booking_waitlist_hour_cap', '500', true), app.booking_waitlist_hour_cap() n")).rows[0].n)).toBe(30);
  });

  it("an entry of a person the reader cannot read never shows (review item 8)", async () => {
    // a lead the owner holds, waiting on rep's page; with records visible to their owners only, rep reads the page, not the lead
    const lead = await asAdmin(async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.leads (organization_id, status_id, full_name, owner_id) select $1, s.id, 'ליד של הבעלים', $2 from public.lead_statuses s where s.organization_id = $1 order by s.is_default desc, s.position limit 1 returning id",
          [org, owner.id],
        )
      ).rows[0].id,
    );
    const entry = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.booking_waitlist_entries (organization_id, page_id, wanted_on, lead_id) values ($1, $2, current_date + 3, $3) returning id", [org, pageId, lead])).rows[0].id,
    );
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    try {
      expect(await asUser(rep.id, async (q) => (await q("select 1 from public.booking_pages where id = $1", [pageId])).rowCount)).toBe(1);
      expect(await asUser(rep.id, async (q) => (await q("select 1 from public.leads where id = $1", [lead])).rowCount)).toBe(0);
      expect(await asUser(rep.id, async (q) => (await q("select 1 from public.booking_waitlist_entries where id = $1", [entry])).rowCount)).toBe(0);
      expect(await asUser(owner.id, async (q) => (await q("select 1 from public.booking_waitlist_entries where id = $1", [entry])).rowCount)).toBe(1);
    } finally {
      await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
  });

  it("a deposit page books on a contact and makes one payment link; the personal page offers it", async () => {
    await setFeatures(org, { booking_deposits: true, payments: true, payment_links: true });
    await asUser(rep.id, (q) => q("update public.booking_pages set deposit_agorot = 5000 where id = $1", [pageId]));
    expect(await publicPage(token)).toMatchObject({ deposit_agorot: 5000 });
    const reply = await submit(token, at(target, "14:00"), person("6"));
    expect(reply).toMatchObject({ status: "booked", deposit: { amount_agorot: 5000, state: "pending" } });
    const m = await asAdmin(async (q) =>
      (await q<{ lead_id: string | null; contact_id: string | null; deposit_link_id: string | null }>("select lead_id, contact_id, deposit_link_id from public.meetings where starts_at = $1 and organization_id = $2", [at(target, "14:00"), org])).rows[0],
    );
    // a new person on a deposit page is a contact (a payment needs one)
    expect(m.lead_id).toBeNull();
    expect(m.contact_id).not.toBeNull();
    const link = await asAdmin(async (q) => (await q<{ contact_id: string; amount_agorot: number; status: string; expires_on: string }>("select contact_id, amount_agorot::int, status, expires_on::text from public.payment_links where id = $1", [m.deposit_link_id])).rows[0]);
    expect(link).toEqual({ contact_id: m.contact_id, amount_agorot: 5000, status: "pending", expires_on: target });
    // no provider page yet: preparing, no address
    expect((await manage(reply.manage_token as string)).deposit).toEqual({ amount_agorot: 5000, state: "preparing", pay_url: null });
    // the provider's page, as LNK-02's worker would record it (the guard trigger is bypassed for the arrangement only)
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.payment_links set hosted_url = 'https://pay.example.test/x' where id = $1", [m.deposit_link_id]);
    });
    expect((await manage(reply.manage_token as string)).deposit).toEqual({ amount_agorot: 5000, state: "pending", pay_url: "https://pay.example.test/x" });
    // a change through the personal link carries the deposit to the new meeting
    const moved = await asService(async (q) => (await q<{ r: R }>("select public.booking_manage_change($1, $2, null) as r", [reply.manage_token, at(target, "15:00")])).rows[0].r);
    expect(moved.status).toBe("booked");
    expect((await manage(moved.manage_token as string)).deposit).toMatchObject({ state: "pending" });
    // paid: no address any more
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.payment_links set status = 'paid', status_at = now() where id = $1", [m.deposit_link_id]);
    });
    expect((await manage(moved.manage_token as string)).deposit).toEqual({ amount_agorot: 5000, state: "paid", pay_url: null });
  });

  it("an open lead with no contact gets no link: the meeting is booked and the rep is told", async () => {
    await insertLead(rep.id, org, { full_name: "ליד קיים", phone: "050-7771111" });
    const reply = await submit(token, at(target, "16:00"), { full_name: "ליד קיים", phone: "050-7771111" });
    expect(reply).toMatchObject({ status: "booked", deposit: { amount_agorot: 5000, state: "not_made" } });
    const told = await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from public.notifications where user_id = $1 and title = 'מקדמה לתור לא נגבתה אוטומטית'", [rep.id])).rows[0].n);
    expect(told).toBe(1);
  });

  it("without a usable provider no deposit is offered or taken", async () => {
    await asAdmin((q) => q("update app.settings set value = 'off' where key = 'payment_links_fake'"));
    try {
      expect((await publicPage(token)).deposit_agorot).toBeUndefined();
      const reply = await submit(token, at(dayAhead(4), "10:00"), person("7"));
      expect(reply.status).toBe("booked");
      expect(reply.deposit).toBeUndefined();
    } finally {
      await asAdmin((q) => q("update app.settings set value = 'on' where key = 'payment_links_fake'"));
    }
  });

  it("the helpers are the server's only", async () => {
    const granted = await asAdmin(async (q) =>
      (
        await q<{ f: string; r: string }>(
          `select f, r from unnest(array['app.booking_page_extras(public.booking_pages)', 'app.booking_manage_extras(public.meetings)',
                    'app.booking_deposit_amount(public.booking_pages)',
                    'app.booking_deposit_link(public.booking_pages, uuid, integer, timestamptz, text, uuid)']) f,
                  unnest(array['anon', 'authenticated', 'service_role']) r
            where has_function_privilege(r, f, 'execute')`,
        )
      ).rows,
    );
    expect(granted).toEqual([]);
  });
});
