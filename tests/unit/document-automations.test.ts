import { describe, expect, it } from "vitest";

import { fromDbRule, toDbRule } from "@/features/automations/convert";
import {
  ACTION_LABELS,
  DOC_TYPE_TRIGGERS,
  PREPARE_DOCUMENT_TYPES,
  docTypesProblem,
  TRIGGERS,
  actionOffered,
  actionsFor,
  triggerFeature,
  triggerFlags,
  triggerOffered,
} from "@/features/automations/definitions";
import { describeRule, STEP_ERRORS, STEP_WARNINGS, stepWarningText } from "@/features/automations/describe";
import type { Lookups } from "@/features/automations/queries";
import { ruleSchema } from "@/features/automations/schema";
import { DOCUMENT_TYPE_LABELS } from "@/features/documents/schema";
import { ISSUABLE_DOCUMENT_TYPES } from "@/features/invoicing/providers/types";
import { issueDocumentPath } from "@/features/invoicing/paths";
import { latestMigrationText } from "./helpers/migrations";

// DOC-18: the document triggers and the prepare_document step, against the engine's rules.

const base: Lookups = { statuses: [], sources: [], tags: [], pipelines: [], members: [], teams: [], reasons: [], fields: {}, payments: true, quotes: true, documents: true };
const store = (trigger: string, actions: unknown[], lookups: Lookups = base) =>
  toDbRule(ruleSchema.parse({ name: "כלל", trigger, conditions: [], actions }), lookups);

describe("document triggers (DOC-18)", () => {
  it("are deal and contact rules: issued needs documents, paid needs documents and payments", () => {
    const options = TRIGGERS.filter((t) => t.type === "document_issued" || t.type === "document_paid");
    expect(options.map((t) => t.key).sort()).toEqual(["contact:document_issued", "contact:document_paid", "deal:document_issued", "deal:document_paid"]);
    expect(triggerFeature("document_issued")).toBe("documents");
    expect(triggerFeature("document_paid")).toBe("documents");
    expect(triggerFlags("document_issued")).toEqual(["documents"]);
    expect(triggerFlags("document_paid")).toEqual(["documents", "payments"]);
    const paid = options.find((t) => t.key === "deal:document_paid")!;
    expect(triggerOffered(paid, { documents: true })).toBe(false);
    expect(triggerOffered(paid, { documents: true, payments: true })).toBe(true);
    expect(store("deal:document_paid", [{ type: "notify", to: "owner", title: "שולם" }], { ...base, payments: false })).toEqual(expect.stringContaining("תשלומים"));
    expect(store("deal:document_issued", [{ type: "notify", to: "owner", title: "הופק" }])).toMatchObject({ trigger_type: "document_issued", entity_type: "deal" });
  });

  it("mirror the engine's flag functions", () => {
    const flags = latestMigrationText("function app.automation_trigger_flags")!;
    expect(flags).toContain("when p_trigger = 'document_paid' then array['documents', 'payments']");
    const feature = latestMigrationText("function app.automation_trigger_feature")!;
    expect(feature).toContain("when p_trigger in ('document_issued', 'document_paid', 'credit_invoice_issued') then 'documents'");
  });
});

describe("the prepare_document step (DOC-18)", () => {
  it("is offered on deals and contacts only, with the documents key", () => {
    for (const entity of ["deal", "contact"] as const) expect(actionsFor(entity)).toContain("prepare_document");
    for (const entity of ["lead", "company", "task"] as const) expect(actionsFor(entity)).not.toContain("prepare_document");
    expect(actionOffered("prepare_document", { documents: true })).toBe(true);
    expect(actionOffered("prepare_document", { documents: false })).toBe(false);
    expect(actionOffered("prepare_document", { documents: false }, "prepare_document")).toBe(true);
    expect(ACTION_LABELS.prepare_document).toBeTruthy();
  });

  it("asks only for the issue page's types (= app.automation_prepare_document's list)", () => {
    expect([...PREPARE_DOCUMENT_TYPES]).toEqual([...ISSUABLE_DOCUMENT_TYPES]);
    const sql = latestMigrationText("function app.automation_prepare_document")!;
    expect(sql).toContain("p_type not in ('tax_invoice', 'tax_invoice_receipt', 'receipt', 'proforma')");
    for (const type of PREPARE_DOCUMENT_TYPES) expect(DOCUMENT_TYPE_LABELS[type]).toBeTruthy();
  });

  it("is stored, read back and described; a lead rule, a missing key or a bad type is refused", () => {
    const rule = store("deal:won", [{ type: "prepare_document", document_type: "tax_invoice" }]);
    expect(rule).toMatchObject({ actions: [{ type: "prepare_document", document_type: "tax_invoice" }] });
    expect(store("deal:won", [{ type: "prepare_document", document_type: "tax_invoice" }], { ...base, documents: false })).toEqual(expect.stringContaining("מסמכים"));
    expect(store("lead:created", [{ type: "prepare_document", document_type: "receipt" }])).toEqual(expect.stringContaining("עסקאות ולאנשי קשר"));
    expect(() => ruleSchema.parse({ name: "כלל", trigger: "deal:won", conditions: [], actions: [{ type: "prepare_document", document_type: "credit_invoice" }] })).toThrow();
    const saved = { name: "כלל", entity: "deal", triggerType: "deal_won", triggerConfig: {}, conditions: [], actions: [{ type: "prepare_document", document_type: "proforma" }] };
    const initial = fromDbRule(saved);
    expect(initial?.actions).toEqual([{ type: "prepare_document", document_type: "proforma" }]);
    const text = describeRule(
      { entity: "deal", triggerType: "deal_won", triggerConfig: {}, conditions: [], actions: [{ type: "prepare_document", document_type: "proforma" }] },
      base,
    );
    expect(text.actions[0]).toContain(DOCUMENT_TYPE_LABELS.proforma);
  });

  it("every error and warning of the step reads in Hebrew", () => {
    for (const error of ["a document is prepared on a deal or a contact", "the document type is invalid", "documents are not in the plan"]) {
      expect(STEP_ERRORS[error]).toBeTruthy();
    }
    const warning = "an open task to prepare this document already exists";
    expect(STEP_WARNINGS[warning]).toBeTruthy();
    expect(stepWarningText(warning)).toBe(STEP_WARNINGS[warning]);
    const sql = latestMigrationText("function app.automation_prepare_document")!;
    expect(sql).toContain(`'${warning}'`);
  });

  it("the task links to the issue page with the type chosen", () => {
    expect(issueDocumentPath("o1", "deal", "d1", "receipt")).toBe("/o/o1/documents/issue?from=deal&id=d1&type=receipt");
    expect(issueDocumentPath("o1", "contact", "c1")).toBe("/o/o1/documents/issue?from=contact&id=c1");
  });
});

describe("the document-type filter and the credit trigger (DOC-18, 471 ב, 468 ג)", () => {
  it("mirrors app.automation_doc_types and app.automation_doc_types_problem", () => {
    const sql = latestMigrationText("function app.automation_doc_types(")!;
    expect(sql).toContain("when 'document_issued' then array['tax_invoice', 'tax_invoice_receipt', 'receipt', 'proforma']");
    expect(sql).toContain("when 'document_paid' then array['tax_invoice', 'tax_invoice_receipt', 'proforma']");
    expect([...DOC_TYPE_TRIGGERS.document_issued!]).toEqual(["tax_invoice", "tax_invoice_receipt", "receipt", "proforma"]);
    expect([...DOC_TYPE_TRIGGERS.document_paid!]).toEqual(["tax_invoice", "tax_invoice_receipt", "proforma"]);
    expect(docTypesProblem("document_issued", undefined)).toBeNull();
    expect(docTypesProblem("document_issued", ["receipt"])).toBeNull();
    expect(docTypesProblem("document_paid", ["receipt"])).toBe("unknown");
    expect(docTypesProblem("document_issued", ["receipt", "receipt"])).toBe("repeated");
    expect(docTypesProblem("document_issued", [])).toBe("shape");
    expect(docTypesProblem("document_issued", "receipt")).toBe("shape");
    expect(docTypesProblem("document_recorded", ["receipt"])).toBe("not_allowed");
  });

  it("stores, reads back and describes the filter; a credit invoice has its own trigger without one", () => {
    const parse = (trigger: string, types?: string[]) =>
      ruleSchema.parse({ name: "כלל", trigger, conditions: [], actions: [{ type: "notify", to: "owner", title: "x" }], ...(types ? { trigger_doc_types: types } : {}) });
    expect(toDbRule(parse("deal:document_issued", ["receipt", "proforma"]), base)).toMatchObject({ trigger_config: { doc_types: ["receipt", "proforma"] } });
    expect(toDbRule(parse("deal:document_issued"), base)).toMatchObject({ trigger_config: {} });
    expect(toDbRule(parse("deal:document_paid", ["receipt"]), base)).toEqual("סוגי המסמכים שנבחרו אינם תקינים.");
    const initial = fromDbRule({ name: "כלל", entity: "deal", triggerType: "document_paid", triggerConfig: { doc_types: ["proforma"] }, conditions: [], actions: [] });
    expect(initial?.triggerDocTypes).toEqual(["proforma"]);
    const text = describeRule({ entity: "deal", triggerType: "document_paid", triggerConfig: { doc_types: ["proforma"] }, conditions: [], actions: [] }, base);
    expect(text.when).toContain(DOCUMENT_TYPE_LABELS.proforma);
    const credit = TRIGGERS.filter((t) => t.type === "credit_invoice_issued");
    expect(credit.map((t) => t.key).sort()).toEqual(["contact:credit_invoice_issued", "deal:credit_invoice_issued"]);
    expect(credit.every((t) => !t.docTypes)).toBe(true);
    expect(triggerFlags("credit_invoice_issued")).toEqual(["documents"]);
    const feature = latestMigrationText("function app.automation_trigger_feature")!;
    expect(feature).toContain("when p_trigger in ('document_issued', 'document_paid', 'credit_invoice_issued') then 'documents'");
  });
});
