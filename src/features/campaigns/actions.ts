"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getListColumns } from "@/features/list-columns/queries";
import { prepareListFilter } from "@/features/list-filters/prepare";
import { segmentFilter } from "@/features/segments/model";
import { errorCode } from "@/lib/db-read";
import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import type { CampaignWrite } from "@/lib/database.types";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { TIME_ZONE } from "@/lib/app";
import { zonedIso } from "@/lib/format";
import { readAllPages } from "@/lib/paged-read";

import { CAMPAIGN_RECIPIENTS_CHUNK, CAMPAIGN_RECIPIENTS_MAX, campaignSchema, readEstimate, type CampaignEstimate } from "./model";
import { campaignPath, campaignsPath } from "./paths";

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

/**
 * The segment's records as the person sees them now (re-validated at use): a static segment's members through its member
 * rows (RLS shows only records the person reads), a dynamic one through the list's own filter. Records in the bin are left
 * out. The database judges every id again.
 */
async function segmentRecordIds(context: Context, orgId: string, segmentId: string): Promise<{ ids: string[]; complete: boolean } | { error: string }> {
  const { data: segment, error } = await context.supabase
    .from("segments")
    .select("id, object_type, kind, filter")
    .eq("organization_id", orgId)
    .eq("id", segmentId)
    .maybeSingle();
  if (error) return { error: dbErrorMessage(error) };
  if (!segment) return { error: "הסגמנט של הקמפיין לא נמצא. בחרו סגמנט אחר." };
  const objectType = segment.object_type === "contact" ? "contact" : "lead";
  const table = objectType === "lead" ? "leads" : "contacts";
  if (segment.kind === "static") {
    const column = objectType === "lead" ? "lead_id" : "contact_id";
    const members = await readAllPages(
      async (from, to) => {
        const { data, error: readError } = await context.supabase
          .from("segment_members")
          .select("id, lead_id, contact_id")
          .eq("organization_id", orgId)
          .eq("segment_id", segmentId)
          .order("id")
          .range(from, to);
        if (readError) throw new Error(readError.code ?? "segment_members");
        return data;
      },
      { limit: CAMPAIGN_RECIPIENTS_MAX },
    );
    const ids = members.rows.map((r) => (column === "lead_id" ? r.lead_id : r.contact_id)).filter((id): id is string => id !== null);
    return { ids, complete: members.complete };
  }
  const filter = segmentFilter(segment.filter);
  if (!filter) return { error: "הסינון של הסגמנט כבר לא תקין. פתחו את הסגמנט ושמרו אותו מחדש." };
  const columns = await getListColumns(orgId, objectType);
  const prepared = await prepareListFilter(orgId, objectType, JSON.stringify(filter), context.user.id, columns.fields);
  const records = await readAllPages(
    async (from, to) => {
      let query = context.supabase.from(table).select("id").eq("organization_id", orgId).is("deleted_at", null);
      if (prepared.logic) query = query.or(prepared.logic);
      const { data, error: readError } = await query.order("id").range(from, to);
      if (readError) throw new Error(`campaign recipients read failed: ${errorCode(readError)}`);
      return data;
    },
    { limit: CAMPAIGN_RECIPIENTS_MAX },
  );
  return { ids: records.rows.map((r) => r.id), complete: records.complete };
}

/** Prepares the recipients with the person's own session and answers the estimate (counts and amounts only). */
async function prepare(context: Context, orgId: string, campaignId: string): Promise<{ estimate: CampaignEstimate } | { error: string }> {
  const { data: campaign, error } = await context.supabase.from("campaigns").select("id, segment_id").eq("organization_id", orgId).eq("id", campaignId).maybeSingle();
  if (error) return { error: dbErrorMessage(error) };
  if (!campaign) return { error: NOT_FOUND_OR_FORBIDDEN };
  if (!campaign.segment_id) return { error: "בחרו סגמנט לקמפיין לפני הכנת הנמענים." };
  let found;
  try {
    found = await segmentRecordIds(context, orgId, campaign.segment_id);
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
