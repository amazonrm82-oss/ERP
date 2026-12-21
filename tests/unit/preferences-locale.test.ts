import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PreferencesForm } from "@/features/preferences/components/preferences-form";
import { UnsubscribeConfirm } from "@/features/preferences/components/unsubscribe-confirm";
import { localReply } from "@/features/customer-locale/locale";
import { CUSTOMER_TEXTS } from "@/features/customer-locale/texts";
import { PREFERENCES_MESSAGES, PREFERENCES_TEXTS, STATE_TEXTS, preferencesPageFrom } from "@/features/preferences/model";

// HEB-07 follow-up: the unsubscribe and preferences pages (CNS-09 / CNS-10) in the customer's language. The Hebrew entries
// ARE the pages' texts of src/features/preferences/model.ts; the English ones are a DRAFT translation.

const TOKEN = "a".repeat(64);
const ROWS = [{ channel: "email" as const, state: "out" as const, canTurnOn: true }];

describe("preferences pages in the customer's language (HEB-07)", () => {
  it("the Hebrew dictionary is the pages' own texts, character for character", () => {
    const he = CUSTOMER_TEXTS.he.prefs;
    expect(he.title).toBe(PREFERENCES_TEXTS.title);
    expect(he.unsubscribeTitle).toBe(PREFERENCES_TEXTS.unsubscribeTitle);
    expect(he.intro).toBe(PREFERENCES_TEXTS.intro);
    expect(he.unsubscribeIntro("sms")).toBe("להפסיק לקבל מאיתנו הודעות שיווקיות ב-SMS?");
    expect(he.channelLine("email")).toBe("הודעות שיווקיות באימייל");
    expect(he.channelLine("whatsapp")).toBe("הודעות שיווקיות ב-WhatsApp");
    expect(he.states).toEqual(STATE_TEXTS);
    expect(he.notFound).toBe(PREFERENCES_MESSAGES["not-found"]);
    expect(he.replies).toBeNull();
  });

  it("the English words", () => {
    const en = CUSTOMER_TEXTS.en.prefs;
    expect(en.title).toBe("Mailing preferences");
    expect(en.unsubscribeIntro("email")).toBe("Stop getting marketing messages from us by email?");
    expect(en.unsubscribeIntro("sms")).toBe("Stop getting marketing messages from us by SMS?");
    expect(en.channelLine("whatsapp")).toBe("Marketing messages by WhatsApp");
    expect(en.states).toEqual({ in: "Getting messages", out: "Not getting messages", unknown: "Not chosen" });
    // a route's answer in English by its status; a Hebrew page keeps the route's own message
    expect(localReply(en.replies, "not_found", "הקישור אינו זמין")).toBe(en.notFound);
    expect(localReply(en.replies, undefined, "משהו השתבש")).toBe("Something went wrong. Please try again in a moment.");
    expect(localReply(CUSTOMER_TEXTS.he.prefs.replies, "not_found", "הקישור אינו זמין")).toBe("הקישור אינו זמין");
  });

  it("the page reads the database's locale, and only 'he' or 'en'", () => {
    const base = { business: "עסק", brand: {}, channel: "email", full: true, channels: [{ channel: "email", state: "in", can_turn_on: false }] };
    expect(preferencesPageFrom({ ...base, locale: "en" })?.locale).toBe("en");
    expect(preferencesPageFrom({ ...base, locale: "he" })?.locale).toBe("he");
    expect(preferencesPageFrom({ ...base, locale: "fr" })).not.toHaveProperty("locale");
    expect(preferencesPageFrom(base)).not.toHaveProperty("locale");
  });

  it("the form and the confirmation render in English, and in Hebrew exactly as before", () => {
    const enForm = renderToStaticMarkup(createElement(PreferencesForm, { token: TOKEN, channels: ROWS, locale: "en" }));
    expect(enForm).toContain("Marketing messages by email");
    expect(enForm).toContain("Not getting messages");
    expect(enForm).toContain(">Save<");
    expect(enForm).toContain("Unsubscribe from all channels");
    expect(enForm).not.toMatch(/[֐-׿]/);
    const heForm = renderToStaticMarkup(createElement(PreferencesForm, { token: TOKEN, channels: ROWS }));
    expect(heForm).toContain("הודעות שיווקיות באימייל");
    expect(heForm).toContain("שמירה");
    expect(heForm).toBe(renderToStaticMarkup(createElement(PreferencesForm, { token: TOKEN, channels: ROWS, locale: "he" })));

    const enConfirm = renderToStaticMarkup(createElement(UnsubscribeConfirm, { token: TOKEN, channel: "sms", full: true, locale: "en" }));
    expect(enConfirm).toContain("Stop getting marketing messages from us by SMS?");
    expect(enConfirm).toContain("Yes, unsubscribe me");
    // the link to the preferences page keeps the page's language
    expect(enConfirm).toContain(`/f/prefs/${TOKEN}?lang=en`);
    expect(enConfirm).not.toMatch(/[֐-׿]/);
    const heConfirm = renderToStaticMarkup(createElement(UnsubscribeConfirm, { token: TOKEN, channel: "sms", full: true }));
    expect(heConfirm).toContain("כן, להסיר אותי");
    expect(heConfirm).toContain(`href="/f/prefs/${TOKEN}"`);
  });
});
