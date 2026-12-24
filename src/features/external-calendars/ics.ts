// GAP-07 (owner (825) א): a bounded ICS reader. It keeps only busy time: each event's start, end, all-day mark and name
// (the name is shown to the calendar's owner only). Pure, no I/O, unit-tested (tests/unit/external-calendars.test.ts).
//
// What it reads: VEVENT with DTSTART, DTEND or DURATION, RRULE (FREQ DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, COUNT,
// UNTIL, BYDAY (with an ordinal for MONTHLY/YEARLY), BYMONTHDAY, BYMONTH), RDATE, EXDATE, RECURRENCE-ID (a moved or
// cancelled occurrence replaces its original), STATUS:CANCELLED and TRANSP:TRANSPARENT (not busy). Times: UTC (Z), TZID
// (an IANA zone, or a common Windows name; any other TZID and a floating time are read in the business's zone), and
// all-day dates (in the business's zone). A rule part it does not read (BYSETPOS, BYHOUR, BYWEEKNO, BYYEARDAY, an
// hourly frequency) keeps only the first occurrence. Everything is bounded: input size, lines, events, steps per rule,
// one work budget per file (every rule iteration, yielded or not, counts) with a 1 s clock limit, and the events kept
// (the earliest first; `truncated` when more were found or the budget ran out). A rule is walked from about the window's
// start (skipping whole periods) when it has no COUNT, or when its COUNT can be carried over arithmetically (DAILY or
// WEEKLY without BYMONTH or BYMONTHDAY); any other COUNT rule is walked from its start and stops at stepsPerRule.

import { zonedIso } from "@/lib/format";

export type BusyEvent = { s: string; e: string; a: boolean; t: string | null };
export type IcsResult = { ok: true; events: BusyEvent[]; truncated: boolean } | { ok: false; code: "not_calendar" | "too_large" };

export const ICS_LIMITS = {
  bytes: 2 * 1024 * 1024,
  lines: 200_000,
  vevents: 10_000,
  stepsPerRule: 5_000,
  // one budget per file: loop iterations of every rule, EXDATE/RDATE values and events, and a clock limit
  workTotal: 500_000,
  workMs: 1_000,
  events: 2_000,
  maxEventDays: 62,
  horizonDays: 365,
  summaryMax: 200,
} as const;

const DAY_MS = 86_400_000;
const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

// Outlook's Windows zone names, the common ones; any other unknown TZID is read in the business's zone
const WINDOWS_ZONES: Record<string, string> = {
  "Israel Standard Time": "Asia/Jerusalem",
  "Jerusalem Standard Time": "Asia/Jerusalem",
  UTC: "UTC",
  "Coordinated Universal Time": "UTC",
  "GMT Standard Time": "Europe/London",
  "Greenwich Standard Time": "Atlantic/Reykjavik",
  "W. Europe Standard Time": "Europe/Berlin",
  "Central Europe Standard Time": "Europe/Budapest",
  "Central European Standard Time": "Europe/Warsaw",
  "Romance Standard Time": "Europe/Paris",
  "E. Europe Standard Time": "Europe/Chisinau",
  "FLE Standard Time": "Europe/Kiev",
  "GTB Standard Time": "Europe/Bucharest",
  "Russian Standard Time": "Europe/Moscow",
  "Eastern Standard Time": "America/New_York",
  "Central Standard Time": "America/Chicago",
  "Mountain Standard Time": "America/Denver",
  "Pacific Standard Time": "America/Los_Angeles",
};

const zoneCache = new Map<string, boolean>();
function validZone(zone: string): boolean {
  const known = zoneCache.get(zone);
  if (known !== undefined) return known;
  let ok = false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    ok = true;
  } catch {
    ok = false;
  }
  if (zoneCache.size < 500) zoneCache.set(zone, ok);
  return ok;
}

function zoneOf(tzid: string | undefined, fallback: string): string {
  if (!tzid) return fallback;
  const clean = tzid.replace(/^"|"$/g, "").replace(/^\/+/, "").trim();
  if (WINDOWS_ZONES[clean]) return WINDOWS_ZONES[clean];
  if (clean.length <= 64 && /^[A-Za-z0-9_+\-/]+$/.test(clean) && validZone(clean)) return clean;
  return fallback;
}

type Prop = { name: string; params: Record<string, string>; value: string };

/** One content line as name, parameters and value; null when it is not one. */
function parseLine(line: string): Prop | null {
  let i = 0;
  let quoted = false;
  let colon = -1;
  for (; i < line.length && i < 10_000; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ":" && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon <= 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const parts: string[] = [];
  let current = "";
  quoted = false;
  for (const ch of head) {
    if (ch === '"') quoted = !quoted;
    if (ch === ";" && !quoted) {
      parts.push(current);
      current = "";
    } else current += ch;
  }
  parts.push(current);
  const name = parts[0].toUpperCase();
  if (!/^[A-Z0-9-]{1,64}$/.test(name)) return null;
  const params: Record<string, string> = {};
  for (const p of parts.slice(1, 20)) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1);
  }
  return { name, params, value };
}

/** A local or UTC date-time of the file. */
type Stamp = { date: string; time: string | null; zone: string };

function parseStamp(value: string, params: Record<string, string>, fallbackZone: string): Stamp | null {
  const v = value.trim();
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (dateOnly) {
    const date = `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`;
    return validDate(date) ? { date, time: null, zone: fallbackZone } : null;
  }
  const full = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!full) return null;
  const date = `${full[1]}-${full[2]}-${full[3]}`;
  if (!validDate(date) || Number(full[4]) > 23 || Number(full[5]) > 59 || Number(full[6]) > 60) return null;
  const time = `${full[4]}:${full[5]}:${full[6] === "60" ? "59" : full[6]}`;
  return { date, time, zone: full[7] === "Z" ? "UTC" : zoneOf(params.TZID, fallbackZone) };
}

function validDate(date: string): boolean {
  const ms = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date;
}

/** The instant of a local date and time in a zone (milliseconds). */
function instant(date: string, time: string, zone: string): number {
  if (zone === "UTC") return Date.parse(`${date}T${time}Z`);
  return Date.parse(zonedIso(date, time, zone));
}

function stampMs(stamp: Stamp, allDayZone: string): number {
  return stamp.time === null ? instant(stamp.date, "00:00:00", allDayZone) : instant(stamp.date, stamp.time, stamp.zone);
}

function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function ymd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** An ISO duration (P1DT2H, PT30M, P1W) in milliseconds, at most 62 days; null when malformed. */
function parseDuration(value: string): number | null {
  const m = /^([+-])?P(?:(\d{1,4})W)?(?:(\d{1,4})D)?(?:T(?:(\d{1,5})H)?(?:(\d{1,6})M)?(?:(\d{1,7})S)?)?$/.exec(value.trim());
  if (!m || value.trim() === "P" || /T$/.test(value.trim())) return null;
  if (m[1] === "-") return null;
  const ms = ((Number(m[2] ?? 0) * 7 + Number(m[3] ?? 0)) * 24 * 3600 + Number(m[4] ?? 0) * 3600 + Number(m[5] ?? 0) * 60 + Number(m[6] ?? 0)) * 1000;
  return ms;
}

function unescapeText(value: string): string {
  return value.replace(/\\([\\;,nN])/g, (_, c: string) => (c === "n" || c === "N" ? " " : c));
}

/** The name as kept: control characters removed, spaces folded, at most 200 characters; empty = null. */
export function cleanSummary(value: string | undefined): string | null {
  if (value === undefined) return null;
  const text = unescapeText(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
  if (text === "") return null;
  return Array.from(text).slice(0, ICS_LIMITS.summaryMax).join("").trim() || null;
}

type Rule = {
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  interval: number;
  count: number | null;
  until: Stamp | null;
  byDay: { n: number; day: number }[];
  byMonthDay: number[];
  byMonth: number[];
  // WKST as a JS weekday (0 = Sunday); Monday by default
  wkst: number;
  unsupported: boolean;
};

function parseRule(value: string, fallbackZone: string): Rule | null {
  const parts = new Map<string, string>();
  for (const p of value.split(";").slice(0, 20)) {
    const eq = p.indexOf("=");
    if (eq > 0) parts.set(p.slice(0, eq).toUpperCase(), p.slice(eq + 1));
  }
  const freq = parts.get("FREQ")?.toUpperCase();
  const unsupportedPart = ["BYSETPOS", "BYHOUR", "BYMINUTE", "BYSECOND", "BYWEEKNO", "BYYEARDAY"].some((k) => parts.has(k));
  const rule: Rule = { freq: "DAILY", interval: 1, count: null, until: null, byDay: [], byMonthDay: [], byMonth: [], wkst: 1, unsupported: unsupportedPart };
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY" && freq !== "YEARLY") {
    rule.unsupported = true;
    return rule;
  }
  rule.freq = freq;
  const wkst = parts.get("WKST");
  if (wkst !== undefined) {
    const day = WEEKDAYS.indexOf(wkst.trim().toUpperCase() as (typeof WEEKDAYS)[number]);
    if (day >= 0) rule.wkst = day;
    else rule.unsupported = true;
  }
  const interval = Number(parts.get("INTERVAL") ?? "1");
  rule.interval = Number.isInteger(interval) && interval >= 1 && interval <= 1000 ? interval : 1;
  const count = parts.get("COUNT");
  if (count !== undefined) {
    const n = Number(count);
    rule.count = Number.isInteger(n) && n >= 1 ? Math.min(n, 100_000) : 1;
  }
  const until = parts.get("UNTIL");
  if (until !== undefined) rule.until = parseStamp(until, {}, fallbackZone);
  for (const d of (parts.get("BYDAY") ?? "").split(",").filter(Boolean).slice(0, 30)) {
    const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/i.exec(d.trim());
    if (!m) {
      rule.unsupported = true;
      continue;
    }
    rule.byDay.push({ n: m[1] ? Number(m[1]) : 0, day: WEEKDAYS.indexOf(m[2].toUpperCase() as (typeof WEEKDAYS)[number]) });
  }
  for (const d of (parts.get("BYMONTHDAY") ?? "").split(",").filter(Boolean).slice(0, 31)) {
    const n = Number(d);
    if (Number.isInteger(n) && n !== 0 && n >= -31 && n <= 31) rule.byMonthDay.push(n);
    else rule.unsupported = true;
  }
  for (const d of (parts.get("BYMONTH") ?? "").split(",").filter(Boolean).slice(0, 12)) {
    const n = Number(d);
    if (Number.isInteger(n) && n >= 1 && n <= 12) rule.byMonth.push(n);
    else rule.unsupported = true;
  }
  return rule;
}

/** The days of one month a MONTHLY or YEARLY rule picks (sorted). */
function monthDays(year: number, month: number, rule: Rule, startDay: number): string[] {
  const last = daysInMonth(year, month);
  const days = new Set<number>();
  if (rule.byMonthDay.length > 0) {
    for (const d of rule.byMonthDay) {
      const day = d > 0 ? d : last + d + 1;
      if (day >= 1 && day <= last) days.add(day);
    }
  }
  if (rule.byDay.length > 0) {
    for (const { n, day } of rule.byDay) {
      const matches: number[] = [];
      for (let d = 1; d <= last; d++) if (new Date(Date.UTC(year, month - 1, d)).getUTCDay() === day) matches.push(d);
      if (n === 0) matches.forEach((d) => days.add(d));
      else {
        const pick = n > 0 ? matches[n - 1] : matches[matches.length + n];
        if (pick) days.add(pick);
      }
    }
    // BYMONTHDAY with BYDAY: both must hold
    if (rule.byMonthDay.length > 0) {
      const byMonthDay = new Set(rule.byMonthDay.map((d) => (d > 0 ? d : last + d + 1)));
      for (const d of [...days]) if (!byMonthDay.has(d)) days.delete(d);
    }
  }
  if (rule.byMonthDay.length === 0 && rule.byDay.length === 0 && startDay <= last) days.add(startDay);
  return [...days].sort((a, b) => a - b).map((d) => ymd(year, month, d));
}

/**
 * The work a file may cost: every loop iteration of every rule (a date yielded or not, a month's days worked out), every
 * EXDATE/RDATE value and every event is charged against one budget per file, and the clock is checked every 256 charges.
 * A spent budget ends the read with what was found so far (`truncated`), so one hostile file never holds the worker.
 */
type Budget = { left: number; deadline: number; ticks: number; spent: boolean };

function spend(budget: Budget, units = 1): boolean {
  if (budget.spent) return false;
  budget.left -= units;
  if (budget.left < 0) budget.spent = true;
  else {
    budget.ticks += units;
    if (budget.ticks >= 256) {
      budget.ticks = 0;
      if (Date.now() > budget.deadline) budget.spent = true;
    }
  }
  return !budget.spent;
}

/** A rule with COUNT may skip ahead only when its skipped occurrences can be counted without walking them. */
function countSkippable(rule: Rule): boolean {
  if (rule.byMonth.length > 0 || rule.byMonthDay.length > 0) return false;
  if (rule.freq === "DAILY") return rule.byDay.length === 0;
  return rule.freq === "WEEKLY" && rule.byDay.every((b) => b.n === 0);
}

/**
 * The local dates of a rule's occurrences from the first one, up to `endDate` (the window's last local day). A rule
 * without COUNT (or a simple one whose skipped occurrences are counted into `meta.skipped`) starts at the period that
 * holds `skipTo`, so an old rule costs no steps. Every iteration is charged to the budget; bounded by stepsPerRule too.
 */
function* ruleDates(start: string, rule: Rule, skipTo: string | null, endDate: string, budget: Budget, meta: { skipped: number }): Generator<string> {
  let steps = 0;
  const [y0, m0, d0] = start.split("-").map(Number);
  const mayGap = rule.count === null || countSkippable(rule);
  const gap = skipTo && mayGap && skipTo > start ? skipTo : null;
  const gapDays = gap ? Math.floor((Date.parse(`${gap}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS) : 0;
  const gapMonths = gap ? (Number(gap.slice(0, 4)) - y0) * 12 + (Number(gap.slice(5, 7)) - m0) : 0;
  const monthCost = 1 + rule.byDay.length * 31 + rule.byMonthDay.length;
  if (rule.freq === "DAILY") {
    const periods = Math.floor(gapDays / rule.interval);
    meta.skipped = periods;
    for (let date = addDays(start, periods * rule.interval); steps < ICS_LIMITS.stepsPerRule && date <= endDate; date = addDays(date, rule.interval), steps++) {
      if (!spend(budget)) return;
      const month = Number(date.slice(5, 7));
      if (rule.byMonth.length > 0 && !rule.byMonth.includes(month)) continue;
      if (rule.byDay.length > 0 && !rule.byDay.some((b) => b.day === weekdayOf(date))) continue;
      if (rule.byMonthDay.length > 0 && !rule.byMonthDay.includes(Number(date.slice(8, 10)))) continue;
      yield date;
    }
    return;
  }
  if (rule.freq === "WEEKLY") {
    const days = rule.byDay.length > 0 ? [...new Set(rule.byDay.map((b) => b.day))] : [weekdayOf(start)];
    // weeks start on WKST (Monday by default); with INTERVAL above 1 it decides which weeks hold occurrences (RFC 5545)
    const fromWkst = (day: number) => (day - rule.wkst + 7) % 7;
    const offset = fromWkst(weekdayOf(start));
    const firstWeek = addDays(start, -offset);
    const periods = Math.max(0, Math.floor(Math.floor(gapDays / 7) / rule.interval) - 1);
    if (periods > 0) {
      const inFirst = days.filter((day) => addDays(firstWeek, fromWkst(day)) >= start).length;
      meta.skipped = inFirst + (periods - 1) * days.length;
    }
    let weekStart = addDays(firstWeek, periods * rule.interval * 7);
    for (; steps < ICS_LIMITS.stepsPerRule && weekStart <= endDate; weekStart = addDays(weekStart, 7 * rule.interval), steps++) {
      if (!spend(budget, days.length)) return;
      const dates = days.map((day) => addDays(weekStart, fromWkst(day))).sort();
      for (const date of dates) {
        if (date < start) continue;
        if (rule.byMonth.length > 0 && !rule.byMonth.includes(Number(date.slice(5, 7)))) continue;
        yield date;
      }
    }
    return;
  }
  if (rule.freq === "MONTHLY") {
    for (let i = Math.max(0, Math.floor(gapMonths / rule.interval) - 1) * rule.interval; steps < ICS_LIMITS.stepsPerRule; i += rule.interval, steps++) {
      const total = m0 - 1 + i;
      const year = y0 + Math.floor(total / 12);
      const month = (total % 12) + 1;
      if (ymd(year, month, 1) > endDate) return;
      if (!spend(budget, monthCost)) return;
      if (rule.byMonth.length > 0 && !rule.byMonth.includes(month)) continue;
      for (const date of monthDays(year, month, rule, d0)) if (date >= start) yield date;
    }
    return;
  }
  for (let i = Math.max(0, Math.floor(Math.floor(gapMonths / 12) / rule.interval) - 1) * rule.interval; steps < ICS_LIMITS.stepsPerRule; i += rule.interval, steps++) {
    const year = y0 + i;
    if (ymd(year, 1, 1) > endDate) return;
    const months = rule.byMonth.length > 0 ? [...rule.byMonth].sort((a, b) => a - b) : [m0];
    if (!spend(budget, months.length * monthCost)) return;
    for (const month of months) {
      const days = rule.byMonthDay.length > 0 || rule.byDay.length > 0 ? monthDays(year, month, rule, d0) : d0 <= daysInMonth(year, month) ? [ymd(year, month, d0)] : [];
      for (const date of days) if (date >= start) yield date;
    }
  }
}

type RawEvent = { props: Prop[] };

/** Reads an ICS text into busy events within [now - 1 day, now + 365 days]. */
export function parseIcs(
  text: string,
  opts: { now: Date; zone: string; horizonDays?: number; maxEvents?: number; workTotal?: number; workMs?: number },
): IcsResult {
  const budget: Budget = { left: opts.workTotal ?? ICS_LIMITS.workTotal, deadline: Date.now() + (opts.workMs ?? ICS_LIMITS.workMs), ticks: 0, spent: false };
  if (text.length > ICS_LIMITS.bytes) return { ok: false, code: "too_large" };
  if (!/BEGIN:VCALENDAR/i.test(text.slice(0, 4096))) return { ok: false, code: "not_calendar" };
  const zone = validZone(opts.zone) ? opts.zone : "Asia/Jerusalem";
  const horizonDays = Math.min(opts.horizonDays ?? ICS_LIMITS.horizonDays, ICS_LIMITS.horizonDays);
  const maxEvents = Math.min(opts.maxEvents ?? ICS_LIMITS.events, ICS_LIMITS.events);
  // a little inside the database's own bound (an end after now - 1 day, judged when the pull is recorded)
  const windowStart = opts.now.getTime() - DAY_MS + 3_600_000;
  const windowEnd = opts.now.getTime() + horizonDays * DAY_MS;

  // unfold lines (a line starting with a space or a tab continues the one before)
  const rawLines = text.split(/\r\n|\n|\r/, ICS_LIMITS.lines + 1);
  const lines: string[] = [];
  for (const raw of rawLines.slice(0, ICS_LIMITS.lines)) {
    if (!spend(budget)) break;
    if ((raw.startsWith(" ") || raw.startsWith("\t")) && lines.length > 0) lines[lines.length - 1] += raw.slice(1);
    else lines.push(raw);
  }

  const events: RawEvent[] = [];
  let current: RawEvent | null = null;
  let nested = 0;
  for (const line of lines) {
    if (!spend(budget)) break;
    const upper = line.slice(0, 40).toUpperCase();
    if (upper.startsWith("BEGIN:VEVENT")) {
      if (events.length >= ICS_LIMITS.vevents) break;
      current = { props: [] };
      nested = 0;
      continue;
    }
    if (!current) continue;
    if (upper.startsWith("END:VEVENT")) {
      events.push(current);
      current = null;
      continue;
    }
    if (upper.startsWith("BEGIN:")) {
      nested++;
      continue;
    }
    if (upper.startsWith("END:")) {
      nested = Math.max(0, nested - 1);
      continue;
    }
    if (nested > 0 || current.props.length >= 200) continue;
    const prop = parseLine(line);
    if (prop) current.props.push(prop);
  }

  // moved or cancelled occurrences, by UID: their original start (ms) never comes from the master's rule
  const overridden = new Map<string, Set<number>>();
  for (const ev of events) {
    if (!spend(budget)) break;
    const uid = ev.props.find((p) => p.name === "UID")?.value.trim();
    const rid = ev.props.find((p) => p.name === "RECURRENCE-ID");
    if (!uid || !rid) continue;
    const stamp = parseStamp(rid.value, rid.params, zone);
    if (!stamp) continue;
    const set = overridden.get(uid) ?? new Set<number>();
    if (set.size < 10_000) set.add(stampMs(stamp, zone));
    overridden.set(uid, set);
  }

  // rules without COUNT skip ahead to this local date (an event is at most 62 days long)
  const skipTo = new Date(windowStart - (ICS_LIMITS.maxEventDays + 2) * DAY_MS).toISOString().slice(0, 10);
  // the last local day a rule is walked to (a day past the window, whatever the zone)
  const endDate = new Date(windowEnd + 2 * DAY_MS).toISOString().slice(0, 10);
  let out: BusyEvent[] = [];
  let found = 0;
  const byStart = (a: BusyEvent, b: BusyEvent) => (a.s < b.s ? -1 : a.s > b.s ? 1 : a.e < b.e ? -1 : a.e > b.e ? 1 : 0);
  const keep = (startMs: number, endMs: number, allDay: boolean, summary: string | null) => {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return;
    if (endMs - startMs > ICS_LIMITS.maxEventDays * DAY_MS) endMs = startMs + ICS_LIMITS.maxEventDays * DAY_MS;
    if (endMs <= windowStart || startMs >= windowEnd) return;
    found++;
    out.push({ s: isoSecond(startMs), e: isoSecond(endMs), a: allDay, t: summary });
    // memory stays bounded: the earliest are kept
    if (out.length >= maxEvents * 4) out = out.sort(byStart).slice(0, maxEvents);
  };

  for (const ev of events) {
    if (!spend(budget)) break;
    const get = (name: string) => ev.props.find((p) => p.name === name);
    const status = get("STATUS")?.value.trim().toUpperCase();
    const transp = get("TRANSP")?.value.trim().toUpperCase();
    if (status === "CANCELLED" || transp === "TRANSPARENT") continue;
    const dtstartProp = get("DTSTART");
    if (!dtstartProp) continue;
    const allDay = dtstartProp.params.VALUE?.toUpperCase() === "DATE" || /^\d{8}$/.test(dtstartProp.value.trim());
    const start = parseStamp(dtstartProp.value, dtstartProp.params, zone);
    if (!start) continue;
    const summary = cleanSummary(get("SUMMARY")?.value);

    // the length: DTEND, else DURATION, else a day (all day) or nothing (an instant: kept as 0 = skipped)
    let lengthMs: number | null = null;
    let lengthDays: number | null = null;
    const dtend = get("DTEND");
    const duration = get("DURATION");
    if (dtend) {
      const end = parseStamp(dtend.value, dtend.params, zone);
      if (end) {
        if (allDay && end.time === null) lengthDays = Math.round((Date.parse(`${end.date}T00:00:00Z`) - Date.parse(`${start.date}T00:00:00Z`)) / DAY_MS);
        else lengthMs = stampMs(end, zone) - stampMs(start, zone);
      }
    } else if (duration) {
      const ms = parseDuration(duration.value);
      if (ms !== null) {
        if (allDay && ms % DAY_MS === 0) lengthDays = ms / DAY_MS;
        else lengthMs = ms;
      }
    } else if (allDay) lengthDays = 1;
    if (lengthDays !== null && lengthDays <= 0) continue;
    if (lengthDays === null && (lengthMs === null || lengthMs <= 0)) continue;

    const occurrence = (date: string) => {
      if (allDay) {
        const s = instant(date, "00:00:00", zone);
        const e = instant(addDays(date, Math.min(lengthDays ?? 1, ICS_LIMITS.maxEventDays)), "00:00:00", zone);
        return { s, e };
      }
      const s = instant(date, start.time ?? "00:00:00", start.zone);
      return { s, e: s + (lengthDays !== null ? lengthDays * DAY_MS : (lengthMs ?? 0)) };
    };

    const rruleProp = get("RRULE");
    const isOverride = get("RECURRENCE-ID") !== undefined;
    if (!rruleProp || isOverride) {
      const { s, e } = occurrence(start.date);
      keep(s, e, allDay, summary);
      continue;
    }
    const rule = parseRule(rruleProp.value, zone);
    const uid = get("UID")?.value.trim() ?? "";
    // the moved occurrences (shared, read in place) and this master's own exclusions
    const moved = overridden.get(uid);
    const excluded = new Set<number>();
    let exclusionsRead = true;
    for (const ex of ev.props.filter((p) => p.name === "EXDATE").slice(0, 200)) {
      for (const v of ex.value.split(",").slice(0, 1000)) {
        if (!spend(budget)) {
          exclusionsRead = false;
          break;
        }
        const stamp = parseStamp(v, ex.params, zone);
        if (stamp) excluded.add(stampMs(stamp, zone));
      }
      if (!exclusionsRead) break;
    }
    // an event whose exclusions were not read in full is never kept: an excluded time must not show as busy
    if (!exclusionsRead) break;
    const skip = { has: (ms: number) => excluded.has(ms) || (moved !== undefined && moved.has(ms)) };
    if (!rule || rule.unsupported) {
      const { s, e } = occurrence(start.date);
      if (!skip.has(s)) keep(s, e, allDay, summary);
      continue;
    }
    const untilMs = rule.until ? (rule.until.time === null ? instant(addDays(rule.until.date, 1), "00:00:00", zone) - 1 : stampMs(rule.until, zone)) : null;
    const meta = { skipped: 0 };
    const dates = ruleDates(start.date, rule, skipTo, endDate, budget, meta);
    let counted: number | null = null;
    for (const date of dates) {
      // the skipped occurrences of a COUNT rule are known once the walk started
      if (counted === null) counted = meta.skipped;
      const { s, e } = occurrence(date);
      if (untilMs !== null && s > untilMs) break;
      if (s >= windowEnd) break;
      counted++;
      if (rule.count !== null && counted > rule.count) break;
      if (skip.has(s)) continue;
      keep(s, e, allDay, summary);
    }
    // RDATE: further single occurrences
    for (const rd of ev.props.filter((p) => p.name === "RDATE").slice(0, 200)) {
      if (rd.params.VALUE?.toUpperCase() === "PERIOD") continue;
      for (const v of rd.value.split(",").slice(0, 1000)) {
        if (!spend(budget)) break;
        const stamp = parseStamp(v, rd.params, zone);
        if (!stamp) continue;
        const s = stamp.time === null ? instant(stamp.date, "00:00:00", zone) : stampMs(stamp, zone);
        if (skip.has(s)) continue;
        const e = stamp.time === null ? instant(addDays(stamp.date, lengthDays ?? 1), "00:00:00", zone) : s + (lengthMs ?? (lengthDays ?? 0) * DAY_MS);
        keep(s, e, allDay, summary);
      }
    }
  }

  out.sort(byStart);
  const truncated = found > maxEvents || budget.spent;
  return { ok: true, events: out.slice(0, maxEvents), truncated };
}

function isoSecond(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}
