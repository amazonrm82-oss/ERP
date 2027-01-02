// CMP-06: what the public landing page receives from public.landing_page_public(): only public fields. Pure.

import { isLogoPath } from "@/features/branding/logo";

import { readBlocks } from "./model";
import { isLandingTemplate, type LandingBlock, type LandingTemplateKey } from "./templates";

export type PublicLandingPage = {
  business: string;
  brand: { logoPath: string | null; color: string | null };
  builtWith: boolean;
  template: LandingTemplateKey;
  headline: string;
  subheadline: string | null;
  blocks: LandingBlock[];
  buttonLabel: string;
  thanks: string | null;
  phone: string | null;
  // digits of the international number, for wa.me
  whatsapp: string | null;
  form: boolean;
  // (1156) ב: one image in the public bucket org-logos, '<org id>/<uuid>', shown with the headline as its alt
  imagePath: string | null;
};

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

export function publicLandingPageFrom(data: unknown): PublicLandingPage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  const business = str(d.business);
  const headline = str(d.headline);
  if (!business || !headline) return null;
  const brand = d.brand && typeof d.brand === "object" && !Array.isArray(d.brand) ? (d.brand as Record<string, unknown>) : {};
  const whatsapp = str(d.whatsapp);
  return {
    business,
    brand: { logoPath: str(brand.logo), color: str(brand.color) },
    builtWith: d.built_with === true,
    template: isLandingTemplate(d.template) ? d.template : "classic",
    headline,
    subheadline: str(d.subheadline),
    blocks: readBlocks(d.blocks),
    buttonLabel: str(d.button_label) ?? "שלחו פרטים",
    thanks: str(d.thanks),
    phone: str(d.phone),
    whatsapp: whatsapp && /^[1-9][0-9]{7,14}$/.test(whatsapp) ? whatsapp : null,
    form: d.form === true,
    imagePath: isLogoPath(d.image) ? d.image : null,
  };
}
