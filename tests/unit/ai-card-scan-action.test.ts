import { beforeEach, describe, expect, it, vi } from "vitest";

import { CARD_SCAN_MAX_BYTES, CARD_SCAN_TEXTS } from "@/features/ai/card-scan-ai";
import { FAKE_CARD_SCAN_ANSWER } from "@/features/ai/providers/fake";

// BIZ-06 (review L6): scanCardAction itself refuses before any credit is taken (runAiAction is the only path to
// ai_credit_take), and reads the answer into proposals when everything holds.

const ORG = "11111111-1111-4111-8111-111111111111";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

const rpc = vi.fn();
const runAiAction = vi.fn();
let org = { canWrite: true };
let modules = { leads: true };
let mayCreate: boolean | null = true;

vi.mock("server-only", () => ({}));
vi.mock("@/lib/action-context", () => ({ actionContext: async () => ({ ok: true, supabase: { rpc }, user: { id: "u1" } }) }));
vi.mock("@/features/shell/queries", () => ({ getOrgContext: async () => org }));
vi.mock("@/features/modules/queries", () => ({ getOrgModules: async () => modules }));
vi.mock("@/features/custom-fields/queries", () => ({ listFieldDefinitions: async () => [] }));
vi.mock("@/features/ai/card-scan-server", () => ({ cardScanCreateAllowed: async () => mayCreate, cardScanBusinessContacts: async () => null, cardScanOffered: async () => true }));
vi.mock("@/features/ai/run-server", () => ({ runAiAction }));

const { scanCardAction } = await import("@/features/ai/card-scan-actions");

function form(bytes: Uint8Array<ArrayBuffer>, type: string) {
  const data = new FormData();
  data.set("image", new File([bytes], "card", { type }));
  return data;
}

beforeEach(() => {
  rpc.mockReset();
  runAiAction.mockReset();
  runAiAction.mockResolvedValue({ ok: true, text: FAKE_CARD_SCAN_ANSWER, trimmed: false, cut: false });
  org = { canWrite: true };
  modules = { leads: true };
  mayCreate = true;
});

function refusedBeforeCredit() {
  expect(runAiAction).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
}

describe("scanCardAction refuses before any credit", () => {
  it("a type outside jpeg/png/webp", async () => {
    expect(await scanCardAction(ORG, "lead", form(JPEG, "image/heic"))).toEqual({ ok: false, message: CARD_SCAN_TEXTS.badType });
    expect(await scanCardAction(ORG, "lead", form(JPEG, "application/pdf"))).toEqual({ ok: false, message: CARD_SCAN_TEXTS.badType });
    refusedBeforeCredit();
  });

  it("an image over the cap", async () => {
    const big = new Uint8Array(CARD_SCAN_MAX_BYTES + 1);
    big.set(JPEG);
    expect(await scanCardAction(ORG, "lead", form(big, "image/jpeg"))).toEqual({ ok: false, message: CARD_SCAN_TEXTS.tooLarge });
    refusedBeforeCredit();
  });

  it("bytes that are not the claimed type", async () => {
    const svg = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>");
    expect(await scanCardAction(ORG, "lead", form(svg, "image/png"))).toEqual({ ok: false, message: CARD_SCAN_TEXTS.badType });
    refusedBeforeCredit();
  });

  it("a lead while the leads module is off (a contact still scans)", async () => {
    modules = { leads: false };
    expect(await scanCardAction(ORG, "lead", form(JPEG, "image/jpeg"))).toEqual({ ok: false, message: CARD_SCAN_TEXTS.leadsOff });
    refusedBeforeCredit();
    expect((await scanCardAction(ORG, "contact", form(JPEG, "image/jpeg"))).ok).toBe(true);
  });

  it("no write right", async () => {
    org = { canWrite: false };
    expect(await scanCardAction(ORG, "contact", form(JPEG, "image/jpeg"))).toEqual({ ok: false, message: CARD_SCAN_TEXTS.notAllowed });
    refusedBeforeCredit();
  });

  it("a custom role without create for the kind, or a role that cannot be read", async () => {
    mayCreate = false;
    expect(await scanCardAction(ORG, "lead", form(JPEG, "image/jpeg"))).toEqual({ ok: false, message: CARD_SCAN_TEXTS.notAllowed });
    mayCreate = null;
    expect(await scanCardAction(ORG, "lead", form(JPEG, "image/jpeg"))).toEqual({ ok: false, message: CARD_SCAN_TEXTS.roleCheckFailed });
    refusedBeforeCredit();
  });

  it("bad arguments", async () => {
    expect((await scanCardAction(ORG, "deal", form(JPEG, "image/jpeg"))).ok).toBe(false);
    expect((await scanCardAction(ORG, "lead", new FormData())).ok).toBe(false);
    refusedBeforeCredit();
  });
});

describe("scanCardAction when everything holds", () => {
  it("one card_scan action with the image, and the answer read into proposals", async () => {
    const result = await scanCardAction(ORG, "lead", form(JPEG, "image/jpeg"));
    expect(runAiAction).toHaveBeenCalledTimes(1);
    const [orgId, action, , options] = runAiAction.mock.calls[0];
    expect([orgId, action]).toEqual([ORG, "card_scan"]);
    expect(options.image).toEqual({ mediaType: "image/jpeg", base64: Buffer.from(JPEG).toString("base64") });
    expect(result.ok && result.data?.proposals.map((p) => p.key)).toEqual(["full_name", "phone", "email", "company_name"]);
  });

  it("an answer with nothing usable says so", async () => {
    runAiAction.mockResolvedValue({ ok: true, text: "{}", trimmed: false, cut: false });
    expect(await scanCardAction(ORG, "contact", form(JPEG, "image/jpeg"))).toEqual({ ok: false, message: CARD_SCAN_TEXTS.none });
  });
});
