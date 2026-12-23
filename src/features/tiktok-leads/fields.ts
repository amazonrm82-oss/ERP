import type { TiktokLead } from "./provider/types";

/**
 * CAP-13: a TikTok lead into what public.tiktok_lead_finish takes: the intake's own fields, every other answer as a
 * "question: answer" line of the message, and the campaign and ad names. The database trims and cuts every value again.
 */
export type FinishLead = {
  full_name: string | null;
  phone: string | null;
  email: string | null;
  company_name: string | null;
  message: string | null;
  campaign: string | null;
  ad: string | null;
};

const CONTROL = /[\u0000-\u001f\u007f]/g;
const clean = (value: string, max: number) => value.replace(CONTROL, " ").trim().slice(0, max).trim();

const KNOWN: Record<string, "full_name" | "email" | "phone" | "company_name" | "first" | "last"> = {
  name: "full_name",
  full_name: "full_name",
  first_name: "first",
  last_name: "last",
  email: "email",
  phone: "phone",
  phone_number: "phone",
  company_name: "company_name",
  company: "company_name",
};

export function finishLeadFrom(lead: TiktokLead): FinishLead {
  const out: FinishLead = { full_name: null, phone: null, email: null, company_name: null, message: null, campaign: null, ad: null };
  let first: string | null = null;
  let last: string | null = null;
  const lines: string[] = [];
  for (const field of Array.isArray(lead.fields) ? lead.fields.slice(0, 100) : []) {
    if (typeof field?.name !== "string" || typeof field.value !== "string") continue;
    const name = clean(field.name, 100);
    const value = clean(field.value, 1000);
    if (name === "" || value === "") continue;
    const key = KNOWN[name.toLowerCase()];
    if (key === "first") first = first ?? value.slice(0, 100);
    else if (key === "last") last = last ?? value.slice(0, 100);
    else if (key === "email") out.email = out.email ?? value.slice(0, 254).toLowerCase();
    else if (key === "phone") out.phone = out.phone ?? value.slice(0, 40);
    else if (key === "full_name" || key === "company_name") out[key] = out[key] ?? value.slice(0, 200);
    else lines.push(`${name}: ${value}`);
  }
  if (out.full_name === null && (first || last)) out.full_name = [first, last].filter(Boolean).join(" ");
  const message = lines.join("\n").slice(0, 5000).trim();
  out.message = message === "" ? null : message;
  const campaign = typeof lead.campaign_name === "string" ? clean(lead.campaign_name, 200) : "";
  const ad = typeof lead.ad_name === "string" ? clean(lead.ad_name, 200) : "";
  out.campaign = campaign === "" ? null : campaign;
  out.ad = ad === "" ? null : ad;
  return out;
}
