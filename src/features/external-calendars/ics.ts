// GAP-07 (owner (825) א): a bounded ICS reader. It keeps only busy time: each event's start, end, all-day mark and name
// (the name is shown to the calendar's owner only). Pure, no I/O, unit-tested (tests/unit/external-calendars.test.ts).
//
// What it reads: VEVENT with DTSTART, DTEND or DURATION, RRULE (FREQ DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, COUNT,
// UNTIL, BYDAY (with an ordinal for MONTHLY/YEARLY), BYMONTHDAY, BYMONTH), RDATE, EXDATE, RECURRENCE-ID (a moved or
// cancelled occurrence replaces its original), STATUS:CANCELLED and TRANSP:TRANSPARENT (not busy). Times: UTC (Z), TZID
// (an IANA zone, or a common Windows name; else the file's own VTIMEZONE of that TZID (owner (876) ב: STANDARD and
// DAYLIGHT observances with TZOFFSETFROM/TZOFFSETTO, DTSTART, a YEARLY RRULE with BYMONTH/BYDAY ordinals/BYMONTHDAY,
// UNTIL, COUNT, INTERVAL, and RDATE); a TZID with no VTIMEZONE in the file and a floating time are read in the business's
// zone; a TZID whose VTIMEZONE cannot be worked out skips the event and counts it in `unread`), and all-day dates (in the
// business's zone). A rule part it does not read (BYSETPOS, BYHOUR, BYWEEKNO, BYYEARDAY, an
// hourly frequency) keeps only the first occurrence. Everything is bounded: input size, lines, events, steps per rule,
// one work budget per file (every rule iteration, yielded or not, counts) with a 1 s clock limit, and the events kept
// (the earliest first; `truncated` when more were found or the budget ran out). A rule is walked from about the window's
// start (skipping whole periods) when it has no COUNT, or when its COUNT can be carried over arithmetically (DAILY or
// WEEKLY without BYMONTH or BYMONTHDAY); any other COUNT rule is walked from its start and stops at stepsPerRule.

import { zonedIso } from "@/lib/format";

export type BusyEvent = { s: string; e: string; a: boolean; t: string | null };
export type IcsResult = { ok: true; events: BusyEvent[]; truncated: boolean; unread: number } | { ok: false; code: "not_calendar" | "too_large" };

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
  // VTIMEZONE blocks of a file, observances of one block, RDATE values of one observance
  vtimezones: 50,
  observances: 20,
  observanceRdates: 100,
  unreadMax: 100_000,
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

/** A zone: an IANA name, or a VTIMEZONE of the file worked out by its own observances. */
type Zone = string | Vtz;

/** The file's VTIMEZONE definitions by TZID: a usable one, or null when the file defines it but it cannot be worked out. */
type FileZones = Map<string, Vtz | null>;

function cleanTzid(tzid: string): string {
  return tzid.replace(/^"|"$/g, "").replace(/^\/+/, "").trim();
}

/**
 * The zone of a TZID: an IANA zone or a known Windows name first, then the file's own VTIMEZONE of that TZID, then the
 * business's zone when the file has no definition of it. `null`: the file defines it but it cannot be worked out (the
 * event is skipped and counted).
 */
function zoneOf(tzid: string | undefined, fallback: string, fileZones?: FileZones): Zone | null {
  if (!tzid) return fallback;
  const clean = cleanTzid(tzid);
  if (WINDOWS_ZONES[clean]) return WINDOWS_ZONES[clean];
  if (clean.length <= 64 && /^[A-Za-z0-9_+\-/]+$/.test(clean) && validZone(clean)) return clean;
  if (fileZones && fileZones.has(clean)) return fileZones.get(clean) ?? null;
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
type Stamp = { date: string; time: string | null; zone: Zone };

/** A stamp; null when malformed; "zone" when its TZID's VTIMEZONE cannot be worked out. */
function parseStamp(value: string, params: Record<string, string>, fallbackZone: string, fileZones?: FileZones): Stamp | null | "zone" {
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
  if (full[7] === "Z") return { date, time, zone: "UTC" };
  const zone = zoneOf(params.TZID, fallbackZone, fileZones);
  return zone === null ? "zone" : { date, time, zone };
}

/** A stamp read as a plain one: an undeterminable zone counts as malformed. */
function stampOrNull(value: string, params: Record<string, string>, fallbackZone: string, fileZones?: FileZones): Stamp | null {
  const stamp = parseStamp(value, params, fallbackZone, fileZones);
  return stamp === "zone" ? null : stamp;
}

function validDate(date: string): boolean {
  const ms = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date;
}

/** The instant of a local date and time in a zone (milliseconds); NaN when it cannot be worked out. */
function instant(date: string, time: string, zone: Zone): number {
  if (typeof zone !== "string") return vtzInstant(zone, date, time);
  if (zone === "UTC") return Date.parse(`${date}T${time}Z`);
  return Date.parse(zonedIso(date, time, zone));
}

function stampMs(stamp: Stamp, allDayZone: Zone): number {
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
  if (until !== undefined) rule.until = stampOrNull(until, {}, fallbackZone);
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
  // BYMONTHDAY alone picks its days; with BYDAY it only narrows BYDAY's days (below), as RFC 5545 says
  if (rule.byMonthDay.length > 0 && rule.byDay.length === 0) {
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

/**
 * A VTIMEZONE of the file (owner (876) ב), worked out from its own observances: each STANDARD or DAYLIGHT part says the
 * offset before and after its onsets; an onset is its DTSTART (local time), every RDATE, and the dates of a YEARLY RRULE.
 * Every lookup is charged to the file's budget (the observances, and each observance-year worked out once and cached);
 * a spent budget answers NaN, so the event is not kept.
 */
type Observance = { from: number; to: number; date: string; time: string; rule: Rule | null; year: number; lastYear: number | null; untilMs: number | null };
type Transition = { at: number; to: number };
type Vtz = { obs: Observance[]; singles: Transition[]; firstFrom: number; cache: Map<string, Transition[]>; budget: Budget; broken: boolean };

/** A UTC offset (+0200, -0500, +053000) in milliseconds, at most 18 hours; null when malformed. */
function parseOffset(value: string): number | null {
  const m = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(value.trim());
  if (!m || Number(m[2]) > 18 || Number(m[3]) > 59 || Number(m[4] ?? 0) > 59) return null;
  const ms = ((Number(m[2]) * 60 + Number(m[3])) * 60 + Number(m[4] ?? 0)) * 1000;
  return m[1] === "-" ? -ms : ms;
}

type TzBlock = { props: Prop[]; subs: Prop[][]; sub: Prop[] | null; nested: number; bad: boolean };

/** The definition of one VTIMEZONE block; null when any part of it cannot be read (the zone is then undeterminable). */
function buildVtz(block: TzBlock, budget: Budget): Vtz | null {
  if (block.bad || block.subs.length === 0 || block.subs.length > ICS_LIMITS.observances) return null;
  const obs: Observance[] = [];
  const singles: Transition[] = [];
  let firstAt = Infinity;
  let firstFrom = 0;
  for (const props of block.subs) {
    if (!spend(budget, 1 + props.length)) return null;
    const get = (name: string) => props.find((p) => p.name === name);
    const from = parseOffset(get("TZOFFSETFROM")?.value ?? "");
    const to = parseOffset(get("TZOFFSETTO")?.value ?? "");
    const dt = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec((get("DTSTART")?.value ?? "").trim());
    if (from === null || to === null || !dt) return null;
    const date = `${dt[1]}-${dt[2]}-${dt[3]}`;
    if (!validDate(date) || Number(dt[4]) > 23 || Number(dt[5]) > 59 || Number(dt[6]) > 59) return null;
    const time = `${dt[4]}:${dt[5]}:${dt[6]}`;
    const onset = Date.parse(`${date}T${time}Z`) - from;
    if (!Number.isFinite(onset)) return null;
    if (onset < firstAt) {
      firstAt = onset;
      firstFrom = from;
    }
    const rruleProp = get("RRULE");
    let rule: Rule | null = null;
    let untilMs: number | null = null;
    let lastYear: number | null = null;
    if (rruleProp) {
      rule = parseRule(rruleProp.value, "local");
      if (!rule || rule.unsupported || rule.freq !== "YEARLY" || !oneOnsetAYear(rule)) return null;
      if (rule.until) {
        const u = rule.until;
        untilMs = u.time === null ? Date.parse(`${u.date}T23:59:59Z`) : Date.parse(`${u.date}T${u.time}Z`) - (u.zone === "UTC" ? 0 : from);
        if (!Number.isFinite(untilMs)) return null;
        lastYear = new Date(untilMs).getUTCFullYear();
      }
      if (rule.count !== null) {
        const byCount = Number(dt[1]) + (rule.count - 1) * rule.interval;
        lastYear = lastYear === null ? byCount : Math.min(lastYear, byCount);
      }
    } else singles.push({ at: onset, to });
    for (const rd of props.filter((p) => p.name === "RDATE").slice(0, 20)) {
      if (rd.params.VALUE?.toUpperCase() === "PERIOD") return null;
      for (const v of rd.value.split(",").slice(0, ICS_LIMITS.observanceRdates)) {
        if (!spend(budget)) return null;
        if (singles.length >= ICS_LIMITS.observances * ICS_LIMITS.observanceRdates) return null;
        const r = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v.trim());
        if (!r || !validDate(`${r[1]}-${r[2]}-${r[3]}`)) return null;
        const at = Date.parse(`${r[1]}-${r[2]}-${r[3]}T${r[4]}:${r[5]}:${r[6]}Z`) - (r[7] === "Z" ? 0 : from);
        if (!Number.isFinite(at)) return null;
        singles.push({ at, to });
      }
    }
    obs.push({ from, to, date, time, rule, year: Number(dt[1]), lastYear, untilMs });
  }
  singles.sort((a, b) => a.at - b.at);
  return { obs, singles, firstFrom, cache: new Map(), budget, broken: false };
}

/**
 * A zone rule must give at most one onset a year, or the zone is not used (its events are skipped and counted): at most one
 * BYMONTH (none = DTSTART's month), and either the DTSTART day, one BYMONTHDAY, one BYDAY with an ordinal (-1SU), or one plain BYDAY narrowed by at
 * most 7 consecutive BYMONTHDAY values of one sign (Israel's old "Friday from the 23rd to the 29th").
 */
function oneOnsetAYear(rule: Rule): boolean {
  // no BYMONTH: the month of DTSTART (RFC 5545), as ruleTransitions reads it
  if (rule.byMonth.length > 1) return false;
  const days = [...rule.byMonthDay].sort((a, b) => a - b);
  if (rule.byDay.length === 0) return days.length <= 1;
  if (rule.byDay.length !== 1) return false;
  if (rule.byDay[0].n !== 0) return days.length === 0;
  if (days.length === 0 || days.length > 7 || !(days.every((d) => d > 0) || days.every((d) => d < 0))) return false;
  return days.every((d, i) => i === 0 || d === days[i - 1] + 1);
}

/** The onsets of one observance's rule in one year (cached); null when the budget is spent or the rule gives more than one. */
function ruleTransitions(vtz: Vtz, i: number, year: number): Transition[] | null {
  const key = `${i}:${year}`;
  const known = vtz.cache.get(key);
  if (known) return known;
  const o = vtz.obs[i];
  const rule = o.rule;
  const out: Transition[] = [];
  if (rule && year >= o.year && (o.lastYear === null || year <= o.lastYear) && (year - o.year) % rule.interval === 0) {
    const months = rule.byMonth.length > 0 ? [...rule.byMonth] : [Number(o.date.slice(5, 7))];
    const d0 = Number(o.date.slice(8, 10));
    if (!spend(vtz.budget, months.length * (1 + rule.byDay.length * 31 + rule.byMonthDay.length))) return null;
    for (const month of months) {
      const days = rule.byDay.length > 0 || rule.byMonthDay.length > 0 ? monthDays(year, month, rule, d0) : d0 <= daysInMonth(year, month) ? [ymd(year, month, d0)] : [];
      for (const date of days) {
        if (date < o.date) continue;
        const at = Date.parse(`${date}T${o.time}Z`) - o.from;
        if (!Number.isFinite(at) || (o.untilMs !== null && at > o.untilMs)) continue;
        out.push({ at, to: o.to });
      }
    }
    // never expected (oneOnsetAYear): a rule that still gives several onsets in a year makes the zone unusable
    if (out.length > 1) {
      vtz.broken = true;
      return null;
    }
  }
  if (vtz.cache.size >= 4096) vtz.cache.clear();
  vtz.cache.set(key, out);
  return out;
}

/** The offset (ms) in force at a UTC instant; NaN when the budget is spent. */
function vtzOffsetAt(vtz: Vtz, u: number): number {
  if (vtz.broken || !Number.isFinite(u) || !spend(vtz.budget, 1 + vtz.obs.length)) return NaN;
  const year = new Date(u).getUTCFullYear();
  let best: Transition | null = null;
  for (let i = 0; i < vtz.obs.length; i++) {
    const o = vtz.obs[i];
    if (!o.rule) continue;
    const last = o.lastYear === null ? year : Math.min(year, o.lastYear);
    if (last < o.year) continue;
    // the rule's occurrence year at or before `last`, and the one before it
    const k = Math.floor((last - o.year) / o.rule.interval);
    for (const step of [k - 1, k]) {
      if (step < 0) continue;
      const list = ruleTransitions(vtz, i, o.year + step * o.rule.interval);
      if (list === null) return NaN;
      for (const t of list) if (t.at <= u && (best === null || t.at > best.at)) best = t;
    }
  }
  // the latest single onset at or before u (binary search)
  let lo = 0;
  let hi = vtz.singles.length - 1;
  let single: Transition | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (vtz.singles[mid].at <= u) {
      single = vtz.singles[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (single && (best === null || single.at > best.at)) best = single;
  return best ? best.to : vtz.firstFrom;
}

/** A local date and time in a file's VTIMEZONE as a UTC instant (two passes, as zone libraries do). */
function vtzInstant(vtz: Vtz, date: string, time: string): number {
  const local = Date.parse(`${date}T${time}Z`);
  if (!Number.isFinite(local)) return NaN;
  const first = vtzOffsetAt(vtz, local);
  if (!Number.isFinite(first)) return NaN;
  const second = vtzOffsetAt(vtz, local - first);
  return Number.isFinite(second) ? local - second : NaN;
}

type RawEvent = { props: Prop[] };

/** Reads an ICS text into busy events within [now - 1 day, now + 365 days]. */
export function parseIcs(
  text: string,
  // testBreakFileZones: tests only, marks the file's zones broken after they are built (the runtime guard's state)
  opts: { now: Date; zone: string; horizonDays?: number; maxEvents?: number; workTotal?: number; workMs?: number; testBreakFileZones?: boolean },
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
  const tzBlocks: TzBlock[] = [];
  let tz: TzBlock | null = null;
  let eventsCut = false;
  let skippingEvent = false;
  let current: RawEvent | null = null;
  let nested = 0;
  for (const line of lines) {
    if (!spend(budget)) break;
    const upper = line.slice(0, 40).toUpperCase();
    if (upper.startsWith("BEGIN:VEVENT")) {
      // past the cap no more events are kept, but the scan goes on for the file's VTIMEZONE blocks
      if (events.length >= ICS_LIMITS.vevents) {
        eventsCut = true;
        skippingEvent = true;
        tz = null;
        continue;
      }
      current = { props: [] };
      nested = 0;
      tz = null;
      continue;
    }
    if (skippingEvent) {
      if (upper.startsWith("END:VEVENT")) skippingEvent = false;
      continue;
    }
    if (!current) {
      // (876) ב: the file's VTIMEZONE blocks, read before any event uses them
      if (upper.startsWith("BEGIN:VTIMEZONE")) {
        // past the cap a block is still read for its TZID, and marked unusable (its events are skipped and counted)
        tz = { props: [], subs: [], sub: null, nested: 0, bad: tzBlocks.length >= ICS_LIMITS.vtimezones };
        continue;
      }
      if (!tz) continue;
      if (upper.startsWith("END:VTIMEZONE")) {
        if (tz.sub) tz.bad = true;
        tzBlocks.push(tz);
        tz = null;
        continue;
      }
      if (tz.bad && !upper.startsWith("TZID")) continue;
      if (tz.nested === 0 && (upper.startsWith("BEGIN:STANDARD") || upper.startsWith("BEGIN:DAYLIGHT"))) {
        if (tz.sub) tz.bad = true;
        tz.sub = [];
        continue;
      }
      if (tz.nested === 0 && (upper.startsWith("END:STANDARD") || upper.startsWith("END:DAYLIGHT"))) {
        if (!tz.sub) tz.bad = true;
        else if (tz.subs.length < ICS_LIMITS.observances) tz.subs.push(tz.sub);
        else tz.bad = true;
        tz.sub = null;
        continue;
      }
      if (upper.startsWith("BEGIN:")) {
        tz.nested++;
        continue;
      }
      if (upper.startsWith("END:")) {
        tz.nested = Math.max(0, tz.nested - 1);
        continue;
      }
      if (tz.nested > 0) continue;
      const target = tz.sub ?? tz.props;
      if (target.length >= 200) continue;
      const prop = parseLine(line);
      if (prop) target.push(prop);
      continue;
    }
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

  // the file's zones by TZID: the first block of a TZID wins; null = defined but not workable
  const fileZones: FileZones = new Map();
  for (const block of tzBlocks) {
    if (!spend(budget)) break;
    const tzid = cleanTzid(block.props.find((p) => p.name === "TZID")?.value ?? "");
    if (tzid === "" || fileZones.has(tzid)) continue;
    // a block we do not read (past the cap, an over-long TZID) still defines its TZID: unusable, never the business zone
    fileZones.set(tzid, block.bad || tzid.length > 200 ? null : buildVtz(block, budget));
  }
  if (opts.testBreakFileZones) for (const z of fileZones.values()) if (z) z.broken = true;
  // (876) ב: each event whose zone could not be worked out is counted once
  const unreadEvents = new Set<RawEvent>();
  // UIDs with a moved occurrence whose original time could not be worked out: their master is never kept
  const unknownOverrides = new Set<string>();

  // moved or cancelled occurrences, by UID: their original start (ms) never comes from the master's rule
  const overridden = new Map<string, Set<number>>();
  for (const ev of events) {
    if (!spend(budget)) break;
    const uid = ev.props.find((p) => p.name === "UID")?.value.trim();
    const rid = ev.props.find((p) => p.name === "RECURRENCE-ID");
    if (!uid || !rid) continue;
    const stamp = parseStamp(rid.value, rid.params, zone, fileZones);
    if (stamp === "zone") {
      unknownOverrides.add(uid);
      continue;
    }
    if (!stamp) continue;
    const ms = stampMs(stamp, zone);
    // a zone lookup cut short (budget) or a zone found unusable: the original time is unknown
    if (!Number.isFinite(ms)) {
      unknownOverrides.add(uid);
      continue;
    }
    const set = overridden.get(uid) ?? new Set<number>();
    if (set.size < 10_000) set.add(ms);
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
    // the file zones this event uses; one found unusable (a rule giving several onsets a year) counts the event once
    const usedZones: Vtz[] = [];
    const note = (stamp: Stamp) => {
      if (typeof stamp.zone !== "string") usedZones.push(stamp.zone);
    };
    try {
      const get = (name: string) => ev.props.find((p) => p.name === name);
      const status = get("STATUS")?.value.trim().toUpperCase();
      const transp = get("TRANSP")?.value.trim().toUpperCase();
      if (status === "CANCELLED" || transp === "TRANSPARENT") continue;
      const dtstartProp = get("DTSTART");
      if (!dtstartProp) continue;
      const allDay = dtstartProp.params.VALUE?.toUpperCase() === "DATE" || /^\d{8}$/.test(dtstartProp.value.trim());
      const start = parseStamp(dtstartProp.value, dtstartProp.params, zone, fileZones);
      // (876) ב: a zone the file defines but that cannot be worked out: the event is skipped and counted
      if (start === "zone") {
        unreadEvents.add(ev);
        continue;
      }
      if (!start) continue;
      note(start);
      const summary = cleanSummary(get("SUMMARY")?.value);

      // the length: DTEND, else DURATION, else a day (all day) or nothing (an instant: kept as 0 = skipped)
      let lengthMs: number | null = null;
      let lengthDays: number | null = null;
      const dtend = get("DTEND");
      const duration = get("DURATION");
      if (dtend) {
        const end = parseStamp(dtend.value, dtend.params, zone, fileZones);
        if (end === "zone") {
          unreadEvents.add(ev);
          continue;
        }
        if (end) {
          note(end);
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
      let exclusionZoneUnread = false;
      for (const ex of ev.props.filter((p) => p.name === "EXDATE").slice(0, 200)) {
        for (const v of ex.value.split(",").slice(0, 1000)) {
          if (!spend(budget)) {
            exclusionsRead = false;
            break;
          }
          const stamp = parseStamp(v, ex.params, zone, fileZones);
          if (stamp === "zone") {
            exclusionZoneUnread = true;
            break;
          }
          if (stamp) {
            note(stamp);
            const ms = stampMs(stamp, zone);
            // a zone lookup cut short by the budget ends the read (truncated); a zone found unusable at run time skips
            // and counts this event only
            if (!Number.isFinite(ms)) {
              if (budget.spent) exclusionsRead = false;
              else exclusionZoneUnread = true;
              break;
            }
            excluded.add(ms);
          }
        }
        if (!exclusionsRead || exclusionZoneUnread) break;
      }
      // an event whose exclusions were not read in full is never kept: an excluded time must not show as busy
      if (!exclusionsRead || budget.spent) break;
      if (exclusionZoneUnread) {
        unreadEvents.add(ev);
        continue;
      }
      // a moved occurrence of this event whose original time is unknown: the event is skipped and counted
      if (unknownOverrides.has(uid)) {
        unreadEvents.add(ev);
        continue;
      }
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
          const stamp = parseStamp(v, rd.params, zone, fileZones);
          // one RDATE in an unworkable zone: that date is skipped, the event counted once
          if (stamp === "zone") {
            unreadEvents.add(ev);
            continue;
          }
          if (!stamp) continue;
          note(stamp);
          const s = stamp.time === null ? instant(stamp.date, "00:00:00", zone) : stampMs(stamp, zone);
          if (skip.has(s)) continue;
          const e = stamp.time === null ? instant(addDays(stamp.date, lengthDays ?? 1), "00:00:00", zone) : s + (lengthMs ?? (lengthDays ?? 0) * DAY_MS);
          keep(s, e, allDay, summary);
        }
      }
    } finally {
      if (usedZones.some((z) => z.broken)) unreadEvents.add(ev);
    }
  }

  out.sort(byStart);
  const truncated = found > maxEvents || budget.spent || eventsCut;
  // at most 100,000 (= the database's bound on external_calendars.unread_events)
  return { ok: true, events: out.slice(0, maxEvents), truncated, unread: Math.min(unreadEvents.size, ICS_LIMITS.unreadMax) };
}

function isoSecond(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}
