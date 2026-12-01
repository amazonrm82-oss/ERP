import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import {
  parseAutomationTemplateDetail,
  parseAutomationTemplateVersion,
  parseIndustryTemplateDetail,
  parseRolloutList,
  parseTemplateLists,
  type AutomationTemplateDetail,
  type AutomationTemplateVersion,
  type IndustryTemplateDetail,
  type RolloutList,
  type TemplateLists,
} from "./templates";

/** ADM-06: every managed industry template, kit and automation template with its current version. */
export async function listPlatformTemplates(): Promise<TemplateLists> {
  const supabase = await createClient();
  return parseTemplateLists(must(await supabase.rpc("platform_list_templates"), "platform_list_templates"));
}

/** One industry template or kit with its newest 50 versions (null: no such key). */
export async function getPlatformIndustryTemplate(key: string): Promise<IndustryTemplateDetail | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_industry_template", { p_key: key });
  if (error?.code === "P0002") return null;
  return parseIndustryTemplateDetail(must({ data, error }, "platform_industry_template"));
}

/** One automation template with its newest 50 versions (null: no such key). */
export async function getPlatformAutomationTemplate(key: string): Promise<AutomationTemplateDetail | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_automation_template", { p_key: key });
  if (error?.code === "P0002") return null;
  return parseAutomationTemplateDetail(must({ data, error }, "platform_automation_template"));
}

/** One version of an automation template, any version (null: no such version). */
export async function getPlatformAutomationTemplateVersion(key: string, version: number): Promise<AutomationTemplateVersion | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_automation_template_version", { p_key: key, p_version: version });
  if (error?.code === "P0002") return null;
  return parseAutomationTemplateVersion(must({ data, error }, "platform_automation_template_version"));
}

/** ADM-06: the rollout flags with how many live businesses each is on for now. */
export async function listRolloutFlags(): Promise<RolloutList> {
  const supabase = await createClient();
  return parseRolloutList(must(await supabase.rpc("platform_list_rollout_flags"), "platform_list_rollout_flags"));
}
