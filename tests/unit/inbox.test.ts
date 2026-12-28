import { describe, expect, it } from "vitest";

import {
  CONVERSATION_CHANNELS,
  CONVERSATION_STATUSES,
  assigneeText,
  channelsText,
  inboxHref,
  INBOX_MAX_PAGE,
  parseInboxFilters,
} from "@/features/inbox/model";
import { conversationPath, inboxPath } from "@/features/inbox/paths";
import { navItems } from "@/features/shell/nav";
import { readFileSync } from "node:fs";
import path from "node:path";

const ORG = "11111111-1111-4111-8111-111111111111";

describe("MSG-07 conversation inbox", () => {
  it("reads the filters: open by default, every status with status=all, unknown values fall back", () => {
    expect(parseInboxFilters({})).toEqual({ who: "all", status: "open", channel: null, page: 1 });
    expect(parseInboxFilters({ who: "mine", status: "all", channel: "sms", page: "3" })).toEqual({ who: "mine", status: null, channel: "sms", page: 3 });
    expect(parseInboxFilters({ who: "x", status: "y", channel: "fax", page: "-2" })).toEqual({ who: "all", status: "open", channel: null, page: 1 });
    expect(parseInboxFilters({ who: ["unassigned", "mine"], status: "closed" })).toMatchObject({ who: "unassigned", status: "closed" });
    expect(parseInboxFilters({ page: "999999" }).page).toBe(INBOX_MAX_PAGE);
  });

  it("writes the address back, leaving defaults out and starting a changed filter on page 1", () => {
    const base = inboxPath(ORG);
    const f = parseInboxFilters({ who: "mine", status: "waiting", channel: "whatsapp", page: "4" });
    expect(inboxHref(base, parseInboxFilters({}))).toBe(base);
    expect(inboxHref(base, f, { page: 5 })).toBe(`${base}?who=mine&status=waiting&channel=whatsapp&page=5`);
    expect(inboxHref(base, f, { status: null })).toBe(`${base}?who=mine&status=all&channel=whatsapp`);
    for (const s of CONVERSATION_STATUSES) expect(parseInboxFilters(Object.fromEntries(new URL(`http://x${inboxHref(base, f, { status: s })}`).searchParams)).status).toBe(s);
  });

  it("names the assignee and the channels", () => {
    const names = new Map([["u2", "דנה"]]);
    expect(assigneeText(null, "u1", names)).toBe("לא מוקצית");
    expect(assigneeText("u1", "u1", names)).toBe("מוקצית אליי");
    expect(assigneeText("u2", "u1", names)).toBe("מוקצית לדנה");
    expect(channelsText(["email", "whatsapp"])).toBe("WhatsApp · אימייל");
    expect(conversationPath(ORG, "lead", "abc")).toBe(`/o/${ORG}/inbox/lead/abc`);
  });

  it("is in the menu under 'עוד', never for a viewer", () => {
    const item = navItems(ORG).find((entry) => entry.key === "inbox");
    expect(item).toMatchObject({ label: "שיחות", href: inboxPath(ORG), mobile: false });
    expect(navItems(ORG, undefined, undefined, { viewer: true }).map((entry) => entry.key)).not.toContain("inbox");
  });

  it("the statuses and channels equal the database's check constraints", () => {
    const sql = readFileSync(path.resolve(__dirname, "../../supabase/migrations/20261006021495_conversation_inbox.sql"), "utf8");
    expect(sql).toContain(`check (status in (${CONVERSATION_STATUSES.map((s) => `'${s}'`).join(", ")}))`);
    // ECM-03 (_site_chat.sql) re-adds the channels check with 'site'; the latest one is the rule
    const latest = readFileSync(path.resolve(__dirname, "../../supabase/migrations/20261006021951_site_chat.sql"), "utf8");
    const channels = /channels <@ array\[([^\]]*)\]/.exec(latest)?.[1] ?? "";
    expect(channels.match(/'[a-z]+'/g)?.map((c) => c.slice(1, -1)).sort()).toEqual([...CONVERSATION_CHANNELS].sort());
  });
});
