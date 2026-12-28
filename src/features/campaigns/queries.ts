import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { isCampaignChannel, isCampaignStatus, readAbStatus, readEstimate, readReport, type CampaignAbStatus, type CampaignChannel, type CampaignEstimate, type CampaignReport, type CampaignStatus } from "./model";

export type Campaign = {
  id: string;
  name: string;
  channel: CampaignChannel;
  status: CampaignStatus;
  segmentId: string | null;
  messageTemplateId: string | null;
  whatsappTemplateId: string | null;
  whatsappFields: string[];
  scheduledAt: string | null;
  attributionDays: number;
  // CMP-05: the subject test
  subjectB: string | null;
  abShare: number;
  abWaitHours: number;
  recipientsPreparedAt: string | null;
  recipientCount: number;
  estimate: CampaignEstimate | null;
  approvedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
};

const COLUMNS =
  "id, name, channel, status, segment_id, message_template_id, whatsapp_template_id, whatsapp_fields, scheduled_at, attribution_days, subject_b, ab_share, ab_wait_hours, recipients_prepared_at, recipient_count, estimate, approved_at, started_at, finished_at, cancelled_at, created_at";

type Row = {
  id: string;
  name: string;
  channel: string;
  status: string;
  segment_id: string | null;
  message_template_id: string | null;
  whatsapp_template_id: string | null;
  whatsapp_fields: string[] | null;
  scheduled_at: string | null;
  attribution_days: number;
  subject_b: string | null;
  ab_share: number;
  ab_wait_hours: number;
  recipients_prepared_at: string | null;
  recipient_count: number;
  estimate: unknown;
  approved_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  cancelled_at: string | null;
  created_at: string;
};

function toCampaign(row: Row): Campaign {
  return {
    id: row.id,
    name: row.name,
    channel: isCampaignChannel(row.channel) ? row.channel : "email",
    status: isCampaignStatus(row.status) ? row.status : "draft",
    segmentId: row.segment_id,
    messageTemplateId: row.message_template_id,
    whatsappTemplateId: row.whatsapp_template_id,
    whatsappFields: row.whatsapp_fields ?? [],
    scheduledAt: row.scheduled_at,
    attributionDays: row.attribution_days,
    subjectB: row.subject_b,
    abShare: row.ab_share,
    abWaitHours: row.ab_wait_hours,
    recipientsPreparedAt: row.recipients_prepared_at,
    recipientCount: row.recipient_count,
    estimate: readEstimate(row.estimate),
    approvedAt: row.approved_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    cancelledAt: row.cancelled_at,
    createdAt: row.created_at,
  };
}

/** The business's campaigns, newest first (owners, admins and managers read them; RLS decides). */
export async function listCampaigns(orgId: string): Promise<Campaign[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase.from("campaigns").select(COLUMNS).eq("organization_id", orgId).order("created_at", { ascending: false }).order("id").limit(200),
    "campaigns",
  );
  return rows.map((r) => toCampaign(r as Row));
}

export async function getCampaign(orgId: string, campaignId: string): Promise<Campaign | null> {
  const supabase = await createClient();
  const row = must(await supabase.from("campaigns").select(COLUMNS).eq("organization_id", orgId).eq("id", campaignId).maybeSingle(), "campaign");
  return row ? toCampaign(row as Row) : null;
}

export type TemplateOption = { value: string; label: string; channel: CampaignChannel; variables?: number };

/**
 * The templates a campaign may take: the business's active MSG-02 marketing templates of email and SMS with no system
 * mark, and its approved WA-04 marketing or utility Cloud templates with no system mark (WA-07; the database judges again
 * on save).
 */
export async function campaignTemplateOptions(orgId: string): Promise<TemplateOption[]> {
  const supabase = await createClient();
  const [messages, whatsapp] = await Promise.all([
    supabase
      .from("message_templates")
      .select("id, name, channel")
      .eq("organization_id", orgId)
      .eq("message_type", "marketing")
      .eq("is_active", true)
      .is("notice_kind", null)
      .in("channel", ["email", "sms"])
      .order("name")
      .limit(200),
    supabase
      .from("whatsapp_cloud_templates")
      .select("id, name, language, variables, category")
      .eq("organization_id", orgId)
      .in("category", ["marketing", "utility"])
      .eq("status", "approved")
      .is("punch_card_kind", null)
      .is("automatic_kind", null)
      .eq("meeting_link_button", false)
      .order("name")
      .limit(200),
  ]);
  const out: TemplateOption[] = must(messages, "campaign message templates").map((t) => ({
    value: t.id,
    label: t.name,
    channel: t.channel === "sms" ? "sms" : "email",
  }));
  for (const t of must(whatsapp, "campaign whatsapp templates")) {
    const kind = t.category === "utility" ? "עדכון" : "שיווק";
    out.push({ value: t.id, label: `${t.name} (${t.language}, ${kind})`, channel: "whatsapp", variables: t.variables });
  }
  return out;
}

/** CMP-03: the report, read with the user's session (security invoker; counts only). */
export async function getCampaignReport(orgId: string, campaignId: string): Promise<CampaignReport | null> {
  const supabase = await createClient();
  const data = must(await supabase.rpc("campaign_report", { p_org: orgId, p_campaign: campaignId }), "campaign report");
  return readReport(data);
}

/** CMP-05: the subject test's state and counts per variant (readers of the campaign); null when the read fails. */
export async function getCampaignAbStatus(orgId: string, campaignId: string): Promise<CampaignAbStatus | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("campaign_ab_status", { p_org: orgId, p_campaign: campaignId });
  if (error) return null;
  return readAbStatus(data);
}
