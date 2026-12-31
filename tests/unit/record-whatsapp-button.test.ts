import { readFileSync } from "node:fs";
import { join } from "node:path";

import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// RVW-273 (b): MSG-07's "WhatsApp מהמערכת" on the conversation page is the record pages' SendWhatsAppButton (WA-03
// outbound). The button, its dialog's first paint and the action it calls, without a browser or a database.

const ORG = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";
const TEMPLATE = "33333333-3333-4333-8333-333333333333";

const getRecordWhatsAppSetup = vi.fn();
const rpc = vi.fn();
const actionContext = vi.fn();
const revalidatePath = vi.fn();

vi.mock("@/features/record-whatsapp/queries", () => ({ getRecordWhatsAppSetup }));
vi.mock("@/lib/action-context", () => ({ actionContext }));
vi.mock("next/cache", () => ({ revalidatePath }));

const { SendWhatsAppButton } = await import("@/features/record-whatsapp/components/send-whatsapp-button");
const { SendWhatsAppDialog } = await import("@/features/record-whatsapp/components/send-whatsapp-dialog");
const { sendRecordWhatsAppAction } = await import("@/features/record-whatsapp/actions");

const props = { orgId: ORG, kind: "lead" as const, recordId: LEAD, timeZone: "Asia/Jerusalem" };

beforeEach(() => {
  getRecordWhatsAppSetup.mockReset();
  rpc.mockReset();
  actionContext.mockReset();
  revalidatePath.mockReset();
  actionContext.mockResolvedValue({ ok: true, supabase: { rpc }, user: { id: "u1" } });
});

describe("the conversation page's WhatsApp send button", () => {
  it("shows nothing while the business cannot send or the record has no phone", async () => {
    getRecordWhatsAppSetup.mockResolvedValue(null);
    expect(await SendWhatsAppButton(props)).toBeNull();
    expect(getRecordWhatsAppSetup).toHaveBeenCalledWith(ORG, "lead", LEAD);
  });

  it("opens the dialog for the record with the setup's phone, window and templates (the approved filter: record-whatsapp-setup.test.ts)", async () => {
    getRecordWhatsAppSetup.mockResolvedValue({
      phone: "050-1234567",
      lastInboundAt: "2026-12-31T08:00:00Z",
      templates: [{ id: TEMPLATE, name: "תזכורת", language: "he", body: "שלום {{1}}", variables: 1, status: "approved", category: "utility" }],
    });
    const element = await SendWhatsAppButton(props);
    expect(isValidElement(element)).toBe(true);
    const el = element as ReactElement<Record<string, unknown>>;
    expect(el.type).toBe(SendWhatsAppDialog);
    expect(el.props).toEqual({
      orgId: ORG,
      kind: "lead",
      recordId: LEAD,
      phone: "050-1234567",
      lastInboundAt: "2026-12-31T08:00:00Z",
      templates: [{ id: TEMPLATE, name: "תזכורת", language: "he", body: "שלום {{1}}", variables: 1 }],
      timeZone: "Asia/Jerusalem",
    });
    // the first paint is the button only; the form is drawn when it opens
    const html = renderToStaticMarkup(el);
    expect(html).toContain("WhatsApp מהמערכת");
    expect(html).not.toContain("050-1234567");
  });

  it("the action refuses a bad kind or content before any database call", async () => {
    expect((await sendRecordWhatsAppAction(ORG, "company", LEAD, { text: "שלום" })).ok).toBe(false);
    expect((await sendRecordWhatsAppAction(ORG, "lead", LEAD, { text: "" })).ok).toBe(false);
    expect((await sendRecordWhatsAppAction(ORG, "lead", LEAD, { text: "x", templateId: TEMPLATE, variables: [] })).ok).toBe(false);
    expect(actionContext).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("queues free text or a template through public.whatsapp_send with the user's session", async () => {
    rpc.mockResolvedValue({ data: { paused: false }, error: null });
    const text = await sendRecordWhatsAppAction(ORG, "lead", LEAD, { text: "שלום" });
    expect(text.ok).toBe(true);
    expect(rpc).toHaveBeenLastCalledWith("whatsapp_send", { p_org: ORG, p_kind: "lead", p_record: LEAD, p_text: "שלום", p_template: null, p_variables: null });
    expect(revalidatePath).toHaveBeenCalled();

    rpc.mockResolvedValue({ data: { paused: true }, error: null });
    const template = await sendRecordWhatsAppAction(ORG, "contact", LEAD, { templateId: TEMPLATE, variables: ["דנה"] });
    expect(template).toMatchObject({ ok: true, message: expect.stringContaining("עצורה") });
    expect(rpc).toHaveBeenLastCalledWith("whatsapp_send", {
      p_org: ORG,
      p_kind: "contact",
      p_record: LEAD,
      p_text: null,
      p_template: TEMPLATE,
      p_variables: ["דנה"],
    });
  });

  it("a refusal from the database is a message, not a throw", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "P0001", message: "x", hint: "whatsapp:window_closed" } });
    expect((await sendRecordWhatsAppAction(ORG, "lead", LEAD, { text: "שלום" })).ok).toBe(false);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("is offered on the conversation page to who can write, for the conversation's record", () => {
    const page = readFileSync(join(__dirname, "../../src/app/o/[orgId]/inbox/[kind]/[recordId]/page.tsx"), "utf8");
    const button = '<SendWhatsAppButton orgId={orgId} kind={kind} recordId={recordId} timeZone={context.org.timeZone} />';
    // drawn once, inside the actions' `context.canWrite ? (…) : null` branch
    expect(page.split("<SendWhatsAppButton").length - 1).toBe(1);
    const start = page.indexOf("context.canWrite ? (");
    const end = page.indexOf(") : null", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const at = page.indexOf(button);
    expect(at > start && at < end).toBe(true);
  });
});
