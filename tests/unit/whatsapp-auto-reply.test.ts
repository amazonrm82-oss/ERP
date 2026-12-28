import { describe, expect, it } from "vitest";

import { AUTO_REPLY_DEFAULT_TEXT, AUTO_REPLY_DEFAULT_TEXT_EN, autoReplyMessage, autoReplyTarget, parseAutoReplyForm, readAutoReplyMenu } from "@/features/whatsapp/auto-reply";

const T = "11111111-1111-4111-8111-111111111111";
const U = "22222222-2222-4222-8222-222222222222";

describe("WA-07 automatic reply", () => {
  it("builds the message: the default text, spaces trimmed, a numbered menu", () => {
    expect(autoReplyMessage(null, [])).toBe(AUTO_REPLY_DEFAULT_TEXT);
    expect(autoReplyMessage("  שלום  ", [{ label: " א ", team_id: T }, { label: "ב", user_id: U }])).toBe("שלום\n\nלבחירת נושא, השיבו במספר:\n1. א\n2. ב");

    // HEB-07: an English customer gets the English default and framing; typed text and labels stay as typed
    expect(autoReplyMessage(null, [], "en")).toBe(AUTO_REPLY_DEFAULT_TEXT_EN);
    expect(autoReplyMessage(null, [{ label: "מכירות", team_id: T }], "en")).toBe(`${AUTO_REPLY_DEFAULT_TEXT_EN}\n\nTo choose a topic, reply with a number:\n1. מכירות`);
    expect(autoReplyMessage("שלום", [], "en")).toBe("שלום");
  });

  it("parses the form: skipped empty rows, targets, errors", () => {
    const form = (values: Record<string, string>) => (name: string) => values[name] ?? null;
    expect(parseAutoReplyForm(form({ enabled: "on", text: " שלום ", option_label_0: "מכירות", option_target_0: `team:${T}`, option_label_2: "דנה", option_target_2: `user:${U}` }))).toEqual({
      ok: true,
      values: {
        whatsapp_auto_reply: true,
        whatsapp_auto_reply_text: "שלום",
        whatsapp_auto_reply_menu: [{ label: "מכירות", team_id: T }, { label: "דנה", user_id: U }],
      },
    });
    expect(parseAutoReplyForm(form({ text: "" }))).toEqual({ ok: true, values: { whatsapp_auto_reply: false, whatsapp_auto_reply_text: null, whatsapp_auto_reply_menu: [] } });
    expect(parseAutoReplyForm(form({ option_label_0: "א" })).ok).toBe(false);
    expect(parseAutoReplyForm(form({ option_target_0: `team:${T}` })).ok).toBe(false);
    expect(parseAutoReplyForm(form({ option_label_0: "א", option_target_0: "team:x" })).ok).toBe(false);
    expect(parseAutoReplyForm(form({ text: "א".repeat(1001) })).ok).toBe(false);
  });

  it("reads the stored menu back and names its targets", () => {
    const menu = readAutoReplyMenu([{ label: "א", team_id: T }, { label: "ב", user_id: U }, { label: 3 }, "x"]);
    expect(menu).toEqual([{ label: "א", team_id: T }, { label: "ב", user_id: U }]);
    expect(menu.map(autoReplyTarget)).toEqual([`team:${T}`, `user:${U}`]);
    expect(readAutoReplyMenu(null)).toEqual([]);
  });
});
