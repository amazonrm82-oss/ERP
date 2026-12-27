import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { BLOCKLIST_REASONS } from "@/features/consent-blocklist/model";
import { isReportPeriod, parseConsentAlerts, parseConsentReport, rateText, reportRange, UNSUBSCRIBE_REASONS } from "@/features/consent-report/model";

// CNS-11: the report's and the alert's shapes as the screens read them, and the closed lists kept in step with the migration.

const migration = () => readFileSync(join(process.cwd(), "supabase/migrations/20261006021704_consent_report_sending_hold.sql"), "utf8");

describe("CNS-11 consent report", () => {
  it("reads the report, and {allowed:false} as nothing", () => {
    expect(parseConsentReport({ allowed: false })).toBeNull();
    const report = parseConsentReport({
      allowed: true,
      from: "2026-11-27",
      to: "2026-12-26",
      consents: [{ channel: "email", state: "granted", source: "form", count: 3 }],
      blocklist: [{ channel: "email", reason: "unsubscribe_link", count: 2 }],
      channels: [{ channel: "email", sent: 100, unsubscribes: 2, complaints: 0, unsubscribe_rate: 2 }],
      totals: { sent: 100, unsubscribes: 2, complaints: 0, unsubscribe_rate: 2, complaint_rate: 0 },
    });
    expect(report?.totals.unsubscribe_rate).toBe(2);
    expect(() => parseConsentReport({ allowed: true })).toThrow();
  });

  it("reads the platform's alert", () => {
    const alerts = parseConsentAlerts({
      days: 30,
      thresholds: { min_sent: 100, unsubscribe_rate: 2, complaint_rate: 0.1, min_complaints: 3 },
      businesses: [{ organization_id: "x", name: "עסק", sent: 120, unsubscribes: 5, complaints: 1, unsubscribe_rate: 4.17, complaint_rate: 0.83, held: false }],
    });
    expect(alerts.businesses[0].name).toBe("עסק");
  });

  it("periods end today in the business's zone, 30 / 90 / 365 days", () => {
    expect(reportRange("2026-12-26", 30)).toEqual({ from: "2026-11-27", to: "2026-12-26" });
    expect(reportRange("2026-03-01", 1)).toEqual({ from: "2026-03-01", to: "2026-03-01" });
    expect(isReportPeriod(90)).toBe(true);
    expect(isReportPeriod(7)).toBe(false);
    expect(rateText(null)).toBe("—");
    expect(rateText(2.5)).toBe("2.5%");
  });

  it("the customer-made reasons are blocklist reasons and the migration counts exactly them", () => {
    for (const reason of UNSUBSCRIBE_REASONS) expect(BLOCKLIST_REASONS).toContain(reason);
    const sql = migration();
    expect(sql.match(/b\.reason in \('unsubscribe_link', 'sms_reply', 'whatsapp_reply'\)/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it("the report is security invoker and the hold changes only through the platform owner's function", () => {
    const sql = migration();
    const report = sql.slice(sql.indexOf("create or replace function public.report_consents"));
    expect(report.slice(0, report.indexOf("as $$"))).not.toMatch(/security definer/);
    const hold = sql.slice(sql.indexOf("create or replace function public.platform_set_sending_hold"));
    expect(hold).toMatch(/app\.require_platform\(array\[\]::text\[\]\)/);
    // owner (950) ב: the latest body lets support place and release the hold too (never finance or readonly)
    const latest = readFileSync(join(process.cwd(), "supabase/migrations/20261006021763_sending_hold_support.sql"), "utf8");
    expect(latest).toMatch(/app\.require_platform\(array\['support'\]\)/);
    expect(latest).not.toMatch(/'finance'|'readonly'/);
  });
});
