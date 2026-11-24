import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { describeDevice, deviceLabel, DEVICE_SIGN_OUT_TEXTS, UNKNOWN_DEVICE } from "@/features/account/devices";

// USR-13: the device names the server stores (021372 app.account_session_label_ok) and the sign-out answers.

const migration = readFileSync(join(process.cwd(), "supabase/migrations/20261006021372_connected_devices.sql"), "utf8");
const pattern = migration.match(/p_label ~ '([^']+)'/)?.[1];

const AGENTS: Record<string, string> = {
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36": "Chrome ב-Windows",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0": "Edge ב-Windows",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1": "Safari ב-iPhone",
  "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1": "Chrome ב-iPad",
  "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0 Mobile Safari/537.36": "Samsung Internet ב-Android",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:131.0) Gecko/20100101 Firefox/131.0": "Firefox ב-Mac",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/114.0": "Opera ב-Linux",
};

describe("USR-13 device names", () => {
  it("names the common browsers and systems", () => {
    for (const [ua, name] of Object.entries(AGENTS)) expect(deviceLabel(ua), ua).toBe(name);
  });

  it("says nothing for our own server's name, an empty or an unknown User-Agent", () => {
    for (const ua of ["mexuz-server", "", null, undefined, "curl/8.0"]) expect(deviceLabel(ua)).toBeNull();
    expect(describeDevice(null, "mexuz-server")).toBe(UNKNOWN_DEVICE);
    expect(describeDevice("Chrome ב-Windows", "mexuz-server")).toBe("Chrome ב-Windows");
  });

  it("every name it can make passes the database's rule", () => {
    expect(pattern).toBeTruthy();
    const rule = new RegExp(pattern as string);
    for (const ua of Object.keys(AGENTS)) {
      const name = deviceLabel(ua) as string;
      expect(rule.test(name), name).toBe(true);
      expect(name.trim()).toBe(name);
    }
    for (const name of ["דפדפן ב-ChromeOS", "Samsung Internet ב-Android"]) expect(rule.test(name)).toBe(true);
    expect(rule.test("<b>")).toBe(false);
  });

  it("has a Hebrew answer for every refusal of account_session_sign_out", () => {
    const reasons = [...migration.matchAll(/'reason', '([a-z_]+)'/g)].map((m) => m[1]);
    expect(new Set(reasons)).toEqual(new Set(["not_found", "current", "no_session", "not_available", "rate"]));
    for (const reason of reasons) expect(DEVICE_SIGN_OUT_TEXTS[reason as keyof typeof DEVICE_SIGN_OUT_TEXTS]).toBeTruthy();
  });
});
