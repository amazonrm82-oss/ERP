import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * CAP-13 (owner (818) א): the Google Ads webhook key. Our server makes it (32 random bytes, base64url), it is stored only
 * encrypted (INT-02) and shown once to the owner or admin to paste into Google Ads. The check compares hashes of both
 * sides timing-safe, so neither the key nor its length is told; an empty side never matches.
 */
export function newGoogleKey(): string {
  return randomBytes(32).toString("base64url");
}

export function googleKeyMatches(given: string | null | undefined, expected: string | null | undefined): boolean {
  const a = given ?? "";
  const b = expected ?? "";
  if (a === "" || b === "") return false;
  return timingSafeEqual(createHash("sha256").update(a, "utf8").digest(), createHash("sha256").update(b, "utf8").digest());
}

/** A hook id as our database makes it (32 hex). */
export const HOOK = /^[0-9a-f]{32}$/;
