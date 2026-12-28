import type { MembershipRole } from "@/lib/database.types";

// PRM-03: the matrix of a custom role (object, action, scope). Mirrors app.custom_role_scopes_ok and app.custom_role_scope
// (migration custom_roles); tests/unit/custom-roles.test.ts and tests/db/443-custom-roles.test.ts run the same fixture
// (tests/unit/fixtures/custom-role-scopes.json) against both. A custom role only NARROWS the built-in role it is cloned from
// (owner (588) א): "all" means "what the built-in role allows", never more.

export const ROLE_OBJECTS = ["lead", "contact", "company", "deal", "task"] as const;
export type RoleObject = (typeof ROLE_OBJECTS)[number];

export const VIEW_SCOPES = ["none", "own", "team", "team_sub", "all"] as const;
export const WRITE_SCOPES = ["none", "own", "team", "all"] as const;
export type ViewScope = (typeof VIEW_SCOPES)[number];
export type WriteScope = (typeof WRITE_SCOPES)[number];

export const SCOPED_ACTIONS = ["view", "edit", "delete", "reassign"] as const;
export type ScopedAction = (typeof SCOPED_ACTIONS)[number];

export type ObjectScopes = { view?: ViewScope; edit?: WriteScope; delete?: WriteScope; reassign?: WriteScope; create?: boolean };
export type RoleScopes = Partial<Record<RoleObject, ObjectScopes>>;

/** The base roles a custom role may be cloned from (never the owner, who is never narrowed). */
export const BASE_ROLES = ["admin", "manager", "member", "viewer"] as const satisfies readonly MembershipRole[];
export type BaseRole = (typeof BASE_ROLES)[number];

export const OBJECT_LABELS: Record<RoleObject, string> = {
  lead: "לידים",
  contact: "אנשי קשר",
  company: "חברות",
  deal: "עסקאות",
  task: "משימות",
};

export const ACTION_LABELS: Record<ScopedAction | "create", string> = {
  view: "צפייה",
  create: "יצירה",
  edit: "עריכה",
  delete: "מחיקה",
  reassign: "העברה לאחראי אחר",
};

export const SCOPE_LABELS: Record<ViewScope, string> = {
  none: "אין",
  own: "שלי",
  team: "הצוות שלי",
  team_sub: "הצוות ותתי-צוותים",
  all: "כמו בתפקיד המקורי",
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** null when the matrix is valid (= app.custom_role_scopes_ok), else a short code. */
export function customRoleScopesProblem(scopes: unknown): string | null {
  if (!isObject(scopes)) return "shape";
  for (const [object, actions] of Object.entries(scopes)) {
    if (!(ROLE_OBJECTS as readonly string[]).includes(object)) return "object";
    if (!isObject(actions)) return "shape";
    for (const [action, value] of Object.entries(actions)) {
      if (action === "view") {
        if (!(VIEW_SCOPES as readonly unknown[]).includes(value)) return "scope";
      } else if (action === "edit" || action === "delete" || action === "reassign") {
        if (!(WRITE_SCOPES as readonly unknown[]).includes(value)) return "scope";
      } else if (action === "create") {
        if (typeof value !== "boolean") return "scope";
      } else {
        return "action";
      }
    }
  }
  return null;
}

/** The scope of one object and action (= app.custom_role_scope): 'all' when not set; create false = 'none'. */
export function customRoleScope(scopes: RoleScopes, object: RoleObject, action: ScopedAction | "create"): ViewScope {
  const entry = scopes[object];
  if (action === "create") return entry?.create === false ? "none" : "all";
  return entry?.[action] ?? "all";
}

/**
 * The choices the screen offers for a base role: a choice that would not narrow what the built-in role already allows is
 * left out (a member edits only their own records, a viewer writes nothing). The database accepts any value: the custom
 * role is always ANDed with the built-in one.
 */
export function scopeOptions(base: BaseRole, action: ScopedAction): readonly ViewScope[] {
  if (action === "view") return VIEW_SCOPES;
  if (base === "viewer") return ["none"];
  if (base === "member") return action === "edit" ? ["none", "own"] : ["none"];
  return WRITE_SCOPES;
}

/**
 * The keys a role may deny (= app.custom_role_denied_ok and app.custom_roles_guard): an admin-based role only the keys
 * every path asks (review M3). Since owner (1032) א a manager-, member- or viewer-based role may deny 'mass_send'; an
 * admin-based role never does (owners and admins approve campaigns by role).
 */
export const ADMIN_DENIABLE_KEYS = ["export", "import", "edit_catalog", "manage_automations", "view_costs"] as const;
export function deniableKeys(base: BaseRole, built: readonly string[]): string[] {
  return base === "admin" ? built.filter((key) => (ADMIN_DENIABLE_KEYS as readonly string[]).includes(key)) : [...built];
}

/** An admin-based role narrows only the system keys: owners and admins see every record by many other rules. */
export function hasRecordScopes(base: BaseRole): boolean {
  return base !== "admin";
}

export function canCreateOption(base: BaseRole): boolean {
  return base !== "viewer";
}

/** The matrix as the form sends it: `scope:<object>:<action>` selects and `create:<object>` boxes. */
export function scopesFromForm(base: BaseRole, formData: FormData): RoleScopes | null {
  const scopes: RoleScopes = {};
  // an admin-based role narrows only the system keys (app.custom_roles_guard, hint custom_role:admin_scopes)
  if (!hasRecordScopes(base)) return scopes;
  for (const object of ROLE_OBJECTS) {
    const entry: ObjectScopes = {};
    for (const action of SCOPED_ACTIONS) {
      const raw = formData.get(`scope:${object}:${action}`);
      const value = typeof raw === "string" && raw !== "" ? raw : "all";
      const allowed = scopeOptions(base, action);
      const picked = value === "all" ? "all" : allowed.includes(value as ViewScope) ? value : null;
      if (picked === null) return null;
      if (picked !== "all") (entry as Record<string, unknown>)[action] = picked;
    }
    if (canCreateOption(base) && formData.get(`create:${object}`) !== "on") entry.create = false;
    if (Object.keys(entry).length > 0) scopes[object] = entry;
  }
  return customRoleScopesProblem(scopes) === null ? scopes : null;
}

export function asRoleScopes(value: unknown): RoleScopes {
  return customRoleScopesProblem(value) === null ? (value as RoleScopes) : {};
}

export const CUSTOM_ROLE_NAME_MAX = 60;

export function cleanRoleName(raw: FormDataEntryValue | null): { ok: true; value: string } | { ok: false; message: string } {
  const value = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (value === "") return { ok: false, message: "כתבו שם לתפקיד." };
  if (value.length > CUSTOM_ROLE_NAME_MAX) return { ok: false, message: `עד ${CUSTOM_ROLE_NAME_MAX} תווים.` };
  return { ok: true, value };
}
