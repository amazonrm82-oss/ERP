import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { canReadCampaigns, canWriteCampaigns } from "@/features/campaigns/model";
import { customRoleScope, customRoleScopesProblem, deniableKeys, scopeOptions, scopesFromForm } from "@/features/custom-roles/matrix";

const MIGRATIONS = path.join(__dirname, "../../supabase/migrations");

const fixture = JSON.parse(readFileSync(path.join(__dirname, "fixtures/custom-role-scopes.json"), "utf8")) as {
  scopes: unknown;
  ok: boolean;
}[];

describe("PRM-03 custom role matrix", () => {
  it.each(fixture.map((c) => [JSON.stringify(c.scopes), c] as const))("%s", (_name, c) => {
    expect(customRoleScopesProblem(c.scopes) === null).toBe(c.ok);
  });

  it("an action not set is 'all', and create false is 'none'", () => {
    expect(customRoleScope({}, "lead", "view")).toBe("all");
    expect(customRoleScope({ lead: { view: "own" } }, "lead", "view")).toBe("own");
    expect(customRoleScope({ lead: { create: false } }, "lead", "create")).toBe("none");
    expect(customRoleScope({ lead: { create: true } }, "lead", "create")).toBe("all");
  });

  it("offers only choices that narrow the base role", () => {
    expect(scopeOptions("viewer", "edit")).toEqual(["none"]);
    expect(scopeOptions("member", "edit")).toEqual(["none", "own"]);
    expect(scopeOptions("member", "delete")).toEqual(["none"]);
    expect(scopeOptions("manager", "reassign")).toContain("team");
  });

  it("reads the form, refusing a choice the base role does not offer", () => {
    const form = new FormData();
    form.set("scope:lead:view", "own");
    form.set("scope:lead:edit", "own");
    for (const o of ["lead", "contact", "company", "deal", "task"]) form.set(`create:${o}`, "on");
    expect(scopesFromForm("member", form)).toEqual({ lead: { view: "own", edit: "own" } });
    form.set("scope:lead:edit", "team");
    expect(scopesFromForm("member", form)).toBeNull();
    form.set("scope:lead:edit", "all");
    form.delete("create:deal");
    expect(scopesFromForm("member", form)).toEqual({ lead: { view: "own" }, deal: { create: false } });
  });

  it("an admin-based role denies only the keys every path asks, and only a non-admin role denies mass_send (owner (1032) א)", () => {
    const built = ["export", "import", "edit_catalog", "manage_automations", "view_costs", "documents", "record_payments", "mass_send"];
    expect(deniableKeys("admin", built)).toEqual(["export", "import", "edit_catalog", "manage_automations", "view_costs"]);
    expect(deniableKeys("member", built)).toContain("mass_send");
    expect(deniableKeys("manager", built)).toContain("mass_send");
    expect(deniableKeys("admin", built)).not.toContain("mass_send");
  });

  it("the campaign screens mirror a custom role that denies mass_send (= app.role_denies, never an owner)", () => {
    expect(canReadCampaigns("manager")).toBe(true);
    expect(canReadCampaigns("manager", [], ["mass_send"])).toBe(false);
    expect(canReadCampaigns("member", ["mass_send"], ["mass_send"])).toBe(false);
    expect(canWriteCampaigns("manager", true, [], ["mass_send"])).toBe(false);
    expect(canReadCampaigns("manager", [], ["export"])).toBe(true);
    expect(canReadCampaigns("owner", [], ["mass_send"])).toBe(true);
  });

  it("the denied keys are the PRM-01 keys, as in the latest app.custom_role_denied_ok (mass_send since owner (1032) א)", () => {
    const sql = readFileSync(path.join(MIGRATIONS, readdirSync(MIGRATIONS).find((f) => f.endsWith("_custom_role_deny_mass_send.sql")) ?? "missing.sql"), "utf8");
    for (const key of ["issue_documents", "issue_credits", "record_payments", "view_costs", "export", "import", "edit_catalog", "mass_send", "manage_automations", "documents"]) {
      expect(sql).toContain(`'${key}'`);
    }
  });
});
