import "server-only";

import { getTimeline } from "@/features/activities/queries";
import { SUBJECT_COLUMN } from "@/features/activities/schema";
import { getContact } from "@/features/contacts/queries";
import { getDeal } from "@/features/deals/queries";
import { getLead, getLeadLookups } from "@/features/leads/queries";
import { listRecordMeetings } from "@/features/meetings/queries";
import { listRecordTasks } from "@/features/tasks/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { formatMoney } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { TIME_ZONE } from "@/lib/app";

import { zonedText, type AiRecordKind, type RecordFacts } from "./record-ai";

/**
 * AI-03 / AI-04: what the model gets about one record, read with the person's own session (RLS decides what exists).
 * Only what helps the history and the next step: the record's main fields (its phone and email columns are not sent,
 * though a timeline entry's own text may hold them), the newest timeline entries the person reads without someone
 * else's private notes (with `excludePrivate`, without any private note, the person's own included), the open tasks
 * and the next planned meeting. Dates in the business's time zone. Null when the person does not read the record.
 */
export async function readRecordFacts(
  orgId: string,
  kind: AiRecordKind,
  recordId: string,
  userId: string,
  options: { excludePrivate?: boolean } = {},
): Promise<RecordFacts | null> {
  const [terms, timeZone] = await Promise.all([getOrgTerms(orgId), orgTimeZone(orgId)]);
  const date = (iso: string | null | undefined) => zonedText(iso, timeZone, false);
  const dateTime = (iso: string | null | undefined) => zonedText(iso, timeZone, true);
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
      ["נוצר", date(lead.created_at)],
      ["קשר אחרון", lead.last_contacted_at ? dateTime(lead.last_contacted_at) : "עדיין לא היה קשר"],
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
      ["נוצר", date(contact.created_at)],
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
      ["תאריך סגירה צפוי", deal.expected_close_date],
      ["איש קשר", deal.contactName],
      ["חברה", deal.companyName],
      ["אחראי", deal.ownerName],
      ["סיבת הפסד", deal.lost_reason],
      ["נוצרה", date(deal.created_at)],
    ];
  }

  const subject = { kind, id: recordId };
  const [timeline, tasks, meetings] = await Promise.all([
    getTimeline(orgId, subject, undefined, [], terms),
    listRecordTasks(orgId, SUBJECT_COLUMN[kind], recordId),
    listRecordMeetings(orgId, subject),
  ]);
  const entries = timeline
    // someone else's private note never goes to the model (owners and admins read them on screen); a draft for the
    // customer leaves out every private note, the person's own too (review L3)
    .filter((item) => !(item.isPrivate && (options.excludePrivate || item.createdBy !== userId)))
    .filter((item) => item.text.trim() !== "")
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
    .map((item) => ({ at: dateTime(item.occurredAt), label: item.label, text: item.text, author: item.authorName, private: item.isPrivate }));
  const now = Date.now();
  const next =
    meetings
      .filter((m) => m.status === "planned" && Date.parse(m.startsAt) >= now)
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt))[0] ?? null;

  return {
    typeName,
    fields,
    entries,
    openTasks: tasks.map((t) => ({ title: t.title, due: t.dueAt ? dateTime(t.dueAt) : null })),
    nextMeeting: next ? { title: next.title, at: dateTime(next.startsAt) } : null,
    namesLinked: kind !== "lead" && fields.some(([label, value]) => (label === "איש קשר" || label === "חברה") && Boolean(value)),
  };
}

/** The business's time zone, read with the person's session; Israel's when it cannot be read. */
export async function orgTimeZone(orgId: string): Promise<string> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("organizations").select("timezone").eq("id", orgId).maybeSingle();
  return !error && typeof data?.timezone === "string" && data.timezone !== "" ? data.timezone : TIME_ZONE;
}
