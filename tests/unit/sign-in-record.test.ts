import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// TRU-05 (owner (604) ב): every place a session is made counts one sign-in, after the answer, through one helper.
const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("sign-ins are counted on every sign-in path", () => {
  it("the password sign-in, a sign-up that signs in at once, and the email link / Google callback call the helper", () => {
    const actions = read("src/features/auth/actions.ts");
    // password sign-in, a sign-up that signs in at once, and the action the accepted two-step code calls
    expect(actions.match(/recordSignInLater\(\)/g)?.length).toBe(3);
    // the password step is counted only after the "second step owed" redirect
    const signIn = actions.indexOf("recordSignInLater()");
    expect(signIn).toBeGreaterThan(actions.indexOf("if (await owesSecondStep())"));
    expect(signIn).toBeGreaterThan(actions.indexOf('recordLoginOutcome(parsed.data.email, "success"'));
    const callback = read("src/app/auth/callback/route.ts");
    expect(callback).toContain("recordSignInLater(supabase)");
    expect(callback.indexOf("recordSignInLater(supabase)")).toBeGreaterThan(callback.indexOf("if (owesCode)"));
    // /login/mfa counts the accepted code of an existing authenticator only
    expect(read("src/app/(auth)/login/mfa/page.tsx")).toContain("<MfaGate next={next} countsSignIn />");
    const gate = read("src/features/auth/components/mfa-gate.tsx");
    expect(gate).toContain('if (countsSignIn && step.kind === "verify") void countSignInAfterCodeAction()');
    expect(gate.indexOf("countSignInAfterCodeAction()")).toBeGreaterThan(gate.indexOf("if (verifyError)"));
  });

  it("the helper never waits and never throws", () => {
    const helper = read("src/features/account/sign-in-record-server.ts");
    expect(helper).toContain('import { after } from "next/server"');
    expect(helper).toContain('rpc("record_sign_in")');
    expect(helper).not.toMatch(/console\./);
    expect(helper).toMatch(/export function recordSignInLater\(/);
  });
});
