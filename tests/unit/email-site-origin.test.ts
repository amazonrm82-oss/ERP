import { describe, expect, it } from "vitest";

import { emailSiteOriginOk } from "@/lib/email-site-origin";

// RVW-145: an email sender's site origin follows the database composers' rule (app.email_compose_core, 021275).
describe("emailSiteOriginOk", () => {
  it("takes https with a plain host and an optional port", () => {
    for (const o of ["https://mexuzsystem.com", "https://erp-3yft.vercel.app", "https://example.co.il:8443"]) expect(emailSiteOriginOk(o)).toBe(true);
  });
  it("takes http only for this machine", () => {
    for (const o of ["http://localhost", "http://localhost:3000", "http://127.0.0.1:54321"]) expect(emailSiteOriginOk(o)).toBe(true);
    for (const o of ["http://mexuzsystem.com", "http://localhost.evil.com", "http://127.0.0.2", "http://10.0.0.1:3000"]) expect(emailSiteOriginOk(o)).toBe(false);
  });
  it("refuses a path, a slash, a query, credentials, upper case, spaces or another scheme", () => {
    for (const o of ["", "https://mexuzsystem.com/", "https://mexuzsystem.com/app", "https://a.com?x=1", "https://u:p@a.com", "https://Mexuz.com", "https://a .com", "ftp://a.com", "https://a.com:123456"]) {
      expect(emailSiteOriginOk(o)).toBe(false);
    }
  });
});
