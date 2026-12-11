import "server-only";

import { getTimeline } from "@/features/activities/queries";
import { SUBJECT_COLUMN } from "@/features/activities/schema";
import { getContact } from "@/features/contacts/queries";
import { getDeal } from "@/features/deals/queries";
import { getLead, getLeadLookups } from "@/features/leads/queries";
import { listRecordMeetings } from "@/features/meetings/queries";
import { listRecordTasks } from "@/features/tasks/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";

import type { AiRecordKind, RecordFacts } from "./record-ai";

/**
 * AI-03 / AI-04: what the model gets about one record, read with the person's own session (RLS decides what exists).
 * Only what helps the history and the next step: the record's main fields (never its phone or email), the newest
 * timeline entries the person reads without someone else's private notes, the open tasks and the next planned meeting.
 * Null when the person does not read the record.
 */
export async function readRecordFacts(orgId: string, kind: AiRecordKind, recordId: string, userId: string): Promise<RecordFacts | null> {
  const terms = await getOrgTerms(orgId);
  let typeName: string;
  let fields: RecordFacts["fields"];
  if (kind === "lead") {
    const [lead, lookups] = await Promise.all([getLead(orgId, recordId), getLeadLookups(orgId)]);
    if (!lead) return null;
    typeName = terms.lead.singular;
    fields = [
      ["שם", lead.full_name],
      ["חברה", lead.company_name],
      ["תפקיד", lead.job_title],
      ["סטטוס", lookups.statuses.find((s) => s.id === lead.status_id)?.name ?? null],
      ["מקור", lookups.sources.find((s) => s.id === lead.source_id)?.name ?? null],
      ["נוצר", formatDate(lead.created_at)],
      ["קשר אחרון", lead.last_contacted_at ? formatDateTime(lead.last_contacted_at) : "עדיין לא היה קשר"],
      ["הפנייה", lead.message],
    ];
  } else if (kind === "contact") {
    const contact = await getContact(orgId, recordId);
    if (!contact) return null;
    typeName = terms.contact.singular;
    fields = [
      ["שם", contact.full_name],
      ["תפקיד", contact.job_title],
      ["חברה", contact.companyName],
      ["סוג", contact.typeName],
      ["מקור", contact.sourceName],
      ["אחראי", contact.ownerName],
      ["נוצר", formatDate(contact.created_at)],
    ];
  } else {
    const deal = await getDeal(orgId, recordId);
    if (!deal) return null;
    typeName = terms.deal.singular;
    fields = [
      ["שם", deal.name],
      ["תהליך מכירה", deal.pipelineName],
      ["שלב", deal.stages.find((s) => s.id === deal.stage_id)?.name ?? null],
      ["סכום", deal.amount_agorot ? formatMoney(deal.amount_agorot) : null],
      ["תאריך סגירה צפוי", deal.expected_close_date ? formatDate(deal.expected_close_date) : null],
      ["איש קשר", deal.contactName],
      ["חברה", deal.companyName],
      ["אחראי", deal.ownerName],
      ["סיבת הפסד", deal.lost_reason],
      ["נוצרה", formatDate(deal.created_at)],
    ];
  }

  const subject = { kind, id: recordId };
  const [timeline, tasks, meetings] = await Promise.all([
    getTimeline(orgId, subject, undefined, [], terms),
    listRecordTasks(orgId, SUBJECT_COLUMN[kind], recordId),
    listRecordMeetings(orgId, subject),
  ]);
  const entries = timeline
    // someone else's private note never goes to the model (owners and admins read them on screen)
    .filter((item) => !(item.isPrivate && item.createdBy !== userId))
    .filter((item) => item.text.trim() !== "")
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
    .map((item) => ({ at: formatDateTime(item.occurredAt), label: item.label, text: item.text, author: item.authorName }));
  const now = Date.now();
  const next =
    meetings
      .filter((m) => m.status === "planned" && Date.parse(m.startsAt) >= now)
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt))[0] ?? null;

  return {
    typeName,
    fields,
    entries,
    openTasks: tasks.map((t) => ({ title: t.title, due: t.dueAt ? formatDateTime(t.dueAt) : null })),
    nextMeeting: next ? { title: next.title, at: formatDateTime(next.startsAt) } : null,
  };
}
