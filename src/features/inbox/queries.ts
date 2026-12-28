import "server-only";

import { contactDisplayName } from "@/features/contacts/display";
import { leadDisplayName } from "@/features/leads/display";
import { siteChatTexts } from "@/features/messaging/queries";
import { notStoredCounts, type EmailEntryContent, type WhatsAppEntryContent } from "@/features/messaging/timeline-entry";
import { getUserNames } from "@/features/shell/queries";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { INBOX_PAGE_SIZE, type ConversationKind, type InboxFilters } from "./model";

export type ConversationListItem = {
  id: string;
  kind: ConversationKind;
  recordId: string;
  name: string;
  status: string;
  assignedTo: string | null;
  lastMessageAt: string;
  lastDirection: string;
  channels: string[];
};

/**
 * MSG-07: one page of the inbox, newest message first, read with the user's session: conversation_states_select shows a
 * conversation to whoever reads its lead or contact (deputies, shares and custom roles follow the record's own rule).
 * One row more than the page tells whether a next page exists.
 */
export async function listConversations(
  orgId: string,
  userId: string,
  filters: InboxFilters,
): Promise<{ items: ConversationListItem[]; hasMore: boolean; names: Map<string, string> }> {
  const supabase = await createClient();
  const from = (filters.page - 1) * INBOX_PAGE_SIZE;
  let query = supabase
    .from("conversation_states")
    .select("id, lead_id, contact_id, status, assigned_to, last_message_at, last_direction, channels")
    .eq("organization_id", orgId)
    // a live record, and a lead that is not converted (computed field public.conversation_listed): a converted lead's or
    // a binned record's state is never listed
    .filter("conversation_listed", "eq", "true");
  if (filters.who === "mine") query = query.eq("assigned_to", userId);
  if (filters.who === "unassigned") query = query.is("assigned_to", null);
  if (filters.status) query = query.eq("status", filters.status);
  if (filters.channel) query = query.contains("channels", [filters.channel]);
  const rows = must(
    await query.order("last_message_at", { ascending: false }).order("id", { ascending: false }).range(from, from + INBOX_PAGE_SIZE),
    "inbox conversations",
  );
  const page = rows.slice(0, INBOX_PAGE_SIZE);
  const leadIds = page.flatMap((r) => (r.lead_id ? [r.lead_id] : []));
  const contactIds = page.flatMap((r) => (r.contact_id ? [r.contact_id] : []));
  const [leads, contacts, names] = await Promise.all([
    leadIds.length
      ? must(await supabase.from("leads").select("id, full_name, email, phone").eq("organization_id", orgId).in("id", leadIds), "inbox leads")
      : [],
    contactIds.length
      ? must(await supabase.from("contacts").select("id, full_name, email, phone").eq("organization_id", orgId).in("id", contactIds), "inbox contacts")
      : [],
    getUserNames(page.map((r) => r.assigned_to)),
  ]);
  const leadName = new Map(leads.map((l) => [l.id, leadDisplayName({ fullName: l.full_name, email: l.email, phone: l.phone })]));
  const contactName = new Map(contacts.map((c) => [c.id, contactDisplayName({ fullName: c.full_name, email: c.email, phone: c.phone })]));
  const items: ConversationListItem[] = page.map((r) => {
    const kind: ConversationKind = r.lead_id ? "lead" : "contact";
    const recordId = (r.lead_id ?? r.contact_id) as string;
    return {
      id: r.id,
      kind,
      recordId,
      name: (kind === "lead" ? leadName.get(recordId) : contactName.get(recordId)) ?? "רשומה",
      status: r.status,
      assignedTo: r.assigned_to,
      lastMessageAt: r.last_message_at,
      lastDirection: r.last_direction,
      channels: r.channels,
    };
  });
  return { items, hasMore: rows.length > INBOX_PAGE_SIZE, names };
}

export type ConversationRecord = {
  kind: ConversationKind;
  id: string;
  name: string;
  firstName: string | null;
  fullName: string | null;
  phone: string | null;
  phoneE164: string | null;
  email: string | null;
  gender: string | null;
  preferredChannel: string | null;
};

export type ConversationState = { id: string; status: string; assignedTo: string | null };

/** MSG-07: the conversation's record and state, read with the user's session (null = not found or not readable). */
export async function getConversation(
  orgId: string,
  kind: ConversationKind,
  recordId: string,
): Promise<{ record: ConversationRecord; state: ConversationState | null } | null> {
  const supabase = await createClient();
  let record: ConversationRecord | null = null;
  if (kind === "lead") {
    const lead = must(
      await supabase
        .from("leads")
        .select("id, full_name, email, phone, phone_e164, gender, preferred_channel")
        .eq("organization_id", orgId)
        .eq("id", recordId)
        .is("deleted_at", null)
        .maybeSingle(),
      "inbox lead",
    );
    if (lead) {
      record = {
        kind,
        id: lead.id,
        name: leadDisplayName({ fullName: lead.full_name, email: lead.email, phone: lead.phone }),
        firstName: null,
        fullName: lead.full_name,
        phone: lead.phone,
        phoneE164: lead.phone_e164,
        email: lead.email,
        gender: lead.gender,
        preferredChannel: lead.preferred_channel,
      };
    }
  } else {
    const contact = must(
      await supabase
        .from("contacts")
        .select("id, first_name, full_name, email, phone, phone_e164, gender, preferred_channel")
        .eq("organization_id", orgId)
        .eq("id", recordId)
        .is("deleted_at", null)
        .maybeSingle(),
      "inbox contact",
    );
    if (contact) {
      record = {
        kind,
        id: contact.id,
        name: contactDisplayName({ fullName: contact.full_name, email: contact.email, phone: contact.phone }),
        firstName: contact.first_name,
        fullName: contact.full_name,
        phone: contact.phone,
        phoneE164: contact.phone_e164,
        email: contact.email,
        gender: contact.gender,
        preferredChannel: contact.preferred_channel,
      };
    }
  }
  if (!record) return null;
  const state = must(
    await supabase
      .from("conversation_states")
      .select("id, status, assigned_to")
      .eq("organization_id", orgId)
      .eq(kind === "lead" ? "lead_id" : "contact_id", recordId)
      .maybeSingle(),
    "inbox state",
  );
  return { record, state: state ? { id: state.id, status: state.status, assignedTo: state.assigned_to } : null };
}

export const CONVERSATION_MESSAGES = 100;

export type ConversationMessage = {
  id: string;
  channel: string;
  direction: string;
  status: string;
  provider: string | null;
  providerErrorCode: string | null;
  sentAt: string | null;
  occurredAt: string;
  // WA-03: the kept text of a WhatsApp message
  whatsapp: WhatsAppEntryContent | null;
  // CAP-14 / EML-04: the kept subject and plain text of an inbound email
  email: EmailEntryContent | null;
  // ECM-03: the visitor's text from the site widget's chat box
  siteText: string | null;
  // ECM-03: 'site_chat.new' | 'site_chat.repeat' on a site chat message
  templateCode: string | null;
};

/**
 * MSG-07: the newest messages of the record (oldest first on the screen), with the WhatsApp texts, read with the user's
 * session (messages_select, whatsapp_messages_select).
 */
export async function conversationMessages(orgId: string, kind: ConversationKind, recordId: string): Promise<{ messages: ConversationMessage[]; more: boolean }> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("messages")
      .select("id, channel, direction, status, provider, provider_error_code, sent_at, occurred_at, template_code")
      .eq("organization_id", orgId)
      .eq(kind === "lead" ? "lead_id" : "contact_id", recordId)
      .order("occurred_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(CONVERSATION_MESSAGES + 1),
    "inbox messages",
  );
  const shown = rows.slice(0, CONVERSATION_MESSAGES);
  const whatsappIds = shown.filter((r) => r.channel === "whatsapp").map((r) => r.id);
  const texts = new Map<string, WhatsAppEntryContent>();
  if (whatsappIds.length > 0) {
    for (const t of must(
      await supabase.from("whatsapp_messages").select("message_id, message_type, body, media_state, media_code, media_file_id, latitude, longitude").eq("organization_id", orgId).in("message_id", whatsappIds),
      "inbox whatsapp texts",
    )) {
      texts.set(t.message_id, {
        type: t.message_type,
        body: t.body,
        mediaState: t.media_state,
        mediaCode: t.media_code,
        mediaFileId: t.media_file_id,
        latitude: t.latitude,
        longitude: t.longitude,
      });
    }
  }
  const emailIds = shown.filter((r) => r.channel === "email" && r.direction === "inbound").map((r) => r.id);
  const emails = new Map<string, EmailEntryContent>();
  if (emailIds.length > 0) {
    for (const t of must(
      await supabase
        .from("email_messages")
        .select("message_id, subject, body, attachment_count, sender_verified, attachment_file_ids, attachments_not_stored")
        .eq("organization_id", orgId)
        .in("message_id", emailIds),
      "inbox email texts",
    )) {
      // owner (784) א: the kept files are linked on the record's timeline; here only their count
      emails.set(t.message_id, {
        subject: t.subject,
        body: t.body,
        attachmentCount: t.attachment_count,
        senderVerified: t.sender_verified,
        storedFiles: (t.attachment_file_ids ?? []).length,
        notStored: notStoredCounts(t.attachments_not_stored),
      });
    }
  }
  // ECM-03: the visitor's text of the site chat messages among them (site_chat_messages_select)
  const siteTexts = await siteChatTexts(supabase, orgId, shown.filter((r) => r.channel === "site").map((r) => r.id));
  const messages = shown
    .map((r) => ({
      id: r.id,
      channel: r.channel,
      direction: r.direction,
      status: r.status,
      provider: r.provider,
      providerErrorCode: r.provider_error_code,
      sentAt: r.sent_at,
      occurredAt: r.occurred_at,
      whatsapp: texts.get(r.id) ?? null,
      email: emails.get(r.id) ?? null,
      siteText: siteTexts.get(r.id) ?? null,
      templateCode: r.template_code,
    }))
    .reverse();
  return { messages, more: rows.length > CONVERSATION_MESSAGES };
}

/** MSG-07: who may be picked as the assignee (active members who are not viewers; the database judges the record again). */
export async function assignableMembers(orgId: string): Promise<{ id: string; name: string }[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase.from("memberships").select("user_id").eq("organization_id", orgId).eq("status", "active").neq("role", "viewer"),
    "inbox members",
  );
  const names = await getUserNames(rows.map((r) => r.user_id));
  return rows
    .map((r) => ({ id: r.user_id, name: names.get(r.user_id) ?? "חבר צוות" }))
    .sort((a, b) => a.name.localeCompare(b.name, "he"));
}
