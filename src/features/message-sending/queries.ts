import "server-only";

import { cache } from "react";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { DEFAULT_WINDOW_FROM, DEFAULT_WINDOW_UNTIL, shortTime, type SendingHours } from "./hours";
import { marketingSmsMissing, type MarketingDetailMissing } from "./marketing-details";
import { parseMessageUsage, type MessageUsage } from "./usage";
import { smsSenderState, type SmsSender } from "@/features/messaging/sms-sender";

/** MSG-06: the business's sending hours; members read them, no row = 08:00-20:00 with rest days off. */
export const getSendingHours = cache(async (orgId: string): Promise<SendingHours> => {
  const supabase = await createClient();
  const row = must(
    await supabase.from("org_message_settings").select("window_from, window_until, skip_rest_days").eq("organization_id", orgId).maybeSingle(),
    "message settings",
  );
  return {
    from: shortTime(row?.window_from, DEFAULT_WINDOW_FROM),
    until: shortTime(row?.window_until, DEFAULT_WINDOW_UNTIL),
    skipRestDays: row?.skip_rest_days ?? true,
  };
});

export type MessageCaps = { email: number | null; sms: number | null; whatsapp: number | null };

/** MSG-05: the business's monthly caps of marketing messages (null = none). */
export const getMessageCaps = cache(async (orgId: string): Promise<MessageCaps> => {
  const supabase = await createClient();
  const row = must(
    await supabase
      .from("org_message_settings")
      .select("monthly_cap_email, monthly_cap_sms, monthly_cap_whatsapp")
      .eq("organization_id", orgId)
      .maybeSingle(),
    "message caps",
  );
  return { email: row?.monthly_cap_email ?? null, sms: row?.monthly_cap_sms ?? null, whatsapp: row?.monthly_cap_whatsapp ?? null };
});

/** MSG-05: this month's usage per channel (public.message_usage; owners and admins, anyone else gets allowed: false). */
export async function getMessageUsage(orgId: string): Promise<MessageUsage> {
  const supabase = await createClient();
  return parseMessageUsage(must(await supabase.rpc("message_usage", { p_org: orgId }), "message usage"));
}

export type MeetingMessages = { confirm: boolean; day: boolean; hour: boolean };

/** CAL-12: the business's meeting messages to the customer (no row = all off). */
export const getMeetingMessages = cache(async (orgId: string): Promise<MeetingMessages> => {
  const supabase = await createClient();
  const row = must(
    await supabase
      .from("org_message_settings")
      .select("meeting_confirm, meeting_remind_day, meeting_remind_hour")
      .eq("organization_id", orgId)
      .maybeSingle(),
    "meeting messages",
  );
  return { confirm: row?.meeting_confirm ?? false, day: row?.meeting_remind_day ?? false, hour: row?.meeting_remind_hour ?? false };
});

/** EML-06, owner (782) א: whether the business counts opens and clicks of its customer emails (no row = off). */
export const getEmailTracking = cache(async (orgId: string): Promise<boolean> => {
  const supabase = await createClient();
  const row = must(await supabase.from("org_message_settings").select("email_tracking").eq("organization_id", orgId).maybeSingle(), "email tracking");
  return row?.email_tracking ?? false;
});

/** CMP-03, owner (1028) א: the business's closed list of links whose clicks campaign emails count (no row = none). */
export const getCampaignClickLinks = cache(async (orgId: string): Promise<{ site: boolean; links: string[] }> => {
  const supabase = await createClient();
  const row = must(
    await supabase.from("org_message_settings").select("campaign_click_site, campaign_click_links").eq("organization_id", orgId).maybeSingle(),
    "campaign click links",
  );
  return { site: row?.campaign_click_site ?? false, links: row?.campaign_click_links ?? [] };
});

/** EML-04, owner (817) ב: whether customers' email replies are also forwarded to the rep's mailbox (no row = on). */
export const getEmailReplyForward = cache(async (orgId: string): Promise<boolean> => {
  const supabase = await createClient();
  const row = must(
    await supabase.from("org_message_settings").select("email_reply_forward").eq("organization_id", orgId).maybeSingle(),
    "email reply forward",
  );
  return row?.email_reply_forward ?? true;
});

/** SMS-01 / SMS-01b: the business's SMS sender (null name = the platform account's default) and its state. */
export const getSmsSender = cache(async (orgId: string): Promise<SmsSender> => {
  const supabase = await createClient();
  const [row, org] = await Promise.all([
    supabase
      .from("org_message_settings")
      .select("sms_sender_name, sms_sender_verified_phone, sms_sender_approved_at, sms_sender_rejected_at")
      .eq("organization_id", orgId)
      .maybeSingle(),
    supabase.from("organizations").select("phone").eq("id", orgId).maybeSingle(),
  ]);
  const settings = must(row, "sms sender");
  const business = must(org, "sms sender business phone");
  return smsSenderState({
    name: settings?.sms_sender_name ?? null,
    verifiedPhone: settings?.sms_sender_verified_phone ?? null,
    approved: Boolean(settings?.sms_sender_approved_at),
    rejected: Boolean(settings?.sms_sender_rejected_at),
    businessPhone: business?.phone ?? null,
  });
});

/** RVW-89: what a marketing SMS still needs from the business's details (the composer's rule), read with the member's session. */
export const getMarketingSmsMissing = cache(async (orgId: string): Promise<MarketingDetailMissing[]> => {
  const supabase = await createClient();
  const [settings, org] = await Promise.all([
    supabase.from("org_document_settings").select("address_line, city, phone").eq("organization_id", orgId).maybeSingle(),
    supabase.from("organizations").select("phone").eq("id", orgId).maybeSingle(),
  ]);
  const row = must(settings, "document details for marketing sms");
  const orgRow = must(org, "business phone for marketing sms");
  return marketingSmsMissing({
    addressLine: row?.address_line ?? null,
    city: row?.city ?? null,
    documentPhone: row?.phone ?? null,
    businessPhone: orgRow?.phone ?? null,
  });
});
