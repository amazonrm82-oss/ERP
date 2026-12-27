import { describe, expect, it } from "vitest";

import {
  DEFAULT_CANNED_REPLIES,
  DEFAULT_KB_CATEGORIES,
  DEFAULT_TICKET_CATEGORIES,
  DEFAULT_TICKET_TARGETS,
  dueState,
  targetText,
  TICKET_CHANNELS,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
} from "@/features/tickets/model";

import { latestMigrationText } from "./helpers/migrations";

// TKT-01 .. TKT-04: the app's closed lists and seeded defaults equal what the migrations hold.

const listIn = (sql: string, column: string): string[] => {
  const m = new RegExp(`${column}\\s+text not null default '[a-z_]+' check \\(${column} in \\(([^)]*)\\)\\)`).exec(sql);
  return m ? [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]) : [];
};

describe("support tickets: the app mirrors the database", () => {
  const tickets = latestMigrationText("create table if not exists public.tickets") ?? "";

  it("statuses, priorities and channels are the check constraints' lists", () => {
    expect(listIn(tickets, "status")).toEqual([...TICKET_STATUSES]);
    expect(listIn(tickets, "priority")).toEqual([...TICKET_PRIORITIES]);
    expect(listIn(tickets, "channel")).toEqual([...TICKET_CHANNELS]);
  });

  it("the seeded categories, targets, canned replies and knowledge base categories", () => {
    const seed = (fn: string) => {
      const sql = latestMigrationText(`function app.${fn}(`) ?? "";
      const body = sql.slice(sql.indexOf(`function app.${fn}(`));
      return body.slice(0, body.indexOf("$$;"));
    };
    expect([...seed("seed_ticket_categories").matchAll(/\('([^']+)', \d+\)/g)].map((m) => m[1])).toEqual([...DEFAULT_TICKET_CATEGORIES]);
    expect([...seed("seed_kb_categories").matchAll(/\('([^']+)', \d+\)/g)].map((m) => m[1])).toEqual([...DEFAULT_KB_CATEGORIES]);
    expect([...seed("seed_ticket_canned_replies").matchAll(/\('([^']+)', '([^']+)', \d+\)/g)].map((m) => ({ name: m[1], body: m[2] }))).toEqual(
      DEFAULT_CANNED_REPLIES.map((r) => ({ name: r.name, body: r.body })),
    );
    const targets = Object.fromEntries(
      [...seed("seed_ticket_targets").matchAll(/\('([a-z]+)', (\d+), (\d+)\)/g)].map((m) => [m[1], { response: Number(m[2]), resolve: Number(m[3]) }]),
    );
    expect(targets).toEqual(DEFAULT_TICKET_TARGETS);
  });

  it("a due time is met, missed, late or still due", () => {
    const now = new Date("2026-12-26T10:00:00Z");
    expect(dueState(null, null, now)).toBe("none");
    expect(dueState("2026-12-26T11:00:00Z", null, now)).toBe("due");
    expect(dueState("2026-12-26T09:00:00Z", null, now)).toBe("late");
    expect(dueState("2026-12-26T09:00:00Z", "2026-12-26T08:00:00Z", now)).toBe("met");
    expect(dueState("2026-12-26T09:00:00Z", "2026-12-26T09:30:00Z", now)).toBe("missed");
    // owner (944) ב: a waiting ticket is judged when its wait began
    expect(dueState("2026-12-26T09:00:00Z", null, now, "2026-12-26T08:00:00Z")).toBe("paused");
    expect(dueState("2026-12-26T09:00:00Z", null, now, "2026-12-26T09:30:00Z")).toBe("late");
  });

  it("a target is said in working hours or days", () => {
    expect(targetText(null)).not.toBe("");
    expect(targetText(60)).toBe("שעת עבודה");
    expect(targetText(480)).toBe("8 שעות עבודה");
    expect(targetText(30)).toBe("30 דקות");
  });
});
