import { describe, expect, it } from "vitest";

import { actionsMissingReason, fromDbRule, REASON_REQUIRED, toDbRule } from "@/features/automations/convert";
import type { Lookups } from "@/features/automations/queries";
import { RETIRED_STEP_WARNINGS, STEP_WARNINGS, stepWarningText } from "@/features/automations/describe";
import { ruleSchema } from "@/features/automations/schema";
import { latestMigrationText } from "./helpers/migrations";

// RVW-9 (owner, 12 October 2026): an automation that makes a lead "not relevant" gives a reason from the list.
const OPEN = "11111111-1111-4111-8111-111111111111";
const DISQ = "22222222-2222-4222-8222-222222222222";
const REASON = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";

const lookups: Lookups = {
  statuses: [
    { id: OPEN, name: "בטיפול", kind: "open" },
    { id: DISQ, name: "לא רלוונטי", kind: "disqualified" },
  ],
  sources: [],
  tags: [],
  pipelines: [],
  members: [],
  teams: [],
  reasons: [{ id: REASON, name: "יקר מדי" }],
  fields: {},
};

const rule = (action: Record<string, unknown>) => ({ name: "בדיקה", trigger: "lead:created", conditions: [], actions: [action] });
const build = (action: Record<string, unknown>, l: Lookups = lookups) => {
  const parsed = ruleSchema.safeParse(rule(action));
  if (!parsed.success) return `schema: ${parsed.error.issues[0]?.message}`;
  return toDbRule(parsed.data, l);
};

describe("set_lead_status and the not-relevant reason", () => {
  it("the schema takes an optional reason id and refuses one that is not an id", () => {
    expect(ruleSchema.safeParse(rule({ type: "set_lead_status", status_id: DISQ })).success).toBe(true);
    expect(ruleSchema.safeParse(rule({ type: "set_lead_status", status_id: DISQ, reason_id: REASON })).success).toBe(true);
    expect(ruleSchema.safeParse(rule({ type: "set_lead_status", status_id: DISQ, reason_id: "יקר מדי" })).success).toBe(false);
  });

  it("a not-relevant status needs a reason from the active list", () => {
    expect(build({ type: "set_lead_status", status_id: DISQ })).toBe(REASON_REQUIRED);
    expect(build({ type: "set_lead_status", status_id: DISQ, reason_id: OTHER })).toMatch(/כבר לא ברשימה/);
    const ok = build({ type: "set_lead_status", status_id: DISQ, reason_id: REASON });
    expect(typeof ok === "object" && ok.actions).toEqual([{ type: "set_lead_status", status_id: DISQ, reason_id: REASON }]);
  });

  it("while the organization has no reasons, the rule saves without one (owner, 13 October 2026)", () => {
    const empty = { ...lookups, reasons: [] };
    const none = build({ type: "set_lead_status", status_id: DISQ }, empty);
    expect(typeof none === "object" && none.actions).toEqual([{ type: "set_lead_status", status_id: DISQ }]);
    // a stale reason sent by an old screen is dropped, not saved
    const stale = build({ type: "set_lead_status", status_id: DISQ, reason_id: REASON }, empty);
    expect(typeof stale === "object" && stale.actions).toEqual([{ type: "set_lead_status", status_id: DISQ }]);
    // once the list has reasons, a new or edited rule needs one again
    expect(build({ type: "set_lead_status", status_id: DISQ })).toBe(REASON_REQUIRED);
  });

  it("another status needs no reason and drops one that was sent", () => {
    const ok = build({ type: "set_lead_status", status_id: OPEN, reason_id: REASON });
    expect(typeof ok === "object" && ok.actions).toEqual([{ type: "set_lead_status", status_id: OPEN }]);
  });

  it("editing a saved rule brings its reason back into the builder", () => {
    const initial = fromDbRule({
      name: "x",
      entity: "lead",
      triggerType: "created",
      triggerConfig: {},
      conditions: [],
      actions: [{ type: "set_lead_status", status_id: DISQ, reason_id: REASON }],
    });
    expect(initial?.actions[0]).toEqual({ type: "set_lead_status", status_id: DISQ, reason_id: REASON });
  });

  it("finds the saved actions that still need a reason (the reminder)", () => {
    const actions = [
      { type: "set_lead_status", status_id: DISQ },
      { type: "set_lead_status", status_id: DISQ, reason_id: REASON },
      { type: "set_lead_status", status_id: DISQ, reason_id: OTHER },
      { type: "set_lead_status", status_id: OPEN },
      { type: "notify", to: "owner", title: "x" },
    ];
    expect(actionsMissingReason(actions, lookups)).toEqual([0, 2]);
    // nothing to pick while the list is empty: no reminder
    expect(actionsMissingReason(actions, { ...lookups, reasons: [] })).toEqual([]);
  });
});

// app.automation_send_sms's body, in the latest migration that defines it
function smsStepSql(): string {
  const sql = latestMigrationText("create or replace function app.automation_send_sms")!;
  const start = sql.indexOf("create or replace function app.automation_send_sms");
  return sql.slice(start, sql.indexOf("$$;", sql.indexOf("as $$", start)));
}

// (821) א: app.automation_send_whatsapp's body, and the service-only rule's warnings (backlog 19), which the SMS, email and
// WhatsApp steps answer through app.automation_service_only_warning
function whatsappStepSql(): string {
  const sql = latestMigrationText("create or replace function app.automation_send_whatsapp")!;
  const start = sql.indexOf("create or replace function app.automation_send_whatsapp");
  return sql.slice(start, sql.indexOf("$$;", sql.indexOf("as $$", start)));
}
function serviceOnlyWarningSql(): string {
  const sql = latestMigrationText("create or replace function app.automation_service_only_warning")!;
  const start = sql.indexOf("create or replace function app.automation_service_only_warning");
  return sql.slice(start, sql.indexOf("$$;", sql.indexOf("as $$", start)));
}

// AUT-08: app.automation_send_email's body, in the latest migration that defines it
function emailStepSql(): string {
  const sql = latestMigrationText("create or replace function app.automation_send_email")!;
  const start = sql.indexOf("create or replace function app.automation_send_email");
  return sql.slice(start, sql.indexOf("$$;", sql.indexOf("as $$", start)));
}

// AUT-12: app.automation_run_other's body (the run_automation step), in the latest migration that defines it
function runOtherStepSql(): string {
  const sql = latestMigrationText("create or replace function app.automation_run_other")!;
  const start = sql.indexOf("create or replace function app.automation_run_other");
  return sql.slice(start, sql.indexOf("$$;", sql.indexOf("as $$", start)));
}

function prepareDocumentStepSql(): string {
  const sql = latestMigrationText("create or replace function app.automation_prepare_document")!;
  const start = sql.indexOf("create or replace function app.automation_prepare_document");
  return sql.slice(start, sql.indexOf("$$;", sql.indexOf("as $$", start)));
}

// AUT-02 (rest): app.automation_create_project answers its step entry, with a warning when it makes nothing or no owner
function createProjectStepSql(): string {
  const sql = latestMigrationText("create or replace function app.automation_create_project(")!;
  const start = sql.indexOf("create or replace function app.automation_create_project(");
  return sql.slice(start, sql.indexOf("$$;", sql.indexOf("as $$", start)));
}

// AUT-14: app.automation_ai_step answers its step entry with a warning when it queues nothing
function aiStepSql(): string {
  const sql = latestMigrationText("create or replace function app.automation_ai_step(")!;
  const start = sql.indexOf("create or replace function app.automation_ai_step(");
  return sql.slice(start, sql.indexOf("$$;", sql.indexOf("as $$", start)));
}

// AUT-09: app.automation_call_webhook answers its step warning (the loop guard; null = none)
function callWebhookStepSql(): string {
  const sql = latestMigrationText("create or replace function app.automation_call_webhook(")!;
  const start = sql.indexOf("create or replace function app.automation_call_webhook(");
  return sql.slice(start, sql.indexOf("$$;", sql.indexOf("as $$", start)));
}

function aiStepSkipsSql(): string {
  const sql = latestMigrationText("create or replace function app.ai_step_session_skips(")!;
  const start = sql.indexOf("create or replace function app.ai_step_session_skips(");
  return sql.slice(start, sql.indexOf("$$;", sql.indexOf("as $$", start)));
}

describe("run log warnings", () => {
  it("every warning the engine writes has a Hebrew text (the latest app.run_automation_actions)", () => {
    // the newest migration that redefines the engine's action runner (0095, then HEB-03, then HEB-08 and its follow-up)
    const sql = latestMigrationText("create or replace function app.run_automation_actions")!;
    // a create_quote step gathers its warnings in a list (AUT-02 follow-up): v_warnings := v_warnings || '<key>'::text
    const written = [
      ...[...sql.matchAll(/v_warning := '([^']+)'/g)].map((m) => m[1]),
      ...[...sql.matchAll(/v_warnings := v_warnings \|\| '((?:[^']|'')+)'::text/g)].map((m) => m[1].replaceAll("''", "'")),
      // SMS-02: app.automation_send_sms answers its step warning (null = none), which the send_sms branch writes
      ...[...smsStepSql().matchAll(/return (?:case when [^\n]* then )?'((?:[^']|'')+)'/g)].map((m) => m[1].replaceAll("''", "'")),
      // AUT-08: app.automation_send_email answers its step warning the same way
      ...[...emailStepSql().matchAll(/return (?:case when [^\n]* then )?'((?:[^']|'')+)'/g)].map((m) => m[1].replaceAll("''", "'")),
      // DOC-18: app.automation_prepare_document answers its step warning the same way
      ...[...prepareDocumentStepSql().matchAll(/return '((?:[^']|'')+)'/g)].map((m) => m[1].replaceAll("''", "'")),
      // AUT-12: app.automation_run_other answers the run_automation step with its warning
      ...[...runOtherStepSql().matchAll(/'warning', '((?:[^']|'')+)'/g)].map((m) => m[1].replaceAll("''", "'")),
      // AUT-14: app.automation_ai_step's warnings (nothing queued) and its "already queued" entry
      ...[...aiStepSql().matchAll(/v_warning := '([^']+)'/g)].map((m) => m[1]),
      ...[...aiStepSql().matchAll(/'warning', '((?:[^']|'')+)'/g)].map((m) => m[1].replaceAll("''", "'")),
      // AUT-09: app.automation_call_webhook answers its step warning the same way
      ...[...callWebhookStepSql().matchAll(/return '((?:[^']|'')+)'/g)].map((m) => m[1].replaceAll("''", "'")),
      // (821) א: app.automation_send_whatsapp answers its step warning the same way
      ...[...whatsappStepSql().matchAll(/return (?:case when [^\n]* then )?'((?:[^']|'')+)'/g)].map((m) => m[1].replaceAll("''", "'")),
      // backlog 19: the service-only rule's warnings (own trigger or the run's chain)
      ...[...serviceOnlyWarningSql().matchAll(/then '((?:[^']|'')+)'/g)].map((m) => m[1].replaceAll("''", "'")),
      // AUT-02 (rest): app.automation_create_project's warnings (nothing made, or no usable owner)
      ...[...createProjectStepSql().matchAll(/'warning', '((?:[^']|'')+)'/g)].map((m) => m[1].replaceAll("''", "'")),
      ...[...createProjectStepSql().matchAll(/v_warning := '([^']+)'/g)].map((m) => m[1]),
      // AUT-14 (719) ב: a later step of a run with a session after a queued AI step is logged as not run
      ...[...aiStepSkipsSql().matchAll(/'warning', '((?:[^']|'')+)'/g)].map((m) => m[1].replaceAll("''", "'")),
    ];
    expect([...new Set(written)].sort()).toEqual([
      // AUT-14: an AI step that queued nothing (AI off, not open yet, the business read-only, the automations' cap spent) or
      // was already queued in this run
      "AI is not open yet",
      "AI is switched off in this business",
      // (821) א: one WhatsApp per rule and record a business day
      "a WhatsApp was already sent today by this rule",
      // AUT-09: the call_webhook step's loop guard
      "a call to this destination is already waiting",
      // LNK-05 (owner (416) א): a payment link rule's template is judged again at send time
      "a payment link rule sends a service template only",
      // AUT-02 (rest): a create_project step made nothing (this rule's project for the record still exists)
      "a project from this rule already exists for this record",
      // owner (836) ד: a recurring charge rule's template is judged again at send time, the same way
      "a recurring charge rule sends a service template only",
      // backlog 19: a rule its chain's payment rule started, the same way
      "a rule started by a payment rule sends a service template only",
      // SMS-02 (review F4): one SMS per rule and record a business day
      "an SMS was already sent today by this rule",
      // AUT-08: one email per rule and record a business day
      "an email was already sent today by this rule",
      // DOC-18: app.automation_prepare_document makes one open task per record and document type
      "an open task to prepare this document already exists",
      // AUT-12 (582) ב: the run_automation step past depth 3
      "automation chain too deep",
      // SMS-02: a send_sms step queued while customer sending is paused (HEB-09)
      "customer sending is paused",
      "no reason is set",
      "runs only in an automatic run, after the AI result",
      "sensitive mode is on in this business",
      "some lines were not copied",
      "some template lines were skipped",
      "the AI credits of automations are used up",
      "the AI service was not available in the last day",
      "the AI step was already queued in this run",
      // AUT-12: the run_automation step
      "the automation to run did not run: its conditions do not hold",
      "the automation to run had steps that failed",
      "the automation to run is already in this chain",
      "the automation to run stopped at a wait",
      "the business cannot write",
      "the business-day offset is invalid",
      // owner (896) ב: a collection WhatsApp step while the customer has no open debt (nothing queued)
      "the customer has no open debt",
      "the customer is on hold",
      "the customer's company is on hold",
      // AUT-02 (rest): a deal rule's project, as the manual path (a won deal without a project)
      "the deal already has a project",
      "the deal is not won, no project was made",
      // SEG-02 / DQL-04: an automation fills only an empty first source
      "the first source is already set",
      "the owner is away, the lead has no owner",
      "the reason no longer exists",
      "the record owner is not usable, the project has no owner",
      "the record owner is not usable, the quote has no owner",
      // AUT-01 part B: a set_field step's relative date
      "the relative date is invalid",
      "the requested owner is away, the lead stays with its owner",
      // SMS-02 review (7): a button press counts in the presser's 30 SMS an hour
      "too many SMS this hour by the person who pressed",
      // (821) א: a button press counts in the presser's 60 WhatsApp messages an hour
      "too many WhatsApp messages this hour by the person who pressed",
      // AUT-09: the call_webhook step's hourly cap per rule and record
      "too many calls for this record",
      // AUT-08: a button press counts in the presser's 30 emails an hour
      "too many emails this hour by the person who pressed",
    ]);
    for (const warning of written) {
      expect(STEP_WARNINGS[warning]).toBeTruthy();
    }
    // a retired warning keeps its text for the runs logged before (and the engine must not write it any more)
    for (const retired of RETIRED_STEP_WARNINGS) expect(written).not.toContain(retired);
    expect(
      Object.keys(STEP_WARNINGS)
        .filter((key) => !RETIRED_STEP_WARNINGS.includes(key))
        .sort(),
    ).toEqual([...new Set(written)].sort());
  });

  it("the kept-owner warning names the owner the engine stored (HEB-08, owner's wording)", () => {
    expect(stepWarningText("the requested owner is away, the lead stays with its owner", "דנה כהן")).toBe(
      "האחראי המבוקש נעדר, הליד נשאר אצל דנה כהן",
    );
    // an old entry without a name still reads as a sentence
    expect(stepWarningText("the requested owner is away, the lead stays with its owner")).toBe(
      "האחראי המבוקש נעדר, הליד נשאר אצל האחראי הנוכחי",
    );
    expect(stepWarningText("the owner is away, the lead has no owner", "דנה")).toBe("האחראי נעדר, הליד נכנס בלי אחראי");
    expect(stepWarningText("something new")).toBe("something new");
  });
});
