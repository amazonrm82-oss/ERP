/**
 * CAP-13 (owner (818) א): what a Google Ads lead form webhook carries, read only into the fields public.google_lead_submit
 * takes. Google posts the whole lead in the body together with the advertiser's `google_key`; the key is handed back
 * separately (never into the lead) for the route's timing-safe check, and the database cuts and trims every value again.
 *
 * Body (Google Ads, "Lead form webhook", api_version 1.0): {lead_id, api_version, form_id, campaign_id, adgroup_id,
 * creative_id, gcl_id, google_key, is_test, user_column_data: [{column_id, column_name, string_value}]}. Ids may come as
 * numbers or strings. VERIFY AGAINST GOOGLE: the field names follow Google's published sample payload.
 */

export type GoogleLead = {
  lead_id: string | null;
  is_test: boolean;
  full_name: string | null;
  phone: string | null;
  email: string | null;
  company_name: string | null;
  message: string | null;
  campaign_id: string | null;
  adgroup_id: string | null;
  creative_id: string | null;
  gclid: string | null;
};

export type GoogleWebhook = { googleKey: string | null; lead: GoogleLead };

const CONTROL = /[\u0000-\u001f\u007f]/g;
const clean = (value: string, max: number) => value.replace(CONTROL, " ").trim().slice(0, max).trim();
const LEAD_ID = /^[A-Za-z0-9_.-]{1,200}$/;
const NUMERIC_ID = /^[0-9]{1,40}$/;
const CLICK_ID = /^[A-Za-z0-9._~-]{1,500}$/;

const idText = (value: unknown, pattern: RegExp): string | null => {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" ? value.trim() : null;
  return text !== null && pattern.test(text) ? text : null;
};

const KNOWN: Record<string, "full_name" | "email" | "phone" | "company_name" | "first" | "last"> = {
  FULL_NAME: "full_name",
  FIRST_NAME: "first",
  LAST_NAME: "last",
  EMAIL: "email",
  WORK_EMAIL: "email",
  PHONE_NUMBER: "phone",
  WORK_PHONE: "phone",
  COMPANY_NAME: "company_name",
};

/** The lead and the key of a parsed body, or null when it is not a Google lead form webhook. */
export function googleWebhook(body: unknown): GoogleWebhook | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const root = body as Record<string, unknown>;
  const googleKey = typeof root.google_key === "string" && root.google_key.length > 0 && root.google_key.length <= 500 ? root.google_key : null;
  const lead: GoogleLead = {
    lead_id: idText(root.lead_id, LEAD_ID),
    is_test: root.is_test === true,
    full_name: null,
    phone: null,
    email: null,
    company_name: null,
    message: null,
    campaign_id: idText(root.campaign_id, NUMERIC_ID),
    adgroup_id: idText(root.adgroup_id, NUMERIC_ID),
    creative_id: idText(root.creative_id, NUMERIC_ID),
    gclid: idText(root.gcl_id, CLICK_ID),
  };
  let first: string | null = null;
  let last: string | null = null;
  const lines: string[] = [];
  const columns = Array.isArray(root.user_column_data) ? root.user_column_data.slice(0, 100) : [];
  for (const column of columns) {
    if (typeof column !== "object" || column === null) continue;
    const { column_id: id, column_name: name, string_value: raw } = column as Record<string, unknown>;
    if (typeof raw !== "string") continue;
    const value = clean(raw, 1000);
    if (value === "") continue;
    const known = typeof id === "string" ? KNOWN[id.toUpperCase()] : undefined;
    if (known === "first") first = first ?? value.slice(0, 100);
    else if (known === "last") last = last ?? value.slice(0, 100);
    else if (known === "email") lead.email = lead.email ?? value.slice(0, 254).toLowerCase();
    else if (known === "phone") lead.phone = lead.phone ?? value.slice(0, 40);
    else if (known === "full_name" || known === "company_name") lead[known] = lead[known] ?? value.slice(0, 200);
    else {
      const label = clean(typeof name === "string" && name.trim() !== "" ? name : typeof id === "string" ? id : "", 100);
      if (label !== "") lines.push(`${label}: ${value}`);
    }
  }
  if (lead.full_name === null && (first || last)) lead.full_name = [first, last].filter(Boolean).join(" ");
  const message = lines.join("\n").slice(0, 5000).trim();
  lead.message = message === "" ? null : message;
  return { googleKey, lead };
}
