import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { readBlocks } from "./model";
import { isLandingTemplate, type LandingBlock, type LandingTemplateKey } from "./templates";

export type LandingPage = {
  id: string;
  name: string;
  token: string;
  template: LandingTemplateKey;
  isActive: boolean;
  headline: string;
  subheadline: string | null;
  blocks: LandingBlock[];
  buttonLabel: string;
  thanks: string | null;
  showPhone: boolean;
  showWhatsapp: boolean;
  showForm: boolean;
  assignMode: "owner" | "round_robin";
  ownerId: string | null;
  teamId: string | null;
  // (1156) ב: '<org id>/<uuid>' in the public bucket org-logos
  imagePath: string | null;
};

const COLUMNS =
  "id, name, token, template, is_active, headline, subheadline, blocks, button_label, thanks_text, show_phone, show_whatsapp, show_form, assign_mode, owner_id, team_id, image_path";

type Row = {
  id: string;
  name: string;
  token: string;
  template: string;
  is_active: boolean;
  headline: string;
  subheadline: string | null;
  blocks: unknown;
  button_label: string;
  thanks_text: string | null;
  show_phone: boolean;
  show_whatsapp: boolean;
  show_form: boolean;
  assign_mode: string;
  owner_id: string | null;
  team_id: string | null;
  image_path: string | null;
};

function fromRow(row: Row): LandingPage {
  return {
    id: row.id,
    name: row.name,
    token: row.token,
    template: isLandingTemplate(row.template) ? row.template : "classic",
    isActive: row.is_active,
    headline: row.headline,
    subheadline: row.subheadline,
    blocks: readBlocks(row.blocks),
    buttonLabel: row.button_label,
    thanks: row.thanks_text,
    showPhone: row.show_phone,
    showWhatsapp: row.show_whatsapp,
    showForm: row.show_form,
    assignMode: row.assign_mode === "owner" ? "owner" : "round_robin",
    ownerId: row.owner_id,
    teamId: row.team_id,
    imagePath: row.image_path,
  };
}

/** CMP-06: the business's landing pages (owners and admins; RLS decides). */
export async function listLandingPages(orgId: string): Promise<LandingPage[]> {
  const supabase = await createClient();
  const rows = must(await supabase.from("landing_pages").select(COLUMNS).eq("organization_id", orgId).order("created_at").order("id"), "landing_pages");
  return rows.map(fromRow);
}

/** One landing page, or null when it is gone or not readable. */
export async function getLandingPage(orgId: string, pageId: string): Promise<LandingPage | null> {
  const supabase = await createClient();
  const row = must(await supabase.from("landing_pages").select(COLUMNS).eq("organization_id", orgId).eq("id", pageId).maybeSingle(), "landing page");
  return row ? fromRow(row) : null;
}

/** (1159) א: whether the platform switched the business's landing pages off (a member's boolean; null = could not tell). */
export async function landingPagesBlocked(orgId: string): Promise<boolean | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("landing_pages_blocked", { p_org: orgId });
  if (error) return null;
  return data === true;
}
