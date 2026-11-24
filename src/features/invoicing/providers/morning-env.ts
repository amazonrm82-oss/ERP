// DOC-06 (owner, 23 November 2026): which Morning (Green Invoice) environment this deployment talks to. Sandbox first: the
// production API is refused until the owner decides (an explicit future switch), and the old token endpoint and the old
// www.greeninvoice.co.il/api host are never used. Pure: env in, a base URL or a refusal code out.

type Env = Record<string, string | undefined>;

export const MORNING_SANDBOX_BASE = "https://sandbox.d.greeninvoice.co.il/api/v1";
/** Named only so it can be refused by name; never called while MORNING_PRODUCTION_ALLOWED is false. */
export const MORNING_PRODUCTION_BASE = "https://api.greeninvoice.co.il/api/v1";
/**
 * OAuth 2.0 token endpoints (developers.morning.co/api, owner 24 November 2026): on their own domain, not the API's host.
 * The API itself stays on MORNING_SANDBOX_BASE / MORNING_PRODUCTION_BASE.
 */
export const MORNING_SANDBOX_TOKEN_URL = "https://api.sandbox.morning.dev/idp/v1/oauth/token";
export const MORNING_PRODUCTION_TOKEN_URL = "https://api.morning.co/idp/v1/oauth/token";
/** The owner's decision of 23 November 2026: sandbox only. Turning production on is a code change with its own review. */
export const MORNING_PRODUCTION_ALLOWED = false;

export type MorningEnvironment = "sandbox" | "production";
export type MorningBase =
  | { ok: true; environment: MorningEnvironment; base: string }
  | { ok: false; code: "production_refused" | "environment_unknown" | "base_refused" };

const trimSlash = (value: string) => value.replace(/\/+$/, "");

/**
 * MORNING_ENVIRONMENT = sandbox (default, also when unset or empty) | production (refused for now). MORNING_API_BASE, when set,
 * must equal the chosen environment's base exactly (a trailing slash aside): any other host is refused, so a typo or an old
 * address (www.greeninvoice.co.il/api, /account/token) never receives a business's key.
 */
export function morningBase(env: Env = process.env): MorningBase {
  const environment = (env.MORNING_ENVIRONMENT?.trim() ?? "").toLowerCase() || "sandbox";
  if (environment !== "sandbox" && environment !== "production") return { ok: false, code: "environment_unknown" };
  if (environment === "production" && !MORNING_PRODUCTION_ALLOWED) return { ok: false, code: "production_refused" };
  const expected = environment === "production" ? MORNING_PRODUCTION_BASE : MORNING_SANDBOX_BASE;
  const given = env.MORNING_API_BASE?.trim() ?? "";
  if (given !== "" && trimSlash(given) !== expected) return { ok: false, code: "base_refused" };
  return { ok: true, environment, base: expected };
}
