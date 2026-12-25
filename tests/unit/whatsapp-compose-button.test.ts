import { describe, expect, it } from "vitest";

import { parseComposedWhatsApp } from "@/features/messaging/send-handler";
import { meetingLinkButtonUrl } from "@/features/whatsapp/cloud/templates";

// owner (884) ב: a meeting message's link button: the composer answers the customer's CAL-10b token as button_url_suffix
describe("the composer's meeting link button", () => {
  const base = {
    to: "+972501234567",
    phone_number_id: "123456",
    integration_id: "11111111-1111-4111-8111-111111111111",
    secret: "ps1.x",
    kind: "template",
    template_name: "meeting_confirm",
    language: "he",
    variables: ["דנה", "מחר", "10:00"],
  };
  it("passes a 64-hex suffix on, refuses anything else, and none stays none", () => {
    const token = "a".repeat(64);
    expect(parseComposedWhatsApp({ ...base, button_url_suffix: token })).toMatchObject({ ok: true, content: { buttonUrlSuffix: token } });
    expect(parseComposedWhatsApp({ ...base, button_url_suffix: "../x" })).toBeNull();
    const plain = parseComposedWhatsApp(base);
    expect(plain && plain.ok && "buttonUrlSuffix" in plain.content).toBe(false);
  });
  it("the button's address ends in the manage page with Meta's dynamic suffix", () => {
    expect(meetingLinkButtonUrl("https://mexuzsystem.com/")).toBe("https://mexuzsystem.com/f/book/manage/{{1}}");
  });
});
