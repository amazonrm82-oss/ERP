"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import type { CampaignWrite } from "@/lib/database.types";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { TIME_ZONE } from "@/lib/app";
import { zonedIso } from "@/lib/format";

import { CAMPAIGN_RECIPIENTS_CHUNK, campaignSchema, readEstimate, type CampaignEstimate } from "./model";
import { campaignPath, campaignsPath } from "./paths";
import { segmentRecordIds } from "./segment-ids-server";

type Context = Extract<Awaited<ReturnType<typeof actionContext>>, { ok: true }>;

/** The business's zone (the send time is typed in it). */
async function orgZone(context: Context, orgId: string): Promise<string> {
  const { data, error } = await context.supabase.from("organizations").select("timezone").eq("id", orgId).maybeSingle();
  return error ? TIME_ZONE : (data?.timezone ?? TIME_ZONE);
}

function readForm(formData: FormData) {
  return campaignSchema.safeParse({
    name: formData.get("name") ?? "",
    channel: formData.get("channel") ?? "",
    segment_id: formData.get("segment_id") ?? "",
    template_id: formData.get("template_id") ?? "",
    scheduled_at: formData.get("scheduled_at") ?? "",
    attribution_days: formData.get("attribution_days") ?? "30",
    whatsapp_fields: formData.getAll("whatsapp_fields").filter((v) => typeof v === "string" && v !== ""),
    subject_b: formData.get("subject_b") ?? "",
    ab_share: formData.get("ab_share") ?? "20",
    ab_wait_hours: formData.get("ab_wait_hours") ?? "4",
  });
}

function toWrite(data: z.infer<typeof campaignSchema>, zone: string): CampaignWrite {
  const whatsapp = data.channel === "whatsapp";
  return {
    name: data.name,
    channel: data.channel,
    segment_id: data.segment_id,
    message_template_id: whatsapp ? null : data.template_id,
    whatsapp_template_id: whatsapp ? data.template_id : null,
    whatsapp_fields: whatsapp && data.whatsapp_fields.length > 0 ? data.whatsapp_fields : null,
    scheduled_at: data.scheduled_at ? zonedIso(data.scheduled_at.slice(0, 10), `${data.scheduled_at.slice(11, 16)}:00`, zone) : null,
    attribution_days: data.attribution_days,
    // CMP-05: a second subject only on an email campaign
    subject_b: data.channel === "email" ? data.subject_b : null,
    ab_share: data.ab_share,
    ab_wait_hours: data.ab_wait_hours,
  };
}

/** A new draft (CMP-01). Owners, admins and managers of a writable business; the database decides and checks the plan key. */
export async function createCampaignAction(orgId: string, _prev: FormState<{ id: string }>, formData: FormData): Promise<FormState<{ id: string }>> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = readForm(formData);
  if (!parsed.success) return invalid(parsed.error, formData);
  const zone = await orgZone(context, orgId);
  const { data, error } = await context.supabase
    .from("campaigns")
    .insert({ organization_id: orgId, ...toWrite(parsed.data, zone), name: parsed.data.name, channel: parsed.data.channel })
    .select("id")
    .single();
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור את הקמפיין. נסו שוב."), { values: formValues(formData) });
  revalidatePath(campaignsPath(orgId));
  return ok({ id: data.id }, "הקמפיין נשמר כטיוטה.");
}

/** Changes a draft; a change of who or what is sent drops the preparation (the database does it). */
export async function updateCampaignAction(orgId: string, campaignId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, campaignId);
  if (!context.ok) return context;
  const parsed = readForm(formData);
  if (!parsed.success) return invalid(parsed.error, formData);
  const zone = await orgZone(context, orgId);
  const { data, error } = await context.supabase
    .from("campaigns")
    .update(toWrite(parsed.data, zone))
    .eq("organization_id", orgId)
    .eq("id", campaignId)
    .select("id");
  if (error) return fail(dbErrorMessage(error), { values: formValues(formData) });
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(campaignPath(orgId, campaignId));
  return { ok: true, message: "השינויים נשמרו." };
}

/** Removes a draft (an approved or finished campaign is never removed). */
export async function deleteCampaignAction(orgId: string, campaignId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, campaignId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("campaigns").delete().eq("organization_id", orgId).eq("id", campaignId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(campaignsPath(orgId));
  return ok();
}

/** Prepares the recipients with the person's own session and answers the estimate (counts and amounts only). */
async function prepare(context: Context, orgId: string, campaignId: string): Promise<{ estimate: CampaignEstimate } | { error: string }> {
  const { data: campaign, error } = await context.supabase.from("campaigns").select("id, segment_id").eq("organization_id", orgId).eq("id", campaignId).maybeSingle();
  if (error) return { error: dbErrorMessage(error) };
  if (!campaign) return { error: NOT_FOUND_OR_FORBIDDEN };
  if (!campaign.segment_id) return { error: "בחרו סגמנט לקמפיין לפני הכנת הנמענים." };
  let found;
  try {
    found = await segmentRecordIds(context.supabase, context.user.id, orgId, campaign.segment_id);
  } catch {
    return { error: "לא הצלחנו לקרוא את הסגמנט. נסו שוב." };
  }
  if ("error" in found) return found;
  if (!found.complete) return { error: "הסגמנט גדול מ-10,000 רשומות. צמצמו אותו או חלקו אותו לכמה קמפיינים." };
  const chunks: string[][] = [];
  for (let i = 0; i < found.ids.length; i += CAMPAIGN_RECIPIENTS_CHUNK) chunks.push(found.ids.slice(i, i + CAMPAIGN_RECIPIENTS_CHUNK));
  if (chunks.length === 0) chunks.push([]);
  for (const [i, chunk] of chunks.entries()) {
    const { error: setError } = await context.supabase.rpc("campaign_set_recipients", {
      p_org: orgId,
      p_campaign: campaignId,
      p_ids: chunk,
      p_first: i === 0,
      p_last: i === chunks.length - 1,
    });
    if (setError) return { error: dbErrorMessage(setError) };
  }
  const { data: raw, error: estimateError } = await context.supabase.rpc("campaign_estimate", { p_org: orgId, p_campaign: campaignId });
  if (estimateError) return { error: dbErrorMessage(estimateError) };
  const estimate = readEstimate(raw);
  if (!estimate) return { error: "לא הצלחנו לחשב את ההערכה. נסו שוב." };
  return { estimate };
}

/** "Prepare and estimate": the recipient list from the segment now, then the count after consent and the cost. */
export async function prepareCampaignAction(orgId: string, campaignId: string): Promise<ActionResult<CampaignEstimate>> {
  const context = await actionContext(orgId, campaignId);
  if (!context.ok) return context;
  const result = await prepare(context, orgId, campaignId);
  if ("error" in result) return fail(result.error);
  revalidatePath(campaignPath(orgId, campaignId));
  return ok(result.estimate);
}

/**
 * The approval (owners and admins): the recipients are prepared again with the approver's own session right before, and
 * the database refuses when more recipients may get the message than the approver saw, or when someone else prepared the
 * list again in between (campaign:list_changed).
 */
export async function approveCampaignAction(orgId: string, campaignId: string, seenEligible: number): Promise<ActionResult<CampaignEstimate>> {
  const context = await actionContext(orgId, campaignId);
  if (!context.ok) return context;
  if (!validArg(z.number().int().min(0).max(1_000_000), seenEligible)) return fail(INVALID_ARGS);
  const prepared = await prepare(context, orgId, campaignId);
  if ("error" in prepared) return fail(prepared.error);
  const { data, error } = await context.supabase.rpc("campaign_approve", { p_org: orgId, p_campaign: campaignId, p_seen_eligible: seenEligible });
  if (error) return fail(dbErrorMessage(error));
  revalidatePath(campaignPath(orgId, campaignId));
  revalidatePath(campaignsPath(orgId));
  const estimate = readEstimate(data);
  return estimate ? ok(estimate, "הקמפיין אושר.") : ok();
}

/** Cancels an approved or sending campaign (owners and admins): pending recipients end, waiting messages are refused. */
export async function cancelCampaignAction(orgId: string, campaignId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, campaignId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("campaign_cancel", { p_org: orgId, p_campaign: campaignId });
  if (error) return fail(dbErrorMessage(error));
  revalidatePath(campaignPath(orgId, campaignId));
  revalidatePath(campaignsPath(orgId));
  return ok();
}

/** CMP-05: the owner's (or an admin's) pick of the subject test's winner; the rest of the recipients then get it. */
export async function pickCampaignAbWinnerAction(orgId: string, campaignId: string, winner: string): Promise<ActionResult> {
  const context = await actionContext(orgId, campaignId);
  if (!context.ok) return context;
  if (!validArg(z.enum(["a", "b"]), winner)) return fail(INVALID_ARGS);
  const { error } = await context.supabase.rpc("campaign_ab_pick", { p_org: orgId, p_campaign: campaignId, p_winner: winner });
  if (error) return fail(dbErrorMessage(error));
  revalidatePath(campaignPath(orgId, campaignId));
  return { ok: true, message: "הנושא שנבחר יישלח לשאר הנמענים." };
}
