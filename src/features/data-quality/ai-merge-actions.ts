"use server";

import { runAiAction } from "@/features/ai/run-server";
import { logRecordView } from "@/features/record-views/log-server";
import { getOrgContext } from "@/features/shell/queries";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";

import { canSeeCleanup } from "./cleanup";
import { getCleanupSuggestions } from "./cleanup-queries";
import { MERGE_AI_PAIRS_MAX, MERGE_AI_TEXTS, mergeInput, mergeSystem, parseMergeSuggestions, type MergePair, type MergeRecordType, type MergeSide } from "./ai-merge";

export type MergeSuggestionView = {
  type: MergeRecordType;
  olderId: string;
  newerId: string;
  olderName: string | null;
  newerName: string | null;
  likely: "high" | "medium" | "low";
  reason: string;
  keep: Record<string, "a" | "b">;
};

type Row = { id: string } & MergeSide;

/**
 * AI-08 (owner's answer 1141 ב): smart merge suggestions on the cleanup page. The pairs are DQL-03's new duplicates, read with
 * the person's own session (public.cleanup_suggestions is invoker: RLS decides), for the people who open that page (owners,
 * admins, managers). Both records of each pair are read again under RLS, built-in contact fields only (never a custom field,
 * so never a sensitive one); a pair whose record the person does not read is left out. The model only ranks and explains
 * and suggests which values to keep; the merge stays the existing merge screen, with the person's confirmation.
 */
export async function mergeSuggestAction(orgId: string): Promise<ActionResult<MergeSuggestionView[]>> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const org = await getOrgContext(orgId);
  if (!canSeeCleanup(org.role)) return fail(MERGE_AI_TEXTS.notOffered);
  const read = await getCleanupSuggestions(orgId);
  if (!read.ok) return fail(read.message);
  if (!read.answer.allowed) return fail(MERGE_AI_TEXTS.notOffered);
  const items = read.answer.duplicates.items.slice(0, MERGE_AI_PAIRS_MAX);
  if (items.length === 0) return fail(MERGE_AI_TEXTS.none);

  const { supabase } = context;
  const idsOf = (type: MergeRecordType) => [...new Set(items.filter((i) => i.type === type).flatMap((i) => [i.id, i.other_id]))];
  const rows = new Map<string, Row>();
  const leadIds = idsOf("lead");
  const contactIds = idsOf("contact");
  const companyIds = idsOf("company");
  const [leads, contacts, companies] = await Promise.all([
    leadIds.length ? supabase.from("leads").select("id, full_name, phone, email, company_name").eq("organization_id", orgId).in("id", leadIds).is("deleted_at", null) : null,
    contactIds.length ? supabase.from("contacts").select("id, full_name, phone, email, job_title").eq("organization_id", orgId).in("id", contactIds).is("deleted_at", null) : null,
    companyIds.length ? supabase.from("companies").select("id, name, phone, email, tax_id, website").eq("organization_id", orgId).in("id", companyIds).is("deleted_at", null) : null,
  ]);
  if (leads?.error || contacts?.error || companies?.error) return fail(MERGE_AI_TEXTS.noAnswer);
  for (const r of leads?.data ?? []) rows.set(`lead:${r.id}`, { id: r.id, name: r.full_name, phone: r.phone, email: r.email, company: r.company_name });
  for (const r of contacts?.data ?? []) rows.set(`contact:${r.id}`, { id: r.id, name: r.full_name, phone: r.phone, email: r.email, job_title: r.job_title });
  for (const r of companies?.data ?? []) rows.set(`company:${r.id}`, { id: r.id, name: r.name, phone: r.phone, email: r.email, tax_id: r.tax_id, website: r.website });

  const pairs: Array<MergePair & { olderName: string | null; newerName: string | null }> = [];
  for (const item of items) {
    const older = rows.get(`${item.type}:${item.other_id}`);
    const newer = rows.get(`${item.type}:${item.id}`);
    if (!older || !newer) continue;
    pairs.push({ type: item.type, olderId: item.other_id, newerId: item.id, match: item.match, older, newer, olderName: item.other_name, newerName: item.name });
  }
  if (pairs.length === 0) return fail(MERGE_AI_TEXTS.none);
  // PRV-05: every record whose details go to the model was read for this person; noted like a view of its page (sensitive
  // mode only), each once
  const sent = new Map<string, { type: MergeRecordType; id: string }>();
  for (const p of pairs) for (const id of [p.olderId, p.newerId]) sent.set(`${p.type}:${id}`, { type: p.type, id });
  await Promise.all([...sent.values()].map((r) => logRecordView(orgId, r.type, r.id)));

  const result = await runAiAction(orgId, "merge_suggest", mergeInput(pairs), { system: mergeSystem(), maxTokens: 2500 });
  if (!result.ok) return fail(result.message);
  const answer = parseMergeSuggestions(result.text, pairs);
  if (typeof answer === "string") return fail(MERGE_AI_TEXTS.noAnswer);
  return ok(
    answer.map((s) => {
      const pair = pairs[s.index];
      return { type: pair.type, olderId: pair.olderId, newerId: pair.newerId, olderName: pair.olderName, newerName: pair.newerName, likely: s.likely, reason: s.reason, keep: s.keep };
    }),
  );
}
