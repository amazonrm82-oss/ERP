import "server-only";

import { createClient } from "@/lib/supabase/server";
import { must } from "@/lib/db-read";

import { surveySummary, type CustomerSurveySummary } from "./staff";

// TKT-05 (owner's answer (1031) א): the staff side of a closed ticket's satisfaction survey. Every read runs with the person's
// own session: the switch through public.ticket_survey_settings (members), a ticket's survey state through
// public.ticket_survey_status (invoker; the ticket read under RLS), and the score and comment through the tables' select
// policies (whoever reads the ticket).

export type TicketSurveySettings = { inPlan: boolean; enabled: boolean };

export async function getTicketSurveySettings(orgId: string): Promise<TicketSurveySettings> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("ticket_survey_settings", { p_org: orgId });
  if (error || !data || typeof data !== "object") return { inPlan: false, enabled: false };
  const row = data as { in_plan?: unknown; enabled?: unknown };
  return { inPlan: row.in_plan === true, enabled: row.enabled === true };
}

export type TicketSurveyState =
  | { state: "none" }
  | { state: "skipped"; reason: string | null; at: string | null }
  | { state: "queued" | "sent" | "not_sent" | "answered"; channel: string | null; at: string | null };

export type TicketSurveyResult = { score: number; respondedAt: string; comment: string | null; commentErased: boolean };

const STATES = new Set(["none", "skipped", "queued", "sent", "not_sent", "answered"]);

/** A ticket's survey: what happened to it and, once answered, the score and comment; null when unreadable. */
export async function getTicketSurvey(orgId: string, ticketId: string): Promise<{ status: TicketSurveyState | null; result: TicketSurveyResult | null }> {
  const supabase = await createClient();
  const [status, response] = await Promise.all([
    supabase.rpc("ticket_survey_status", { p_org: orgId, p_ticket: ticketId }),
    supabase.from("ticket_survey_responses").select("id, score, responded_at").eq("organization_id", orgId).eq("ticket_id", ticketId).maybeSingle(),
  ]);
  let state: TicketSurveyState | null = null;
  if (!status.error && status.data && typeof status.data === "object") {
    const row = status.data as Record<string, unknown>;
    const kind = typeof row.state === "string" && STATES.has(row.state) ? row.state : null;
    const at = typeof row.at === "string" ? row.at : null;
    if (kind === "none") state = { state: "none" };
    else if (kind === "skipped") state = { state: "skipped", reason: typeof row.reason === "string" ? row.reason : null, at };
    else if (kind) state = { state: kind as "queued" | "sent" | "not_sent" | "answered", channel: typeof row.channel === "string" ? row.channel : null, at };
  }
  const answer = must(response, "ticket_survey_responses") as { id: string; score: number; responded_at: string } | null;
  if (!answer) return { status: state, result: null };
  const comment = must(
    await supabase.from("ticket_survey_comments").select("comment, erased_at").eq("organization_id", orgId).eq("response_id", answer.id).maybeSingle(),
    "ticket_survey_comments",
  ) as { comment: string | null; erased_at: string | null } | null;
  return {
    status: state,
    result: { score: answer.score, respondedAt: answer.responded_at, comment: comment?.comment ?? null, commentErased: comment?.erased_at != null },
  };
}

/** The scores of a contact's tickets the person reads (at most the newest 200 tickets): count, average and latest. */
export async function getContactSurveySummary(orgId: string, contactId: string): Promise<CustomerSurveySummary | null> {
  const supabase = await createClient();
  const tickets = must(
    await supabase.from("tickets").select("id").eq("organization_id", orgId).eq("contact_id", contactId).order("created_at", { ascending: false }).limit(200),
    "tickets",
  ) as Array<{ id: string }>;
  if (tickets.length === 0) return null;
  const rows = must(
    await supabase
      .from("ticket_survey_responses")
      .select("score, responded_at")
      .eq("organization_id", orgId)
      .in("ticket_id", tickets.map((t) => t.id))
      .order("responded_at", { ascending: false }),
    "ticket_survey_responses",
  ) as Array<{ score: number; responded_at: string }>;
  return surveySummary(rows);
}
