/**
 * CAP-13: what the TikTok Lead Generation webhook carries, read after the signature passed. Only ids are kept: the
 * advertiser id and the lead ids; the lead's answers are fetched with the advertiser's token later (owner (818) א).
 * Accepted shapes (VERIFY AGAINST TIKTOK): one event `{advertiser_id, lead_id}` or `{advertiser_id, leads: [{lead_id}]}`,
 * or `{events: [...]}` of those. At most MAX_LEADS leads a request.
 */

export const MAX_LEADS = 100;

export type AdvertiserLeads = { advertiserId: string; leads: { id: string }[] };

const ID = /^[0-9]{1,40}$/;
const idOf = (value: unknown): string | null => {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" ? value : null;
  return text !== null && ID.test(text) ? text : null;
};

/** The advertiser groups of a parsed body, or null when it is not a lead webhook or holds more than MAX_LEADS leads. */
export function tiktokLeadWebhook(body: unknown): AdvertiserLeads[] | null {
  if (typeof body !== "object" || body === null) return null;
  const root = body as { events?: unknown };
  const events: unknown[] = Array.isArray(root.events) ? root.events : [body];
  const groups = new Map<string, Set<string>>();
  let total = 0;
  for (const event of events) {
    if (typeof event !== "object" || event === null) continue;
    const e = event as { advertiser_id?: unknown; lead_id?: unknown; leads?: unknown };
    const advertiser = idOf(e.advertiser_id);
    if (!advertiser) continue;
    const ids = [idOf(e.lead_id), ...(Array.isArray(e.leads) ? e.leads.map((l) => (typeof l === "object" && l !== null ? idOf((l as { lead_id?: unknown }).lead_id) : null)) : [])];
    const set = groups.get(advertiser) ?? new Set<string>();
    for (const id of ids) {
      if (!id || set.has(id)) continue;
      total += 1;
      if (total > MAX_LEADS) return null;
      set.add(id);
    }
    groups.set(advertiser, set);
  }
  return [...groups.entries()].filter(([, set]) => set.size > 0).map(([advertiserId, set]) => ({ advertiserId, leads: [...set].map((id) => ({ id })) }));
}
