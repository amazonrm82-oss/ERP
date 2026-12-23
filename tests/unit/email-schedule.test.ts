import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { queuedEmails, queuedEmailStateText } from "@/features/record-email/logic";
import { addDays, nextScheduleTime, scheduledAtText, scheduleSendIso, scheduleSendProblem, scheduleTimes } from "@/features/record-email/schedule";
import { dbErrorMessage } from "@/lib/errors";

const ZONE = "Asia/Jerusalem";
const NOW = new Date("2026-12-21T08:02:00.000Z"); // 10:02 in Israel

describe("EML-06: a card email at a chosen time", () => {
  it("offers every 5-minute mark of the day", () => {
    const times = scheduleTimes();
    expect(times).toHaveLength(288);
    expect(times[0]).toBe("00:00");
    expect(times.at(-1)).toBe("23:55");
  });

  it("turns a day and time in the business's zone into an instant", () => {
    expect(scheduleSendIso("2026-12-21", "10:05", ZONE)).toBe("2026-12-21T08:05:00.000Z");
    expect(scheduleSendIso("2026-07-01", "10:05", ZONE)).toBe("2026-07-01T07:05:00.000Z");
    expect(scheduleSendIso("21/12/2026", "10:05", ZONE)).toBeNull();
    expect(scheduleSendIso("2026-12-21", "25:00", ZONE)).toBeNull();
  });

  it("judges the time as app.record_email_send_at_ok does", () => {
    expect(scheduleSendProblem(scheduleSendIso("2026-12-21", "10:05", ZONE), NOW, ZONE)).toBeNull();
    expect(scheduleSendProblem(scheduleSendIso("2026-12-21", "10:00", ZONE), NOW, ZONE)).toMatch(/מאוחר יותר/);
    expect(scheduleSendProblem("2026-12-21T09:03:00.000Z", NOW, ZONE)).toMatch(/5 דקות/);
    expect(scheduleSendProblem(scheduleSendIso(addDays("2026-12-21", 30), "23:55", ZONE), NOW, ZONE)).toBeNull();
    expect(scheduleSendProblem(scheduleSendIso(addDays("2026-12-21", 31), "00:00", ZONE), NOW, ZONE)).toMatch(/30 יום/);
    expect(scheduleSendProblem(null, NOW, ZONE)).toMatch(/יום ושעה/);
    const migration = readFileSync(fileURLToPath(new URL("../../supabase/migrations/20261006021554_email_scheduled_send.sql", import.meta.url)), "utf8");
    expect(migration).toMatch(/extract\(minute from p_send_at\)::integer % 5 = 0/);
    expect(migration).toMatch(/::date \+ 30/);
  });

  it("starts at the next mark, a minute ahead at least", () => {
    expect(nextScheduleTime(NOW, ZONE)).toBe("10:05");
    expect(nextScheduleTime(new Date("2026-12-21T21:56:00.000Z"), ZONE)).toBeNull();
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(scheduledAtText("2026-12-21T08:05:00.000Z", ZONE)).toMatch(/^מתוזמן ל-.*10:05/);
  });

  it("RVW-225: an unknown zone or a bad time never throws; the action reads the zone on the server", () => {
    expect(() => scheduledAtText("2026-12-21T08:05:00.000Z", "Not/AZone")).not.toThrow();
    expect(scheduledAtText("2026-12-21T08:05:00.000Z", "Not/AZone")).toMatch(/^מתוזמן ל-.*10:05/);
    expect(scheduledAtText("nope", ZONE)).toBe("מתוזמן");
    const action = readFileSync(fileURLToPath(new URL("../../src/features/record-email/actions.ts", import.meta.url)), "utf8");
    const send = action.slice(action.indexOf("export async function sendRecordEmailAction"), action.indexOf("export async function cancelScheduledEmailAction"));
    // the browser no longer sends a zone; the business's own is read
    expect(send).not.toMatch(/timeZone\?:/);
    expect(send).toContain('.from("organizations").select("timezone")');
  });

  it("reads a scheduled and a cancelled email from the card's list", () => {
    const [scheduled, cancelled] = queuedEmails([
      { job_id: "a", created_at: "2026-12-21T08:00:00Z", state: "scheduled", scheduled_at: "2026-12-22T08:00:00Z", cancellable: true, reason: null },
      { job_id: "b", created_at: "2026-12-21T08:00:00Z", state: "not_sent", reason: "cancelled", scheduled_at: "nope", cancellable: "yes" },
    ]);
    expect(scheduled).toMatchObject({ state: "scheduled", scheduledAt: "2026-12-22T08:00:00Z", cancellable: true });
    expect(cancelled).toMatchObject({ reason: "cancelled", scheduledAt: null, cancellable: false });
    expect(queuedEmailStateText(scheduled)).toBe("מתוזמן");
    expect(queuedEmailStateText(cancelled)).toBe("בוטל לפני השליחה");
  });

  it("has a message for the time's hint", () => {
    expect(dbErrorMessage({ code: "P0001", hint: "record_email:send_at", message: "x" })).toMatch(/5 דקות/);
  });
});
