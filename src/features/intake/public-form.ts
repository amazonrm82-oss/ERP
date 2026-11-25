import "server-only";

import { isHexColor } from "@/features/branding/color";
import { builtWithVisible } from "@/features/built-with/visibility";
import { isLogoPath } from "@/features/branding/logo";
import { isFieldType } from "@/features/custom-fields/types";
import type { Json } from "@/lib/database.types";
import { must } from "@/lib/db-read";
import { clientIp, keyedIpHash } from "@/lib/keyed-ip-hash";
import { createServiceClient } from "@/lib/supabase/service";

import { callbackOfferFrom, type CallbackOffer } from "./callback";
import { marketingConsentFrom, type MarketingConsentOffer } from "./marketing-consent";
import { FORM_EXCLUDED_TYPES, INTAKE_FIELD_LABELS, isIntakeField, parseFieldsConfig } from "./fields";
import { formProductsFrom, type FormProduct } from "./product";
import { noticeContactFrom, type PublicNoticeContact } from "@/features/privacy-center/wordings";
import type { PublicField } from "./public-validate";
import { whatsappChatUrl } from "./whatsapp";
import { floodCaptchaSiteKey, type FloodCaptcha } from "./flood-captcha-server";

export type PublicForm = {
  title: string;
  intro: string | null;
  submitLabel: string;
  fields: PublicField[];
  // FLD-04: the business's logo (object name in the public bucket) and main colour, or null
  brand: { logoPath: string | null; color: string | null };
  // CAP-05: the thank-you state's WhatsApp chat link (wa.me), or null for no button
  thanks: { whatsappUrl: string | null };
  // SPD-05: the form asks when to call back: what it offers now (database rules), or null when it does not ask
  callback: CallbackOffer | null;
  // FLD-04: show the "נבנה ב-Mexuz" line (false unless the database says true)
  builtWith: boolean;
  // CON-10: ask how the person likes to be contacted (the four channels)
  channelChoice: boolean;
  // CAP-08: ask the person's preferred language
  localeChoice: boolean;
  // LEAD-04 / CAP-08: the products the form offers (id and name), or null when it does not ask
  products: FormProduct[] | null;
  // CAP-07 / CNS-04: the unticked marketing-consent boxes (channel and the business's DRAFT wording), or null for none
  marketingConsent: MarketingConsentOffer | null;
  // LEGAL-2 (4): the business's display name and contact for the privacy notice under the form (null before the migration)
  notice: PublicNoticeContact | null;
};

type ServiceClient = NonNullable<ReturnType<typeof createServiceClient>>;

function isObject(value: unknown): value is Record<string, Json | undefined> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The hosted form's text for a business whose public pages are closed (cancelled; owner, 13 October 2026). */
export const INACTIVE_FORM_TEXT = "הטופס הזה אינו פעיל כרגע";

/**
 * intake_form() answers only {inactive: true} for a form of a business whose public pages are closed
 * (app.org_public_pages_open(), migration 0163): no fields, no name, no logo. Every public page of a
 * business (booking, business card, site widget, QR) follows the same rule when it is built.
 */
export function isInactiveForm(data: Json): boolean {
  return isObject(data) && data.inactive === true;
}

/** The reply of public.intake_form() as the hosted form's fields (built-in labels added here). */
export function publicFormFrom(data: Json): PublicForm | null {
  if (!isObject(data) || isInactiveForm(data)) {
    return null;
  }
  const raw = Array.isArray(data.fields) ? data.fields : [];
  const config = parseFieldsConfig(raw);
  const byKey = new Map(raw.filter(isObject).map((item) => [item.key, item]));
  const fields: PublicField[] = [];
  for (const field of config) {
    // a condition on a field that is not on the form (gone, switched off) hides this one for good
    if (field.showIf && !fields.some((shown) => shown.key === field.showIf?.field)) {
      continue;
    }
    if (isIntakeField(field.key)) {
      fields.push({ ...field, label: INTAKE_FIELD_LABELS[field.key], custom: null });
      continue;
    }
    const item = byKey.get(field.key);
    const type = typeof item?.type === "string" ? item.type : "";
    if (!item || !isFieldType(type) || FORM_EXCLUDED_TYPES.includes(type) || typeof item.label !== "string") {
      continue;
    }
    const options = Array.isArray(item.options) ? item.options.filter((o): o is string => typeof o === "string") : [];
    fields.push({ ...field, label: item.label, custom: { type, label: item.label, options } });
  }
  return {
    title: typeof data.title === "string" ? data.title : "",
    intro: typeof data.intro === "string" && data.intro !== "" ? data.intro : null,
    submitLabel: typeof data.submit_label === "string" && data.submit_label.trim() !== "" ? data.submit_label : "שליחת הפרטים",
    fields,
    brand: {
      logoPath: isObject(data.brand) && isLogoPath(data.brand.logo) ? data.brand.logo : null,
      color: isObject(data.brand) && isHexColor(data.brand.color) ? data.brand.color : null,
    },
    thanks: {
      whatsappUrl: isObject(data.thanks)
        ? whatsappChatUrl(
            typeof data.thanks.whatsapp === "string" ? data.thanks.whatsapp : null,
            typeof data.thanks.whatsapp_text === "string" ? data.thanks.whatsapp_text : null,
          )
        : null,
    },
    callback: callbackOfferFrom(data.callback),
    builtWith: builtWithVisible(data.built_with),
    channelChoice: data.channel_choice === true,
    localeChoice: data.locale_choice === true,
    products: formProductsFrom(data.products),
    marketingConsent: marketingConsentFrom(data.marketing_consent),
    notice: noticeContactFrom(data.notice),
  };
}

/** The header that carries the sender's keyed IP hash to public.intake_form() (app.public_sender_header, OPS-02). */
export const SENDER_HEADER = "x-crm-sender";

/** intake_form() answers {rate_limited: true} when the sender opened the form too often (OPS-02). */
export function isRateLimitedForm(data: Json): boolean {
  return !!data && typeof data === "object" && !Array.isArray(data) && (data as { rate_limited?: unknown }).rate_limited === true;
}

/**
 * The form by its public token, through public.intake_form() (display settings only). `sender` is the keyed IP hash of a
 * page view (counted: app.form_view_limit() = 300 per sender in 10 minutes per form, OPS-02); the submission route reads without one (not counted).
 */
export async function readPublicForm(
  service: ServiceClient,
  token: string,
  sender: string | null = null,
): Promise<PublicForm | null | "inactive" | "rate-limited"> {
  const call = service.rpc("intake_form", { p_token: token });
  const data = must(await (sender ? call.setHeader(SENDER_HEADER, sender) : call), "intake_form");
  if (isRateLimitedForm(data)) return "rate-limited";
  return isInactiveForm(data) ? "inactive" : publicFormFrom(data);
}

/**
 * What the hosted form shows, by its public token. Only display settings are
 * read, plus the organization's logo and colour (FLD-04) and, when the form
 * turns it on, the WhatsApp number of the thank-you page (CAP-05); nothing else about
 * the organization or its data leaves the server. `headers` are the visitor's request headers: the view counts against the
 * sender's limit (keyed IP hash, FXS-11 scope "intake" and the form's token, the value intake_submit gets).
 */
export async function getPublicForm(
  token: string,
  headers: Headers | null,
): Promise<PublicForm | null | "inactive" | "rate-limited" | "not-configured"> {
  if (!/^[0-9a-f]{32}$/.test(token)) {
    return null;
  }
  const service = createServiceClient();
  if (!service) {
    return "not-configured";
  }
  return readPublicForm(service, token, headers ? keyedIpHash(clientIp(headers), "intake", token) : null);
}

/**
 * CAP-12 (owner (509) א): the Turnstile site key while the hosted form is flooded (public.public_form_captcha_needed, service_role
 * only, a boolean; the sender as the submit route sends it), else null: the page then draws the widget. Not a view.
 */
export async function getPublicFormFloodCaptcha(token: string, headers: Headers): Promise<FloodCaptcha | null> {
  if (!/^[0-9a-f]{32}$/.test(token)) return null;
  const service = createServiceClient();
  if (!service) return null;
  const sender = keyedIpHash(clientIp(headers), "intake", token);
  return floodCaptchaSiteKey("form", token, () => service.rpc("public_form_captcha_needed", { p_kind: "form", p_token: token, p_ip_hash: sender }));
}
