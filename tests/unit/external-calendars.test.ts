import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { fetchIcsWith, ICS_MAX_BYTES, type GetTarget } from "@/features/external-calendars/fetch";
import { cleanSummary, parseIcs } from "@/features/external-calendars/ics";
import { PULL_CODE_TEXT } from "@/features/external-calendars/model";
import { createCalendarPullHandler, parseCalendarClaim, parseInTurn, type CalendarRecordInput } from "@/features/external-calendars/pull-handler";
import { normalizeIcsUrl } from "@/features/external-calendars/url";
import { JOB_KINDS, type ClaimedJob } from "@/features/jobs/registry";

const NOW = new Date("2027-01-10T08:00:00Z");
const cal = (body: string) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:test\r\n${body}\r\nEND:VCALENDAR\r\n`;
const ev = (lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");
const parse = (body: string, zone = "Asia/Jerusalem") => {
  const result = parseIcs(cal(body), { now: NOW, zone });
  if (!result.ok) throw new Error(result.code);
  return result;
};

describe("GAP-07: the ICS reader", () => {
  it("reads a UTC event, a TZID event and a floating event in the business zone", () => {
    const r = parse(
      [
        ev(["UID:a", "DTSTART:20270112T090000Z", "DTEND:20270112T100000Z", "SUMMARY:רופא"]),
        ev(["UID:b", "DTSTART;TZID=Europe/London:20270113T090000", "DTEND;TZID=Europe/London:20270113T093000", "SUMMARY:Call"]),
        ev(["UID:c", "DTSTART:20270114T090000", "DURATION:PT45M"]),
      ].join("\r\n"),
    );
    expect(r.events).toEqual([
      { s: "2027-01-12T09:00:00Z", e: "2027-01-12T10:00:00Z", a: false, t: "רופא" },
      { s: "2027-01-13T09:00:00Z", e: "2027-01-13T09:30:00Z", a: false, t: "Call" },
      // Israel is UTC+2 in January
      { s: "2027-01-14T07:00:00Z", e: "2027-01-14T07:45:00Z", a: false, t: null },
    ]);
    expect(r.truncated).toBe(false);
  });

  it("reads all-day events (exclusive end) in the business zone, and a Windows zone name", () => {
    const r = parse(
      [
        ev(["UID:a", "DTSTART;VALUE=DATE:20270120", "DTEND;VALUE=DATE:20270122", "SUMMARY:חופשה"]),
        ev(["UID:b", "DTSTART;TZID=Israel Standard Time:20270115T120000", "DTEND;TZID=Israel Standard Time:20270115T130000"]),
      ].join("\r\n"),
    );
    expect(r.events).toEqual([
      { s: "2027-01-15T10:00:00Z", e: "2027-01-15T11:00:00Z", a: false, t: null },
      { s: "2027-01-19T22:00:00Z", e: "2027-01-21T22:00:00Z", a: true, t: "חופשה" },
    ]);
  });

  it("expands a weekly rule with BYDAY, COUNT and EXDATE, across the clock change in its own zone", () => {
    const r = parse(
      ev([
        "UID:w",
        "DTSTART;TZID=Asia/Jerusalem:20270322T100000",
        "DTEND;TZID=Asia/Jerusalem:20270322T110000",
        "RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4",
        "EXDATE;TZID=Asia/Jerusalem:20270324T100000",
      ]),
    );
    // Israel moves to summer time on Friday 26 March 2027: 10:00 is 08:00Z before and 07:00Z after
    expect(r.events.map((e) => e.s)).toEqual(["2027-03-22T08:00:00Z", "2027-03-29T07:00:00Z", "2027-03-31T07:00:00Z"]);
  });

  it("expands monthly rules (an ordinal weekday, a negative month day) and a yearly rule, until UNTIL", () => {
    const r = parse(
      [
        ev(["UID:m1", "DTSTART:20270105T090000Z", "DTEND:20270105T093000Z", "RRULE:FREQ=MONTHLY;BYDAY=2TU;UNTIL=20270401T000000Z"]),
        ev(["UID:m2", "DTSTART:20270131T090000Z", "DTEND:20270131T093000Z", "RRULE:FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3"]),
        ev(["UID:y", "DTSTART;VALUE=DATE:20200214", "RRULE:FREQ=YEARLY"]),
      ].join("\r\n"),
    );
    const starts = r.events.map((e) => e.s);
    expect(starts).toEqual(
      expect.arrayContaining(["2027-01-12T09:00:00Z", "2027-02-09T09:00:00Z", "2027-03-09T09:00:00Z", "2027-01-31T09:00:00Z", "2027-02-28T09:00:00Z", "2027-03-31T09:00:00Z"]),
    );
    expect(starts.filter((s) => s.startsWith("2027-04"))).toEqual([]);
    // the yearly all-day event from 2020 comes once in the next 365 days
    expect(r.events.filter((e) => e.a).map((e) => e.s)).toEqual(["2027-02-13T22:00:00Z"]);
  });

  it("an old daily rule without COUNT costs no steps before the window and stops at 365 days", () => {
    const r = parse(ev(["UID:d", "DTSTART:20100101T060000Z", "DTEND:20100101T061500Z", "RRULE:FREQ=DAILY"]));
    expect(r.events.length).toBeGreaterThanOrEqual(364);
    expect(r.events.length).toBeLessThanOrEqual(367);
    expect(r.events[0].s >= "2027-01-09").toBe(true);
    expect(r.events[r.events.length - 1].s < "2028-01-11").toBe(true);
  });

  it("a moved occurrence replaces its original; cancelled and free events are not busy", () => {
    const r = parse(
      [
        ev(["UID:r", "DTSTART:20270111T090000Z", "DTEND:20270111T100000Z", "RRULE:FREQ=DAILY;COUNT=3"]),
        ev(["UID:r", "RECURRENCE-ID:20270112T090000Z", "DTSTART:20270112T150000Z", "DTEND:20270112T160000Z"]),
        ev(["UID:x", "STATUS:CANCELLED", "DTSTART:20270115T090000Z", "DTEND:20270115T100000Z"]),
        ev(["UID:f", "TRANSP:TRANSPARENT", "DTSTART:20270116T090000Z", "DTEND:20270116T100000Z"]),
      ].join("\r\n"),
    );
    expect(r.events.map((e) => e.s)).toEqual(["2027-01-11T09:00:00Z", "2027-01-12T15:00:00Z", "2027-01-13T09:00:00Z"]);
  });

  it("unfolds lines, unescapes and cleans names, and skips alarms", () => {
    const r = parse(
      [
        "BEGIN:VEVENT",
        "UID:u",
        "DTSTART:20270112T090000Z",
        "DTEND:20270112T100000Z",
        "SUMMARY:פגישה\\, חשובה",
        " עם הצוות",
        "BEGIN:VALARM",
        "SUMMARY:alarm text",
        "TRIGGER:-PT15M",
        "END:VALARM",
        "END:VEVENT",
      ].join("\r\n"),
    );
    expect(r.events).toEqual([{ s: "2027-01-12T09:00:00Z", e: "2027-01-12T10:00:00Z", a: false, t: "פגישה, חשובהעם הצוות" }]);
    expect(cleanSummary("a\u0001b")).toBe("a b");
    expect(cleanSummary("x".repeat(500))).toHaveLength(200);
    expect(cleanSummary("   ")).toBeNull();
  });

  it("leaves out events outside the window and keeps at most 2,000 (the earliest), marking truncated", () => {
    const old = ev(["UID:o", "DTSTART:20250101T090000Z", "DTEND:20250101T100000Z"]);
    const far = ev(["UID:f", "DTSTART:20290101T090000Z", "DTEND:20290101T100000Z"]);
    expect(parse([old, far].join("\r\n")).events).toEqual([]);
    const many = Array.from({ length: 10 }, (_, i) => ev([`UID:m${i}`, "DTSTART:20270111T000000Z", "DTEND:20270111T000500Z", "RRULE:FREQ=HOURLY"]));
    // an unread rule part keeps only the first occurrence
    expect(parse(many.join("\r\n")).events).toHaveLength(10);
    const daily = Array.from({ length: 8 }, (_, i) => ev([`UID:d${i}`, `DTSTART:2027011${i}T060000Z`, "DURATION:PT15M", "RRULE:FREQ=DAILY"]));
    const r = parse(daily.join("\r\n"));
    expect(r.events).toHaveLength(2000);
    expect(r.truncated).toBe(true);
    expect(r.events[0].s <= r.events[1999].s).toBe(true);
  });

  it("refuses what is not a calendar or is too large, and stays fast on malformed input", () => {
    expect(parseIcs("hello", { now: NOW, zone: "Asia/Jerusalem" })).toEqual({ ok: false, code: "not_calendar" });
    expect(parseIcs("BEGIN:VCALENDAR" + "x".repeat(ICS_MAX_BYTES), { now: NOW, zone: "Asia/Jerusalem" })).toEqual({ ok: false, code: "too_large" });
    const junk = cal(
      Array.from({ length: 3000 }, (_, i) =>
        ev([`UID:j${i}`, "DTSTART:2027-01-12", "DTEND:zz", "RRULE:FREQ=DAILY;INTERVAL=0;BYDAY=XX;COUNT=-5", `SUMMARY:${'"'.repeat(50)}`, ":::;;;"]),
      ).join("\r\n"),
    );
    const started = Date.now();
    const r = parseIcs(junk, { now: NOW, zone: "Not/AZone" });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(r).toEqual({ ok: true, events: [], truncated: false });
  });

  // review of e7018bad: a rule that never yields (31 February) used to walk thousands of steps per event; every
  // iteration is now charged to one budget per file, with a clock limit, so a hostile file ends quickly as truncated
  const hostile = (rule: string) =>
    cal(
      Array.from({ length: 10_000 }, (_, i) =>
        ev([`UID:hostile-event-${String(i).padStart(6, "0")}@example.com`, "DTSTART:20000101T060000Z", "DTEND:20000101T061500Z", `RRULE:${rule}`, "SUMMARY:x"]),
      ).join("\r\n"),
    );

  it("a file of 10,000 never-matching daily rules ends within 2 s, truncated", () => {
    const text = hostile("FREQ=DAILY;BYMONTH=2;BYMONTHDAY=31");
    expect(text.length).toBeGreaterThan(1_500_000);
    expect(text.length).toBeLessThan(ICS_MAX_BYTES);
    const started = Date.now();
    const r = parseIcs(text, { now: NOW, zone: "Asia/Jerusalem" });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(r).toEqual({ ok: true, events: [], truncated: true });
  });

  it("the monthly and yearly variants end within 2 s too", () => {
    for (const rule of ["FREQ=MONTHLY;BYMONTH=2;BYMONTHDAY=31", "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYMONTHDAY=31;BYMONTH=2", "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30,31"]) {
      const started = Date.now();
      const r = parseIcs(hostile(rule), { now: NOW, zone: "Asia/Jerusalem" });
      expect(Date.now() - started, rule).toBeLessThan(2000);
      expect(r.ok && r.events.length, rule).toBe(0);
    }
  });

  it("a spent budget or clock ends the read as truncated, keeping what was found", () => {
    const body = [
      ev(["UID:a", "DTSTART:20270111T060000Z", "DTEND:20270111T070000Z"]),
      ev(["UID:b", "DTSTART:20270112T060000Z", "DTEND:20270112T061500Z", "RRULE:FREQ=DAILY"]),
    ].join("\r\n");
    const small = parseIcs(cal(body), { now: NOW, zone: "Asia/Jerusalem", workTotal: 50 });
    expect(small.ok && small.truncated).toBe(true);
    expect(small.ok && small.events.length).toBeGreaterThan(0);
    expect(small.ok && small.events.length).toBeLessThan(60);
    const clock = parseIcs(hostile("FREQ=DAILY;BYMONTH=2;BYMONTHDAY=31"), { now: NOW, zone: "Asia/Jerusalem", workMs: 0 });
    expect(clock.ok && clock.truncated).toBe(true);
  });

  it("an event whose EXDATE list was cut short by the budget is never kept", () => {
    // an unsupported rule (BYSETPOS) keeps only DTSTART, and DTSTART is the last of 101 exclusions
    const exdates = Array.from({ length: 100 }, (_, i) => `2026${String(1 + (i % 12)).padStart(2, "0")}${String(1 + (i % 28)).padStart(2, "0")}T060000Z`);
    const body = (list: string[]) =>
      ev(["UID:x", "DTSTART:20270112T060000Z", "DTEND:20270112T070000Z", "RRULE:FREQ=MONTHLY;BYSETPOS=1;BYDAY=MO", `EXDATE:${list.join(",")}`]);
    for (const workTotal of [20, 30, 40, 60, 80, 100, 120, 140]) {
      const r = parseIcs(cal(body([...exdates, "20270112T060000Z"])), { now: NOW, zone: "Asia/Jerusalem", workTotal });
      expect(r.ok && r.events, String(workTotal)).toEqual([]);
    }
    expect(parse(body([...exdates, "20270112T060000Z"])).events).toEqual([]);
    // the same event without DTSTART among its exclusions is busy
    expect(parse(body(exdates)).events.map((e) => e.s)).toEqual(["2027-01-12T06:00:00Z"]);
  });

  it("WKST decides which weeks a WEEKLY rule with INTERVAL above 1 uses", () => {
    // walks every day: a day is in when its weekday is listed and its WKST-aligned week is a multiple of INTERVAL
    // weeks after the week of DTSTART
    const brute = (from: string, days: number[], interval: number, wkst: number, until: string) => {
      const day = 86_400_000;
      const t0 = Date.parse(`${from}T00:00:00Z`);
      const week0 = t0 - (((new Date(t0).getUTCDay() - wkst + 7) % 7) * day);
      const out: string[] = [];
      for (let t = t0; t < Date.parse(`${until}T00:00:00Z`); t += day) {
        const weeks = Math.floor((t - week0) / (7 * day));
        if (days.includes(new Date(t).getUTCDay()) && weeks % interval === 0) out.push(new Date(t).toISOString().slice(0, 10));
      }
      return out.filter((d) => d >= "2027-01-10");
    };
    const names = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
    for (const [from, days, interval] of [
      ["2026-12-01", [0, 1, 4], 2],
      ["2026-11-29", [6, 0], 3],
      ["2026-12-05", [2, 5], 2],
    ] as const) {
      for (let wkst = 0; wkst < 7; wkst++) {
        const rule = `RRULE:FREQ=WEEKLY;INTERVAL=${interval};BYDAY=${days.map((d) => names[d]).join(",")};WKST=${names[wkst]};UNTIL=20270401T000000Z`;
        const r = parse(ev(["UID:k", `DTSTART:${from.replaceAll("-", "")}T060000Z`, "DTEND:" + from.replaceAll("-", "") + "T061500Z", rule]));
        expect(r.events.map((e) => e.s.slice(0, 10)), `${from} ${rule}`).toEqual(brute(from, [...days], interval, wkst, "2027-04-01"));
      }
    }
  });

  it("an old simple COUNT rule skips ahead and still counts its occurrences", () => {
    // the expected occurrences are worked out by walking every day from the start (2024 is a leap year)
    const walk = (from: string, days: number[], count: number) => {
      const out: string[] = [];
      for (let t = Date.parse(`${from}T00:00:00Z`); out.length < count; t += 86_400_000) {
        if (days.includes(new Date(t).getUTCDay())) out.push(new Date(t).toISOString().slice(0, 10));
      }
      return out;
    };
    const firstInWindow = (dates: string[]) => dates.findIndex((d) => d >= "2027-01-10");
    const allDays = walk("2020-01-01", [0, 1, 2, 3, 4, 5, 6], 3000);
    const dailyCount = firstInWindow(allDays) + 3;
    const daily = parse(ev(["UID:c", "DTSTART:20200101T060000Z", "DTEND:20200101T061500Z", `RRULE:FREQ=DAILY;COUNT=${dailyCount}`]));
    expect(daily.events.map((e) => e.s.slice(0, 10))).toEqual(allDays.slice(dailyCount - 3, dailyCount));
    expect(daily.truncated).toBe(false);
    // weekly on Monday and Thursday from Wednesday 1 January 2020: the first week holds only Thursday 2 January
    const monThu = walk("2020-01-01", [1, 4], 1000);
    const weeklyCount = firstInWindow(monThu) + 4;
    const weekly = parse(ev(["UID:w", "DTSTART:20200101T060000Z", "DTEND:20200101T061500Z", `RRULE:FREQ=WEEKLY;BYDAY=MO,TH;COUNT=${weeklyCount}`]));
    expect(weekly.events.map((e) => e.s.slice(0, 10))).toEqual(monThu.slice(weeklyCount - 4, weeklyCount));
    // a COUNT rule with a filter is not skipped ahead: it stops at the per-rule step cap, so nothing reaches the window
    const filtered = parse(ev(["UID:f", "DTSTART:20000101T060000Z", "DTEND:20000101T061500Z", "RRULE:FREQ=DAILY;BYDAY=MO;COUNT=100000"]));
    expect(filtered.events).toEqual([]);
  });
});

describe("GAP-07: the ICS address rule (API-04's)", () => {
  it("takes https and webcal links on a public host, port 443 or 8443", () => {
    expect(normalizeIcsUrl("webcal://calendar.google.com/calendar/ical/x%40gmail.com/private-abc/basic.ics")).toMatchObject({ ok: true, host: "calendar.google.com" });
    expect(normalizeIcsUrl("https://outlook.office365.com/owa/calendar/a/b/reachcalendar.ics")).toMatchObject({ ok: true, host: "outlook.office365.com" });
    expect(normalizeIcsUrl("https://cal.example.co.il:8443/a.ics")).toMatchObject({ ok: true });
  });
  it("refuses http, IP literals, internal names, credentials and other ports", () => {
    for (const bad of ["", "http://calendar.google.com/a.ics", "https://10.0.0.1/a.ics", "https://[::1]/a.ics", "https://intranet.local/a.ics", "https://user:pw@cal.example.com/a.ics", "https://cal.example.com:8080/a.ics", "ftp://x.com/a"]) {
      expect(normalizeIcsUrl(bad).ok, bad).toBe(false);
    }
  });
});

describe("GAP-07: one read (fetch rules)", () => {
  const okGet = async (target: GetTarget) => ({ status: 200, body: `got ${target.host}${target.path}` });
  it("every resolved address must be public; the vetted address is the one connected to", async () => {
    let seen: GetTarget | null = null;
    const result = await fetchIcsWith("https://cal.example.com/a.ics?k=1", {
      resolve: async () => ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"],
      get: async (t) => {
        seen = t;
        return okGet(t);
      },
    });
    expect(result).toEqual({ ok: true, body: "got cal.example.com/a.ics?k=1" });
    expect(seen).toMatchObject({ address: "93.184.216.34", host: "cal.example.com", port: 443, maxBytes: ICS_MAX_BYTES, timeoutMs: 10_000 });
    expect(await fetchIcsWith("https://cal.example.com/a.ics", { resolve: async () => ["93.184.216.34", "10.0.0.5"], get: okGet })).toEqual({ ok: false, code: "address_refused" });
    expect(await fetchIcsWith("https://cal.example.com/a.ics", { resolve: async () => ["169.254.169.254"], get: okGet })).toEqual({ ok: false, code: "address_refused" });
    expect(await fetchIcsWith("https://cal.example.com/a.ics", { resolve: async () => [], get: okGet })).toEqual({ ok: false, code: "dns_failed" });
    expect(await fetchIcsWith("https://cal.example.com/a.ics", { resolve: () => Promise.reject(new Error("x")), get: okGet })).toEqual({ ok: false, code: "dns_failed" });
    expect(await fetchIcsWith("http://cal.example.com/a.ics", { resolve: async () => ["93.184.216.34"], get: okGet })).toEqual({ ok: false, code: "url_invalid" });
  });
  it("never follows a redirect; a non-2xx, a timeout or a large answer is a failure", async () => {
    const resolve = async () => ["93.184.216.34"];
    expect(await fetchIcsWith("https://cal.example.com/a.ics", { resolve, get: async () => ({ status: 302 }) })).toEqual({ ok: false, code: "redirect" });
    expect(await fetchIcsWith("https://cal.example.com/a.ics", { resolve, get: async () => ({ status: 404 }) })).toEqual({ ok: false, code: "http_status" });
    expect(await fetchIcsWith("https://cal.example.com/a.ics", { resolve, get: async () => ({ status: null, error: "timeout" }) })).toEqual({ ok: false, code: "timeout" });
    expect(await fetchIcsWith("https://cal.example.com/a.ics", { resolve, get: async () => ({ status: null, error: "too_large" }) })).toEqual({ ok: false, code: "too_large" });
  });
});

describe("GAP-07: the calendar.pull handler", () => {
  const job: ClaimedJob = { id: "11111111-1111-4111-8111-111111111111", lease: "22222222-2222-4222-8222-222222222222", kind: "calendar.pull", organization_id: "33333333-3333-4333-8333-333333333333", payload: { calendar_id: "44444444-4444-4444-8444-444444444444" }, attempt: 1 };
  const claim = { calendar_id: "44444444-4444-4444-8444-444444444444", user_id: "55555555-5555-4555-8555-555555555555", time_zone: "Asia/Jerusalem", secret: "ps1.1.x" };

  it("is a registered kind and parses the claim strictly", () => {
    expect(JOB_KINDS).toContain("calendar.pull");
    expect(parseCalendarClaim(claim)).toMatchObject({ calendarId: claim.calendar_id, timeZone: "Asia/Jerusalem" });
    expect(parseCalendarClaim({ refused: "off" })).toEqual({ refused: "off" });
    expect(parseCalendarClaim({ ...claim, calendar_id: "x" })).toBeNull();
  });

  it("reads, parses and records busy events; records a failure code otherwise", async () => {
    const records: CalendarRecordInput[] = [];
    const handler = (fetch: () => Promise<{ ok: true; body: string } | { ok: false; code: "timeout" }>, open: string | null = "https://cal.example.com/a.ics") =>
      createCalendarPullHandler({
        claim: async () => claim,
        record: async (_job, input) => {
          records.push(input);
          return { status: input.outcome === "ok" ? "done" : "failed" };
        },
        open: (envelope, context) => {
          expect(envelope).toBe("ps1.1.x");
          expect(context).toEqual({ organizationId: job.organization_id, calendarId: claim.calendar_id, userId: claim.user_id });
          return open;
        },
        fetch,
        now: () => NOW,
      });
    expect(await handler(async () => ({ ok: true, body: cal(ev(["UID:a", "DTSTART:20270112T090000Z", "DTEND:20270112T100000Z"])) }))(job)).toEqual({ status: "done" });
    expect(records.pop()).toEqual({ outcome: "ok", events: [{ s: "2027-01-12T09:00:00Z", e: "2027-01-12T10:00:00Z", a: false, t: null }], truncated: false });
    await handler(async () => ({ ok: false, code: "timeout" }))(job);
    expect(records.pop()).toEqual({ outcome: "failed", code: "timeout" });
    await handler(async () => ({ ok: true, body: "<html>" }))(job);
    expect(records.pop()).toEqual({ outcome: "failed", code: "not_calendar" });
    await handler(async () => ({ ok: true, body: "" }), null)(job);
    expect(records.pop()).toEqual({ outcome: "failed", code: "secret_unreadable" });
  });

  it("parses run one after another, each after a turn of the event loop, and a failing parse does not stop the next", async () => {
    const order: string[] = [];
    let running = 0;
    const work = (name: string, fail = false) => () => {
      running++;
      expect(running).toBe(1);
      order.push(name);
      running--;
      if (fail) throw new Error("bad");
      return name;
    };
    const tick = new Promise<void>((resolve) => setImmediate(() => { order.push("tick"); resolve(); }));
    const results = await Promise.allSettled([parseInTurn(work("a")), parseInTurn(work("b", true)), parseInTurn(work("c")), tick]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled", "fulfilled"]);
    expect(order.filter((x) => x !== "tick")).toEqual(["a", "b", "c"]);
    expect(order.indexOf("tick")).toBeLessThan(order.indexOf("a"));
  });

  it("a refused claim ends quietly, a stale lease is retried", async () => {
    const make = (answer: unknown) => createCalendarPullHandler({ claim: async () => answer, record: async () => ({ status: "done" }), open: () => null, fetch: async () => ({ ok: false, code: "timeout" }) });
    expect(await make({ refused: "off" })(job)).toEqual({ status: "done" });
    expect(await make({ refused: "stale" })(job)).toMatchObject({ status: "failed" });
  });

  it("every failure code has a Hebrew text, and equals app.external_calendar_codes()", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261006021630_external_calendars.sql"), "utf8");
    const list = /function app\.external_calendar_codes\(\)[\s\S]*?array\[([\s\S]*?)\]::text\[\]/.exec(sql)![1];
    const codes = [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(Object.keys(PULL_CODE_TEXT).sort()).toEqual([...codes].sort());
  });
});
