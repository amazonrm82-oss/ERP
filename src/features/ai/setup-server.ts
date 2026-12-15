import "server-only";

import { randomBytes } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";

import { applyTemplate } from "@/features/industry-templates/apply";
import { getExistingLists, getTemplatePreviews } from "@/features/industry-templates/queries";
import { describeApplyResult } from "@/features/industry-templates/schema";
import type { Database } from "@/lib/database.types";
import { must } from "@/lib/db-read";
import { saveOrder } from "@/lib/reorder";
import { dbErrorMessage } from "@/lib/errors";
import { createClient } from "@/lib/supabase/server";

import { setupAutomationRule, type SetupProposal, type SetupTaken, type SetupTemplateChoice } from "./setup-ai";

type Supabase = SupabaseClient<Database>;

/** AIX-01: the business's template list and what it holds now, by name, read with the person's session. */
export async function readSetupContext(orgId: string): Promise<{ templates: SetupTemplateChoice[]; taken: SetupTaken; previews: Awaited<ReturnType<typeof getTemplatePreviews>> }> {
  const [previews, taken] = await Promise.all([getTemplatePreviews(orgId), readTaken(orgId)]);
  return { templates: Object.values(previews).map((t) => ({ key: t.key, title: t.title })), taken, previews };
}

export async function readTaken(orgId: string): Promise<SetupTaken> {
  const supabase = await createClient();
  const [lists, messages] = await Promise.all([
    getExistingLists(orgId),
    supabase.from("message_templates").select("name").eq("organization_id", orgId).order("id"),
  ]);
  return {
    pipelines: lists.pipelines.map((p) => p.name),
    statuses: lists.statuses,
    sources: lists.sources,
    fields: lists.fields.map((f) => `${f.object_type}:${f.label}`),
    automations: lists.automations.map((a) => a.name),
    messages: must(messages, "message_templates").map((m) => m.name),
  };
}

/** What the chosen template would add (its names), so the model's extras never repeat it. */
export function takenWithTemplate(taken: SetupTaken, previews: Awaited<ReturnType<typeof getTemplatePreviews>>, key: string | null): SetupTaken {
  const option = key ? previews[key] : undefined;
  if (!option) return taken;
  const p = option.preview;
  return {
    pipelines: [...taken.pipelines, ...(p.pipeline?.isNew ? [p.pipeline.name] : [])],
    statuses: [...taken.statuses, ...p.statuses],
    sources: [...taken.sources, ...p.sources],
    fields: [...taken.fields, ...p.fields.map((f) => `${f.object_type}:${f.label}`)],
    automations: [...taken.automations, ...p.automations],
    messages: [...taken.messages, ...(option.kit?.messageTemplates ?? [])],
  };
}

export type SetupApplyResult = {
  // the template's own sentence (describeApplyResult), when one was applied
  template: string | null;
  counts: { pipelines: number; stages: number; statuses: number; sources: number; fields: number; automations: number; messages: number };
  skipped: Array<{ item: string; reason: string }>;
};

const LIMIT_REASON = "מגבלת החבילה";
const FULL_REASON = "הרשימה מלאה";
const EXISTS_REASON = "כבר קיים";

// a plan quota (hint limit:<key> or feature:<key>), a full business list (hint <list>:max), a name taken meanwhile
function skipReason(error: PostgrestError): string {
  const hint = error.hint ?? "";
  if (hint.startsWith("limit:") || hint.startsWith("feature:")) return LIMIT_REASON;
  if (hint.endsWith(":max")) return FULL_REASON;
  if (error.code === "23505") return EXISTS_REASON;
  return dbErrorMessage(error, "לא נוצר");
}

function newFieldKey(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  return `f_${[...randomBytes(8)].map((byte) => alphabet[byte % alphabet.length]).join("")}`;
}

/**
 * AIX-01: creates what the person approved, with their own session, through the same inserts the settings screens use
 * (RLS, the plan quotas and the tables' own triggers decide; an item they refuse is reported as skipped, never retried).
 * The template goes first through public.apply_industry_template (its own rules: adds only what is missing, reports what
 * a plan limit left out); a template that fails stops everything else. Then what exists is read again, and an item that
 * now repeats a name (the template added it) is skipped. Automations are created switched off and message templates
 * switched off (a draft to check); nothing here is ever deleted.
 */
export async function applySetupProposal(supabase: Supabase, orgId: string, proposal: SetupProposal): Promise<{ ok: true; result: SetupApplyResult } | { ok: false; message: string }> {
  const result: SetupApplyResult = { template: null, counts: { pipelines: 0, stages: 0, statuses: 0, sources: 0, fields: 0, automations: 0, messages: 0 }, skipped: [] };

  if (proposal.template) {
    const applied = await applyTemplate(supabase, orgId, proposal.template);
    if (!applied.ok) return { ok: false, message: applied.message ?? "לא הצלחנו להחיל את התבנית." };
    result.template = describeApplyResult(applied.data!);
  }

  const taken = await readTaken(orgId);
  const has = (list: string[], name: string) => list.some((n) => n.trim().toLowerCase() === name.trim().toLowerCase());
  const skip = (item: string, reason: string) => result.skipped.push({ item, reason });

  if (proposal.pipeline) {
    const p = proposal.pipeline;
    if (has(taken.pipelines, p.name)) {
      skip(p.name, EXISTS_REASON);
    } else {
      // RVW-200 (a): a failed count never makes the process first or the default by mistake: the item is skipped
      const counted = await supabase.from("pipelines").select("id", { count: "exact", head: true }).eq("organization_id", orgId).is("deleted_at", null);
      const created = counted.error
        ? counted
        : await supabase
            .from("pipelines")
            .insert({ organization_id: orgId, name: p.name, position: counted.count ?? 0, is_default: counted.count === 0 })
            .select("id")
            .single();
      if (created.error) {
        skip(p.name, skipReason(created.error));
      } else {
        const stages = await supabase.from("stages").insert(
          p.stages.map((s, position) => ({ organization_id: orgId, pipeline_id: created.data.id, position, name: s.name, kind: s.kind, probability: s.probability, color: s.color })),
        );
        if (stages.error) {
          // without stages the process is useless: take it back, as the pipelines screen does
          await supabase.from("pipelines").delete().eq("organization_id", orgId).eq("id", created.data.id);
          skip(p.name, skipReason(stages.error));
        } else {
          result.counts.pipelines += 1;
          result.counts.stages += p.stages.length;
        }
      }
    }
  }

  if (proposal.statuses.length > 0) {
    const counted = await supabase.from("lead_statuses").select("id", { count: "exact", head: true }).eq("organization_id", orgId);
    let position = counted.count ?? 0;
    for (const name of proposal.statuses) {
      if (has(taken.statuses, name)) {
        skip(name, EXISTS_REASON);
        continue;
      }
      // RVW-200 (a): without the count the place is unknown: nothing is added
      if (counted.error) {
        skip(name, skipReason(counted.error));
        continue;
      }
      const { error } = await supabase.from("lead_statuses").insert({ organization_id: orgId, name, kind: "open", position });
      if (error) skip(name, skipReason(error));
      else {
        position += 1;
        result.counts.statuses += 1;
      }
    }
    // review L6: open statuses come before the closed ones (converted, not relevant), as the industry template adds them
    if (result.counts.statuses > 0) {
      const { data: rows, error } = await supabase
        .from("lead_statuses")
        .select("id, kind")
        .eq("organization_id", orgId)
        .order("position")
        .order("id");
      const ordered = error ? null : [...rows.filter((r) => r.kind === "open"), ...rows.filter((r) => r.kind !== "open")].map((r) => r.id);
      const failed = ordered ? await saveOrder(supabase, "lead_statuses", orgId, ordered) : "read";
      if (failed) skip("סדר הסטטוסים", "הסטטוסים החדשים נוספו בסוף הרשימה; אפשר לסדר אותם בהגדרות");
    }
  }

  for (const name of proposal.sources) {
    if (has(taken.sources, name)) {
      skip(name, EXISTS_REASON);
      continue;
    }
    const { error } = await supabase.from("lead_sources").insert({ organization_id: orgId, name, kind: "other" });
    if (error) skip(name, skipReason(error));
    else result.counts.sources += 1;
  }

  for (const field of proposal.fields) {
    if (has(taken.fields, `${field.object_type}:${field.label}`)) {
      skip(field.label, EXISTS_REASON);
      continue;
    }
    const counted = await supabase.from("field_definitions").select("id", { count: "exact", head: true }).eq("organization_id", orgId).eq("object_type", field.object_type);
    // RVW-200 (a): without the count the place is unknown: the field is skipped
    if (counted.error) {
      skip(field.label, skipReason(counted.error));
      continue;
    }
    // the plan's limit per object type is the table's trigger (hint limit:max_custom_fields_per_object)
    const { error } = await supabase.from("field_definitions").insert({
      organization_id: orgId,
      object_type: field.object_type,
      key: newFieldKey(),
      label: field.label,
      field_type: field.field_type,
      options: field.options,
      is_required: false,
      position: counted.count ?? 0,
    });
    if (error) skip(field.label, skipReason(error));
    else result.counts.fields += 1;
  }

  for (const automation of proposal.automations) {
    if (has(taken.automations, automation.name)) {
      skip(automation.name, EXISTS_REASON);
      continue;
    }
    const rule = setupAutomationRule(automation);
    const { error } = await supabase.from("automations").insert({
      organization_id: orgId,
      name: rule.name,
      is_active: false,
      entity_type: rule.entity_type,
      trigger_type: rule.trigger_type,
      trigger_config: rule.trigger_config,
      conditions: [],
      actions: rule.actions,
    });
    if (error) skip(automation.name, skipReason(error));
    else result.counts.automations += 1;
  }

  for (const message of proposal.messages) {
    if (has(taken.messages, message.name)) {
      skip(message.name, EXISTS_REASON);
      continue;
    }
    const { error } = await supabase.from("message_templates").insert({
      organization_id: orgId,
      name: message.name,
      channel: message.channel,
      message_type: "marketing",
      subject: message.subject,
      body: message.body,
      locale: "he",
      is_active: false,
    });
    if (error) skip(message.name, skipReason(error));
    else result.counts.messages += 1;
  }

  return { ok: true, result };
}

/** The Hebrew sentence the screen shows after approval. */
export function describeSetupResult(result: SetupApplyResult): string {
  const c = result.counts;
  const n = (value: number, one: string, many: string) => (value === 0 ? null : value === 1 ? one : `${value} ${many}`);
  const parts = [
    c.pipelines > 0 ? `תהליך מכירה עם ${c.stages} שלבים` : null,
    n(c.statuses, "סטטוס אחד", "סטטוסים"),
    n(c.sources, "מקור אחד", "מקורות"),
    n(c.fields, "שדה אחד", "שדות"),
    c.automations > 0 ? `${n(c.automations, "אוטומציה אחת", "אוטומציות")} (כבויות, מפעילים אותן בהגדרות)` : null,
    c.messages > 0 ? `${n(c.messages, "תבנית הודעה אחת", "תבניות הודעה")} (כבויות, לבדיקה לפני הפעלה)` : null,
  ].filter((p): p is string => p !== null);
  const sentences = [result.template, parts.length > 0 ? `ומההצעה נוצרו: ${parts.join(", ")}.` : result.template ? null : "לא נוצר דבר חדש מההצעה."];
  if (result.skipped.length > 0) {
    sentences.push(`לא נוצרו: ${result.skipped.map((s) => `${s.item} (${s.reason})`).join("; ")}.`);
  }
  return sentences.filter((s): s is string => Boolean(s)).join(" ");
}
