import "server-only";
import { getOrgTerms } from "@/features/terminology/queries";

import { getAiAutomationStatus } from "@/features/ai/queries";
import { listFieldDefinitions } from "@/features/custom-fields/queries";
import type { FieldDefinition } from "@/features/custom-fields/types";
import { cardUnfillableFields } from "@/features/message-templates/card-fields";
import { listMembers, listTeams, orgHasFeature } from "@/features/settings/queries";
import { listTags } from "@/features/tags/queries";
import { canRecordPayments } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { getOrgContext } from "@/features/shell/queries";
import { RECORD_TYPES } from "@/lib/record-types";

import { aiOptionsOf } from "./ai-step";
import { EMAIL_AUTOMATION_TYPES } from "./send-email";
import { parseVersions, type AutomationVersion } from "./versions";
import { SMS_AUTOMATION_TYPES } from "./send-sms";
import { parseStoredAutomationTemplates, type StoredAutomationTemplate } from "./stored-templates";
import { createClient } from "@/lib/supabase/server";
import { must, errorCode } from "@/lib/db-read";

export type Lookups = {
  statuses: Array<{ id: string; name: string; kind: string }>;
  sources: Array<{ id: string; name: string }>;
  tags: Array<{ id: string; name: string }>;
  // AUT-02: the stage kind, so a "create deal" step offers open stages only
  pipelines: Array<{ id: string; name: string; stages: Array<{ id: string; name: string; kind: string }> }>;
  members: Array<{ id: string; name: string }>;
  teams: Array<{ id: string; name: string }>;
  // the active "not relevant" reasons (RVW-9), in the admin's order
  reasons: Array<{ id: string; name: string }>;
  // AUT-01: the active custom fields a "set_field" step may write, per record type (tasks have none)
  fields: Partial<Record<"lead" | "contact" | "company" | "deal", FieldDefinition[]>>;
  // FLD-10 part three: the business's word for a deal, for the default name of a deal a rule makes (absent = "עסקה")
  dealWord?: string;
  // PAY-07: whether the plan has payments (the "payment received" trigger is offered only then)
  payments?: boolean;
  // AUT-04: whether the plan has quotes / documents (their triggers are offered only then)
  quotes?: boolean;
  // LNK-05: whether the plan has payment links (their triggers are offered only with payments too)
  payment_links?: boolean;
  // SUB-06..SUB-09: whether the plan has recurring billing and its automatic charge (the "recurring charge failed" trigger)
  recurring_billing?: boolean;
  recurring_auto_charge?: boolean;
  // SMS-02 (review F1): whether the plan has the sms flag (the "send SMS" step is offered and saved only then)
  sms?: boolean;
  // SMS-02 review (2): whether the person records payments (a collection SMS step is saved only then)
  canRecordPayments?: boolean;
  documents?: boolean;
  // AUT-02 (rest): the business's quote templates, for a "create quote" step (read only with the quotes flag)
  quoteTemplates?: Array<{ id: string; name: string }>;
  // AUT-02 (rest): whether the plan has projects, and the business's project templates (inactive ones too, so a saved rule
  // still names its template; the builder offers active ones), for a "create project" step
  projects?: boolean;
  projectTemplates?: Array<{ id: string; name: string; isActive: boolean }>;
  // AUT-03: the business's public forms, for an optional form on a "form submitted" trigger
  forms?: Array<{ id: string; name: string }>;
  // SMS-02: the business's SMS templates of a type an automation may send (marketing, requested_document, collection), for a
  // "send SMS" step; inactive ones too, so a saved rule still names its template (the builder offers active ones)
  // EML-02 (15 November 2026): missing = the fields an automation's message does not fill (cardUnfillableFields)
  smsTemplates?: Array<{ id: string; name: string; messageType: string; isActive: boolean; missing?: string[] }>;
  // AUT-08: the business's email templates of a type an automation may send, for a "send email" step (inactive ones too)
  emailTemplates?: Array<{ id: string; name: string; messageType: string; isActive: boolean; missing?: string[] }>;
  // (821) א: whether the plan has whatsapp_inbox (the "send WhatsApp" step is offered and saved only then)
  whatsapp?: boolean;
  // (821) א: the business's Cloud templates, for a "send WhatsApp" step (every status, so a saved rule still names its template)
  whatsappTemplates?: Array<{ id: string; name: string; category: string; status: string; variables: number; system: boolean; language?: string }>;
  // owner (881) ב: whether the plan has collection (a collection WhatsApp step needs collection, documents and payments)
  collection?: boolean;
  // AUT-12 (owner (583) ב): whether the plan has automation_flows (run another automation, waits and branches)
  automationFlows?: boolean;
  // HEB-04: a date rule by the Hebrew calendar (plan key hebrew_dates)
  hebrewDates?: boolean;
  // AUT-14 (owner (701) ב): whether the plan leaves the automations AI credits (the "AI step" is offered and saved only then)
  aiAutomation?: boolean;
  // AUT-14 review L5: sensitive mode (PRV-05) is on, so an AI step sends nothing (the builder says so)
  aiSensitive?: boolean;
  // AUT-14 (724) ג: the rule's steps as saved, on an edit (a stored classification keeps a field that gained a long option)
  storedActions?: readonly unknown[];
  // AUT-15: the rule's own conditions as saved (an edit), so a held custom field condition is saved again unchanged
  storedConditions?: readonly unknown[];
  // AUT-09: a new "call webhook" step is offered and saved only with api_access, to owners and admins
  callWebhook?: boolean;
  // AUT-09 review: owners and admins (by role) change a rule that holds a webhook step; others may only rename it, switch it
  // off or remove the step
  ruleAdmin?: boolean;
  // the rule's trigger as saved (an edit), for that rule
  storedTrigger?: { type: string; config: unknown };
  // AUT-09: the business's outgoing webhook destinations (RLS: owners and admins read them; others get none), inactive ones
  // too, so a saved rule still names its destination (the builder offers active ones)
  webhooks?: Array<{ id: string; name: string; isActive: boolean }>;
  // AUT-12: the business's rules, for a "run another automation" step (same record type, never the rule itself)
  automations?: Array<{ id: string; name: string; entity: string; isActive: boolean; triggerType?: string }>;
};

type ReadFailure = { message: string; code?: string | null };

/**
 * Everything a rule may point at, from the user's own organization (RLS), for a
 * Server Action: a failed read of the reasons comes back as `error` (FXC-05), so
 * the action can answer with a message instead of throwing.
 */
export async function readLookups(orgId: string): Promise<{ data: Lookups; error: null } | { data: null; error: ReadFailure }> {
  const supabase = await createClient();
  let fields: Lookups["fields"];
  let payments: boolean;
  let quotes: boolean;
  let projects: boolean;
  let documents: boolean;
  let paymentLinks: boolean;
  let recurringBilling: boolean;
  let recurringAutoCharge: boolean;
  let sms: boolean;
  let whatsapp: boolean;
  let collection: boolean;
  let recordsPayments: boolean;
  let automationFlows: boolean;
  let hebrewDates: boolean;
  let aiAutomation: boolean;
  let aiSensitive: boolean;
  let callWebhook: boolean;
  let callWebhookAdmin: boolean;
  try {
    const [[lead, contact, company, deal], hasPayments, hasQuotes, hasDocuments, hasSms, context, granted, hasPaymentLinks, hasFlows, aiStatus, hasRecurring, hasAutoCharge, hasWhatsapp, hasCollection, hasHebrewDates, hasProjects] = await Promise.all([
      Promise.all((["lead", "contact", "company", "deal"] as const).map((type) => listFieldDefinitions(orgId, type))),
      orgHasFeature(orgId, "payments"),
      orgHasFeature(orgId, "quotes"),
      orgHasFeature(orgId, "documents"),
      orgHasFeature(orgId, "sms"),
      getOrgContext(orgId),
      getMyPermissions(orgId),
      orgHasFeature(orgId, "payment_links"),
      orgHasFeature(orgId, "automation_flows"),
      getAiAutomationStatus(orgId),
      orgHasFeature(orgId, "recurring_billing"),
      orgHasFeature(orgId, "recurring_auto_charge"),
      orgHasFeature(orgId, "whatsapp_inbox"),
      orgHasFeature(orgId, "collection"),
      orgHasFeature(orgId, "hebrew_dates"),
      orgHasFeature(orgId, "projects"),
    ]);
    // AUT-09: the step sends data out, so it is the owners' and admins' (as the destinations are), with api_access
    callWebhookAdmin = context.role === "owner" || context.role === "admin";
    callWebhook = callWebhookAdmin && (await orgHasFeature(orgId, "api_access"));
    fields = { lead, contact, company, deal };
    paymentLinks = hasPaymentLinks;
    recurringBilling = hasRecurring;
    recurringAutoCharge = hasAutoCharge;
    payments = hasPayments;
    quotes = hasQuotes;
    projects = hasProjects;
    documents = hasDocuments;
    sms = hasSms;
    whatsapp = hasWhatsapp;
    collection = hasCollection;
    automationFlows = hasFlows;
    hebrewDates = hasHebrewDates;
    aiAutomation = aiStatus.available;
    aiSensitive = aiStatus.sensitive;
    recordsPayments = canRecordPayments(context.role, granted);
  } catch (error) {
    return { data: null, error: { message: error instanceof Error ? error.message : "field definitions query failed" } };
  }
  const [statuses, sources, pipelines, stages, tags, members, teams, reasons, terms, templates, forms, smsTemplates, emailTemplates, rules, webhooks, waTemplates, projectTemplates] = await Promise.all([
    supabase.from("lead_statuses").select("id, name, kind").eq("organization_id", orgId).order("position"),
    supabase.from("lead_sources").select("id, name").eq("organization_id", orgId).eq("is_active", true).order("name"),
    supabase.from("pipelines").select("id, name").eq("organization_id", orgId).is("deleted_at", null).order("position"),
    supabase.from("stages").select("id, name, pipeline_id, kind").eq("organization_id", orgId).order("position"),
    listTags(orgId),
    listMembers(orgId),
    listTeams(orgId),
    supabase
      .from("disqualify_reasons")
      .select("id, name")
      .eq("organization_id", orgId)
      .eq("is_active", true)
      .order("position", { ascending: true })
      .order("created_at", { ascending: true }),
    getOrgTerms(orgId),
    quotes
      ? supabase.from("quote_templates").select("id, name").eq("organization_id", orgId).order("name").order("id").limit(1000)
      : Promise.resolve({ data: [] as Array<{ id: string; name: string }>, error: null }),
    // AUT-03: web forms only (a business card's or a site widget's form is not picked by name)
    supabase.from("forms").select("id, name").eq("organization_id", orgId).eq("kind", "form").order("name").order("id").limit(1000),
    supabase
      .from("message_templates")
      .select("id, name, message_type, is_active, body")
      .eq("organization_id", orgId)
      .eq("channel", "sms")
      .in("message_type", [...SMS_AUTOMATION_TYPES])
      // SGN-03 review M1: a template the system sends itself is never a rule's
      .is("notice_kind", null)
      .order("name")
      .order("id"),
    // AUT-08: the email templates a "send email" step may name
    supabase
      .from("message_templates")
      .select("id, name, message_type, is_active, subject, body")
      .eq("organization_id", orgId)
      .eq("channel", "email")
      .in("message_type", [...EMAIL_AUTOMATION_TYPES])
      .is("notice_kind", null)
      .order("name")
      .order("id"),
    // AUT-12: the rules a "run another automation" step may name
    supabase.from("automations").select("id, name, entity_type, is_active, trigger_type").eq("organization_id", orgId).order("name").order("id").limit(1000),
    // AUT-09: the destinations a "call webhook" step may name (at most 20 a business)
    supabase.from("webhooks").select("id, name, is_active").eq("organization_id", orgId).order("name").order("id").limit(100),
    // (821) א: the Cloud templates a "send WhatsApp" step may name (at most 100 a business)
    whatsapp
      ? supabase
          .from("whatsapp_cloud_templates")
          .select("id, name, language, category, status, variables, punch_card_kind, automatic_kind, meeting_link_button")
          .eq("organization_id", orgId)
          .order("name")
          .order("id")
          .limit(200)
      : Promise.resolve({ data: [] as Array<{
            id: string;
            name: string;
            language: string;
            category: string;
            status: string;
            variables: number;
            punch_card_kind: string | null;
            automatic_kind: string | null;
            meeting_link_button: boolean;
          }>,
          error: null,
        }),
    // AUT-02 (rest): the templates a "create project" step may name (at most 50 a business)
    projects
      ? supabase.from("project_templates").select("id, name, is_active").eq("organization_id", orgId).order("name").order("id").limit(200)
      : Promise.resolve({ data: [] as Array<{ id: string; name: string; is_active: boolean }>, error: null }),
  ]);
  if (reasons.error) {
    return { data: null, error: reasons.error };
  }
  if (templates.error) {
    return { data: null, error: templates.error };
  }
  if (forms.error) {
    return { data: null, error: forms.error };
  }
  if (smsTemplates.error) {
    return { data: null, error: smsTemplates.error };
  }
  if (emailTemplates.error) {
    return { data: null, error: emailTemplates.error };
  }
  if (rules.error) {
    return { data: null, error: rules.error };
  }
  if (webhooks.error) {
    return { data: null, error: webhooks.error };
  }
  if (waTemplates.error) {
    return { data: null, error: waTemplates.error };
  }
  if (projectTemplates.error) {
    return { data: null, error: projectTemplates.error };
  }
  return {
    data: {
      statuses: statuses.data ?? [],
      sources: sources.data ?? [],
      tags,
      pipelines: (pipelines.data ?? []).map((p) => ({
        id: p.id,
        name: p.name,
        stages: (stages.data ?? []).filter((s) => s.pipeline_id === p.id).map((s) => ({ id: s.id, name: s.name, kind: s.kind })),
      })),
      members: members.filter((m) => m.status === "active" && m.role !== "viewer").map((m) => ({ id: m.userId, name: m.name })),
      teams: teams.map((t) => ({ id: t.id, name: t.name })),
      reasons: reasons.data ?? [],
      fields,
      dealWord: terms.deal.singular,
      payments,
      quotes,
      documents,
      payment_links: paymentLinks,
      recurring_billing: recurringBilling,
      recurring_auto_charge: recurringAutoCharge,
      sms,
      canRecordPayments: recordsPayments,
      quoteTemplates: templates.data ?? [],
      projects,
      projectTemplates: (projectTemplates.data ?? []).map((t) => ({ id: t.id, name: t.name, isActive: t.is_active })),
      forms: forms.data ?? [],
      smsTemplates: (smsTemplates.data ?? []).map((t) => ({
        id: t.id,
        name: t.name,
        messageType: t.message_type,
        isActive: t.is_active,
        missing: cardUnfillableFields({ messageType: t.message_type, body: t.body }),
      })),
      emailTemplates: (emailTemplates.data ?? []).map((t) => ({
        id: t.id,
        name: t.name,
        messageType: t.message_type,
        isActive: t.is_active,
        missing: cardUnfillableFields({ messageType: t.message_type, subject: t.subject, body: t.body }),
      })),
      whatsapp,
      whatsappTemplates: (waTemplates.data ?? []).map((t) => ({
        id: t.id,
        name: t.name,
        category: t.category,
        status: t.status,
        variables: t.variables,
        // (884) ב: a template with the meeting link button is a meeting message the system sends, never an automation's
        system: t.punch_card_kind !== null || t.automatic_kind !== null || t.meeting_link_button,
        language: t.language,
      })),
      collection,
      automationFlows,
      hebrewDates,
      aiAutomation,
      aiSensitive,
      automations: (rules.data ?? []).map((r) => ({ id: r.id, name: r.name, entity: r.entity_type, isActive: r.is_active, triggerType: r.trigger_type })),
      callWebhook,
      ruleAdmin: callWebhookAdmin,
      webhooks: (webhooks.data ?? []).map((w) => ({ id: w.id, name: w.name, isActive: w.is_active })),
    },
    error: null,
  };
}

/** The same for a page: a failed read throws (FXC-05, error.tsx shows). */
export async function getLookups(orgId: string): Promise<Lookups> {
  return must(await readLookups(orgId), "automation lookups");
}

export type AutomationSummary = {
  id: string;
  name: string;
  isActive: boolean;
  templateKey: string | null;
  entity: string;
  triggerType: string;
  triggerConfig: Record<string, unknown>;
  conditions: Array<Record<string, unknown>>;
  actions: Array<Record<string, unknown>>;
  runs7d: number;
  failed7d: number;
  // PRM-01: who made the rule and who changed it last (server-set)
  createdBy: string | null;
  updatedBy: string | null;
  // RET-01 (64) ג: the business day a customer_dormant rule was switched on (server-set)
  dormantFrom: string | null;
};

function objects(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)) : [];
}

export async function listAutomations(orgId: string): Promise<AutomationSummary[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("automations")
    .select("id, name, is_active, template_key, entity_type, trigger_type, trigger_config, conditions, actions, created_by, updated_by, dormant_from")
    .eq("organization_id", orgId)
    .order("created_at", { ascending: false });
  if (error) {
    throw new Error(`automations query failed: ${errorCode(error)}`);
  }
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const counts = await Promise.all(
    data.map((row) =>
      Promise.all([
        supabase.from("automation_runs").select("id", { count: "exact", head: true }).eq("automation_id", row.id).gte("created_at", since),
        supabase
          .from("automation_runs")
          .select("id", { count: "exact", head: true })
          .eq("automation_id", row.id)
          .gte("created_at", since)
          .in("status", ["failed", "partial"]),
      ]),
    ),
  );
  return data.map((row, i) => ({
    id: row.id,
    name: row.name,
    isActive: row.is_active,
    templateKey: row.template_key,
    entity: row.entity_type,
    triggerType: row.trigger_type,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    dormantFrom: row.dormant_from,
    triggerConfig: row.trigger_config && typeof row.trigger_config === "object" && !Array.isArray(row.trigger_config) ? row.trigger_config : {},
    conditions: objects(row.conditions),
    actions: objects(row.actions),
    runs7d: counts[i][0].count ?? 0,
    failed7d: counts[i][1].count ?? 0,
  }));
}

export async function getAutomation(orgId: string, id: string): Promise<AutomationSummary | null> {
  const all = await listAutomations(orgId);
  return all.find((a) => a.id === id) ?? null;
}

export type RunItem = {
  id: string;
  status: string;
  entityType: string;
  entityId: string;
  createdAt: string;
  steps: Array<{
    action: string | null;
    status: string;
    error?: string;
    warning?: string;
    warnings?: string[];
    warningName?: string;
    warningCount?: number;
    attempt?: number;
    // AUT-10: a branch's chosen section (1..5, "else", "none"), a wait's end time, an until-wait's outcome
    branch?: number | string;
    until?: string;
    held?: boolean;
    // AUT-14: an AI step's state (queued, done, failed, refused) and its code
    ai?: string;
    aiCode?: string;
    // item 17: a classification shown only part of its field's options (the composer's budget)
    aiOptions?: { shown: number; total: number };
  }>;
  // AUT-06: retries of the failed steps
  retryCount: number;
  nextRetryAt: string | null;
  retryNote: string | null;
  // AUT-11: the version of the rule the run ran (null for a run logged before versions)
  versionNo: number | null;
};

export async function listRuns(orgId: string, automationId: string): Promise<RunItem[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("automation_runs")
    .select("id, status, entity_type, entity_id, created_at, steps, retry_count, next_retry_at, retry_note, version_no")
    .eq("organization_id", orgId)
    .eq("automation_id", automationId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) {
    throw new Error(`runs query failed: ${errorCode(error)}`);
  }
  return data.map((row) => ({
    id: row.id,
    status: row.status,
    entityType: row.entity_type,
    entityId: row.entity_id,
    createdAt: row.created_at,
    steps: objects(row.steps).map((s) => ({
      action: typeof s.action === "string" ? s.action : null,
      status: String(s.status ?? ""),
      error: typeof s.error === "string" ? s.error : undefined,
      warning: typeof s.warning === "string" ? s.warning : undefined,
      warnings: Array.isArray(s.warnings) ? s.warnings.filter((w): w is string => typeof w === "string") : undefined,
      warningName: typeof s.warning_name === "string" ? s.warning_name : undefined,
      warningCount: typeof s.warning_count === "number" ? s.warning_count : undefined,
      attempt: typeof s.attempt === "number" ? s.attempt : undefined,
      branch: typeof s.branch === "number" || typeof s.branch === "string" ? s.branch : undefined,
      until: typeof s.until === "string" ? s.until : undefined,
      held: typeof s.held === "boolean" ? s.held : undefined,
      ai: typeof s.ai === "string" ? s.ai : undefined,
      aiCode: typeof s.ai_code === "string" ? s.ai_code : undefined,
      aiOptions: aiOptionsOf(s.ai_options),
    })),
    retryCount: row.retry_count ?? 0,
    nextRetryAt: row.next_retry_at ?? null,
    retryNote: row.retry_note ?? null,
    versionNo: row.version_no ?? null,
  }));
}

/** AUT-11: the newest 20 versions of a rule, newest first (public.automation_versions; a failed read throws). */
export async function listVersions(orgId: string, automationId: string): Promise<AutomationVersion[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("automation_versions", { p_org: orgId, p_automation: automationId });
  if (error) {
    throw new Error(`automation versions query failed: ${errorCode(error)}`);
  }
  return parseVersions(data);
}

/** Recent records of a type, to pick one for a test run. */
export async function listTestRecords(orgId: string, entity: string): Promise<Array<{ id: string; name: string }>> {
  const supabase = await createClient();
  const table = RECORD_TYPES[entity as "lead"].table;
  if (!table) {
    return [];
  }
  const column = entity === "task" ? "title" : entity === "company" || entity === "deal" ? "name" : "full_name";
  const data = must(await supabase
    .from(table as "leads")
    .select(`id, ${column}`)
    .eq("organization_id", orgId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(30), "data");
  return ((data ?? []) as unknown as Array<Record<string, string | null>>).map((row) => ({ id: String(row.id), name: row[column] || "ללא שם" }));
}

/**
 * RET-01 (64) ג: how many customers of the kind are dormant already (managers of automations). Null when not allowed or when
 * the read fails: the page then simply does not ask (the rule keeps to customers who become dormant from now).
 */
export async function getDormantCount(orgId: string, kind: string): Promise<number | null> {
  if (kind !== "contact" && kind !== "company") return null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("dormant_customer_count", { p_org: orgId, p_kind: kind });
  if (error) {
    return null;
  }
  return typeof data === "number" ? data : null;
}

/** ADM-06: the ready-made rules, the platform's current version of each, in the platform's order. */
export async function listStoredAutomationTemplates(): Promise<StoredAutomationTemplate[]> {
  const supabase = await createClient();
  return parseStoredAutomationTemplates(must(await supabase.rpc("automation_templates_current"), "automation_templates_current"));
}
