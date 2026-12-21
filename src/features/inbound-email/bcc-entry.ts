// EML-03, owner's answers (811) א and (812) ב (21 December 2026): what the timeline says under a BCC email entry about its
// attachments. Pure, so the wording is unit-tested.
// * (811) א: the files are kept once, on the FIRST entry of the email (021557). Every other entry carries, in its
//   server-written metadata, `attachments_on` {activity_id, lead_id | contact_id} of that entry (021562); its timeline says
//   that the files were kept on another record, with a link only when the viewer reads it (resolved with the viewer's session).
// * (812) ב: the first entry's metadata counts what was not kept, `attachments_not_stored` {code: count} (closed codes only);
//   one line per reason, no file name, no content, no bell notice.

import { attachmentNotStoredLines, notStoredCounts } from "@/features/messaging/timeline-entry";

/** (811) א: the line under a BCC entry whose attachments were kept on another record. */
export const BCC_FILES_ELSEWHERE_TEXT = "הקבצים המצורפים נשמרו ברשומה אחרת";

/** (811) א: the link's label, shown only to a viewer who reads that record. */
export const BCC_FILES_ELSEWHERE_LINK = "לרשומה עם הקבצים";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Meta = Record<string, unknown>;

function asObject(value: unknown): Meta | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Meta) : null;
}

/** Whether an activity is an EML-03 BCC email entry (type email, metadata kind email_bcc). */
export function isBccEmailEntry(type: string, metadata: unknown): boolean {
  return type === "email" && asObject(metadata)?.kind === "email_bcc";
}

/** (811) א: the first entry this entry's attachments were kept on, or null. */
export function bccAttachmentsEntryId(metadata: unknown): string | null {
  const on = asObject(asObject(metadata)?.attachments_on);
  const id = on?.activity_id;
  return typeof id === "string" && UUID.test(id) ? id : null;
}

/**
 * The lines added under a BCC entry: why attachments were not kept (812), and where the kept ones are (811), the latter only
 * when the first entry really holds files the viewer reads (`firstHoldsFiles`, read with the viewer's session).
 */
export function bccEntryAttachmentLines(metadata: unknown, firstHoldsFiles = false): string[] {
  const meta = asObject(metadata);
  if (!meta) return [];
  const lines = attachmentNotStoredLines(notStoredCounts(meta.attachments_not_stored));
  if (firstHoldsFiles && bccAttachmentsEntryId(meta)) lines.push(BCC_FILES_ELSEWHERE_TEXT);
  return lines;
}
