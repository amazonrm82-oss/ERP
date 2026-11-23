import { NOTICE_KIND_FIELDS } from "@/features/message-templates/service-rule";

// DOC-15 part 3 (owner (413) ג, (453) ב): the business's email and SMS templates for a document's link, each seeded by
// app.seed_document_link_templates (migration document_message_send) with its wording version below while the business has
// none of its channel; tests/unit/document-links.test.ts keeps the two equal. DRAFT wording until the lawyer edits it. Server-only mark
// notice_kind 'document_link': only it may hold {קישור למסמך} (NOTICE_KIND_FIELDS), and no free send path offers it.
export const DOCUMENT_LINK_WORDING_VERSION = "document-link-draft-1";
export const DOCUMENT_LINK_SMS_WORDING_VERSION = "document-link-sms-draft-1";

export const DEFAULT_DOCUMENT_LINK_TEMPLATES = [
  {
    name: "מסמך ללקוח (אימייל)",
    channel: "email",
    messageType: "requested_document",
    subject: "{מסמך} מ{שם העסק}",
    body: "שלום {שם פרטי},\n\n{מסמך} מ{שם העסק} מחכה לך כאן: {קישור למסמך}\n\nבכל שאלה אפשר לפנות אלינו{ בטלפון {טלפון העסק}}.\n\n{שם העסק}",
    noticeKind: "document_link",
  },
  {
    name: "מסמך ללקוח (SMS)",
    channel: "sms",
    messageType: "requested_document",
    subject: null,
    body: "{שם העסק}: {מסמך} מחכה לך כאן: {קישור למסמך}",
    noticeKind: "document_link",
  },
] as const;

/** The fields only the document link's mark allows (= app.message_notice_fields). */
export const DOCUMENT_LINK_NOTICE_FIELDS = NOTICE_KIND_FIELDS.requested_document?.document_link ?? [];
