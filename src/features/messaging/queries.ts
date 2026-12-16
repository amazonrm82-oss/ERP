import "server-only";

import type { TimelineItem } from "@/features/activities/queries";
import type { TimelineFilterKey, TimelineSubject } from "@/features/activities/schema";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { emailEntryText, MESSAGE_TIMELINE_TYPE, messageEntryLabel, messageEntryText, whatsappEntryText, type EmailEntryContent, type WhatsAppEntryContent } from "./timeline-entry";

export { mergeTimeline } from "./timeline-entry";

export const MESSAGES_ON_TIMELINE = 50;

/**
 * MSG-03: the messages of a lead or contact as read-only timeline entries (newest 50), read with the user's session: the
 * messages_select policy shows them to whoever reads the record. Shown under "הכול" and "הודעות" only. WA-03: a WhatsApp
 * message shows its kept text.
 */
export async function messageTimelineItems(orgId: string, subject: TimelineSubject, filter: TimelineFilterKey): Promise<TimelineItem[]> {
  if ((subject.kind !== "lead" && subject.kind !== "contact") || (filter !== "all" && filter !== "message")) return [];
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("messages")
      .select("id, channel, direction, status, provider, provider_error_code, sent_at, occurred_at, created_at")
      .eq("organization_id", orgId)
      .eq(subject.kind === "lead" ? "lead_id" : "contact_id", subject.id)
      .order("occurred_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(MESSAGES_ON_TIMELINE),
    "timeline messages",
  );
  // WA-03 (747 א): the text of the WhatsApp messages among them, read with the same session (whatsapp_messages_select)
  const whatsappIds = rows.filter((row) => row.channel === "whatsapp").map((row) => row.id);
  const contents = new Map<string, WhatsAppEntryContent>();
  if (whatsappIds.length > 0) {
    const texts = must(
      await supabase.from("whatsapp_messages").select("message_id, message_type, body, media_state, media_code, media_file_id, latitude, longitude").eq("organization_id", orgId).in("message_id", whatsappIds),
      "timeline whatsapp texts",
    );
    for (const t of texts) contents.set(t.message_id, {
        type: t.message_type,
        body: t.body,
        mediaState: t.media_state,
        mediaCode: t.media_code,
        mediaFileId: t.media_file_id,
        latitude: t.latitude,
        longitude: t.longitude,
      });
  }
  // CAP-14 / EML-04: the subject and plain text of the inbound emails among them (email_messages_select)
  const emailIds = rows.filter((row) => row.channel === "email" && row.direction === "inbound").map((row) => row.id);
  const emails = new Map<string, EmailEntryContent>();
  if (emailIds.length > 0) {
    const texts = must(
      await supabase.from("email_messages").select("message_id, subject, body, attachment_count, sender_verified").eq("organization_id", orgId).in("message_id", emailIds),
      "timeline email texts",
    );
    for (const t of texts) emails.set(t.message_id, { subject: t.subject, body: t.body, attachmentCount: t.attachment_count, senderVerified: t.sender_verified });
  }
  // SMS-05b: the "no delivery report" line is judged against the time the page is drawn
  const now = Date.now();
  return rows.map((row) => ({
    id: `message-${row.id}`,
    type: MESSAGE_TIMELINE_TYPE,
    label: messageEntryLabel(row),
    icon: null,
    text:
      row.channel === "whatsapp"
        ? whatsappEntryText(row, contents.get(row.id), now)
        : row.channel === "email" && emails.has(row.id)
          ? emailEntryText(row, emails.get(row.id), now)
          : messageEntryText(row, now),
    // the customer's own words are drawn like user content (plain text, never Markdown)
    isUserContent: (row.channel === "whatsapp" && !!contents.get(row.id)?.body) || (row.channel === "email" && emails.has(row.id)),
    body: "",
    occurredAt: row.occurred_at,
    authorName: null,
    createdBy: null,
    createdAt: row.created_at,
    pinned: false,
    isPrivate: false,
    chatImport: false,
    shareNote: false,
  }));
}
