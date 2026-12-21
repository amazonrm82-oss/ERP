import { describe, expect, it } from "vitest";
import { authErrorMessage, PASSWORD_LEAKED } from "@/lib/errors";

// Owner (813) א: a password Supabase found in a leak gets its own Hebrew line.
describe("authErrorMessage for a leaked password", () => {
  it("answers the leaked line when the reasons hold pwned", () => {
    expect(authErrorMessage({ code: "weak_password", message: "x", reasons: ["pwned"] })).toBe(PASSWORD_LEAKED);
    expect(authErrorMessage({ code: "weak_password", message: "x", reasons: ["length", "pwned"] })).toBe(PASSWORD_LEAKED);
  });
  it("keeps the general weak line otherwise", () => {
    const weak = authErrorMessage({ code: "weak_password", message: "x", reasons: ["length"] });
    expect(weak).not.toBe(PASSWORD_LEAKED);
    expect(authErrorMessage({ code: "weak_password", message: "x" })).toBe(weak);
  });
});
