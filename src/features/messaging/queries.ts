import "server-only";

import type { TimelineItem } from "@/features/activities/queries";
import type { TimelineFilterKey, TimelineSubject } from "@/features/activities/schema";
import { getUserNames } from "@/features/shell/queries";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import {
  emailEntryText,
  MESSAGE_TIMELINE_TYPE,
  messageEntryLabel,
  messageEntryText,
  notStoredCounts,
  siteChatEntryText,
  whatsappEntryText,
  type EmailEntryContent,
  type WhatsAppEntryContent,
} from "./timeline-entry";

export { mergeTimeline } from "./timeline-entry";

export const MESSAGES_ON_TIMELINE = 50;

/**
 * ECM-03: the visitors' texts of these site chat messages, read with the caller's session (site_chat_messages_select: whoever
 * reads the record), in chunks of 100 ids.
 */
export async function siteChatTexts(supabase: Awaited<ReturnType<typeof createClient>>, orgId: string, messageIds: string[]): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  for (let at = 0; at < messageIds.length; at += 100) {
    for (const t of must(
      await supabase.from("site_chat_messages").select("message_id, body").eq("organization_id", orgId).in("message_id", messageIds.slice(at, at + 100)),
      "site chat texts",
    )) {
      texts.set(t.message_id, t.body);
    }
  }
  return texts;
}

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
      .select("id, channel, direction, status, provider, provider_error_code, sent_at, occurred_at, created_at, template_code")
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
  const emailFiles = new Map<string, NonNullable<TimelineItem["files"]>>();
  if (emailIds.length > 0) {
    const texts = must(
      await supabase
        .from("email_messages")
        .select("message_id, subject, body, attachment_count, sender_verified, attachment_file_ids, attachments_not_stored, forwarded_to, forward_off")
        .eq("organization_id", orgId)
        .in("message_id", emailIds),
      "timeline email texts",
    );
    // owner (814) ב: the staff a stored reply was forwarded to, by name
    const forwardNames = await getUserNames(texts.flatMap((t) => t.forwarded_to ?? []).slice(0, 200));
    // owner (784) א: the kept attachments that still exist (a removed file is left out), read with the same session
    const fileIds = [...new Set(texts.flatMap((t) => t.attachment_file_ids ?? []))].slice(0, 500);
    const files = new Map<string, { id: string; name: string; mimeType: string; sizeBytes: number; versions: number }>();
    // in chunks of 100 ids, so the request line stays short (independent review)
    for (let at = 0; at < fileIds.length; at += 100) {
      for (const f of must(
        await supabase
          .from("files")
          .select("id, name, mime_type, size_bytes")
          .eq("organization_id", orgId)
          .in("id", fileIds.slice(at, at + 100))
          .is("unconfirmed_since", null),
        "timeline email files",
      )) {
        files.set(f.id, { id: f.id, name: f.name, mimeType: f.mime_type, sizeBytes: Number(f.size_bytes), versions: 1 });
      }
    }
    for (const t of texts) {
      const kept = (t.attachment_file_ids ?? []).flatMap((id) => (files.has(id) ? [files.get(id)!] : []));
      if (kept.length > 0) emailFiles.set(t.message_id, kept);
      emails.set(t.message_id, {
        subject: t.subject,
        body: t.body,
        attachmentCount: t.attachment_count,
        senderVerified: t.sender_verified,
        storedFiles: kept.length,
        notStored: notStoredCounts(t.attachments_not_stored),
        forwardedTo: (t.forwarded_to ?? []).flatMap((id) => (forwardNames.has(id) ? [forwardNames.get(id)!] : [])),
        forwardOff: t.forward_off === true,
      });
    }
  }
  // ECM-03: the visitor's text of the site chat messages among them
  const siteTexts = await siteChatTexts(supabase, orgId, rows.filter((row) => row.channel === "site").map((row) => row.id));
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
          : row.channel === "site"
            ? siteChatEntryText(row, siteTexts.get(row.id), now)
            : messageEntryText(row, now),
    // the customer's own words are drawn like user content (plain text, never Markdown)
    isUserContent: (row.channel === "whatsapp" && !!contents.get(row.id)?.body) || (row.channel === "email" && emails.has(row.id)) || (row.channel === "site" && siteTexts.has(row.id)),
    body: "",
    occurredAt: row.occurred_at,
    authorName: null,
    createdBy: null,
    createdAt: row.created_at,
    pinned: false,
    isPrivate: false,
    chatImport: false,
    shareNote: false,
    files: emailFiles.get(row.id) ?? null,
  }));
}
