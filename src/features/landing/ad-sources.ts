/**
 * 1052 (owner): the lead-ad platforms the landing page names (CAP-11 Meta, CAP-13 Google and TikTok), each marked "בקרוב"
 * by its own readiness from provider-readiness.ts (booleans only, judged on the server). Pure, so it is unit-tested.
 */
export type AdSourcesReady = { meta: boolean; google: boolean; tiktok: boolean };

export type AdSource = { key: keyof AdSourcesReady; name: string; ready: boolean };

export function adSources(ready: AdSourcesReady): AdSource[] {
  return [
    { key: "meta", name: "פייסבוק ואינסטגרם", ready: ready.meta },
    { key: "google", name: "Google", ready: ready.google },
    { key: "tiktok", name: "TikTok", ready: ready.tiktok },
  ];
}

/** "א", "א ו-ב", "א, ב ו-ג" (a Latin name after ו takes a hyphen). */
export function hebrewList(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  const last = items[items.length - 1];
  const and = /^[A-Za-z]/.test(last) ? "ו-" : "ו";
  return `${items.slice(0, -1).join(", ")} ${and}${last}`;
}

/** The steps' sentence about lead sources: what works now, then "ובקרוב" for the platforms whose provider is not ready. */
export function leadSourcesSentence(ready: AdSourcesReady): string {
  const sources = adSources(ready);
  const now = ["טופס לאתר", "קוד QR", "כרטיס ביקור דיגיטלי", "דף קביעת תור", ...sources.filter((s) => s.ready).map((s) => `טופסי לידים מ${s.key === "meta" ? "" : "-"}${s.name}`)];
  const soon = sources.filter((s) => !s.ready).map((s) => s.name);
  return soon.length === 0 ? `${hebrewList(now)}.` : `${now.join(", ")}, ובקרוב ${hebrewList(soon)}.`;
}

/** The names of the platforms whose provider is not ready yet ("בקרוב"), in the page's order. */
export function adSourcesSoon(ready: AdSourcesReady): string[] {
  return adSources(ready)
    .filter((s) => !s.ready)
    .map((s) => s.name);
}

/** The flow diagram's node: a sub line on the computer, a second line on the phone ("" = none). */
export function adSourceNode(ready: AdSourcesReady): { sub: string; phoneSub: string } {
  const sources = adSources(ready);
  const soon = sources.filter((s) => !s.ready);
  if (soon.length === 0) return { sub: "טופסי לידים", phoneSub: "" };
  if (soon.length === sources.length) return { sub: "טופסי לידים, בקרוב", phoneSub: "בקרוב" };
  return { sub: `בקרוב: ${hebrewList(soon.map((s) => s.name))}`, phoneSub: "חלקן בקרוב" };
}
