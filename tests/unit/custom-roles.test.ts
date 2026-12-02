import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { customRoleScope, customRoleScopesProblem, scopeOptions, scopesFromForm } from "@/features/custom-roles/matrix";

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

  it("the denied keys are the PRM-01 keys, as in the migration", () => {
    const sql = readFileSync(path.join(__dirname, "../../supabase/migrations/20261006021440_custom_roles.sql"), "utf8");
    for (const key of ["issue_documents", "issue_credits", "record_payments", "view_costs", "export", "import", "edit_catalog", "mass_send", "manage_automations", "documents"]) {
      expect(sql).toContain(`'${key}'`);
    }
  });
});
