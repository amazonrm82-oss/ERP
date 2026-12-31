import { beforeEach, describe, expect, it, vi } from "vitest";

// RVW-273 (b) follow-up: the conversation page's WhatsApp button offers only APPROVED Cloud templates. The real
// getRecordWhatsAppSetup, with the user's Supabase client and the template list faked.

const ORG = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";

type Result = { data: unknown; error: unknown };
const tables: Record<string, Result> = {};
let ready: Result = { data: { ready: true }, error: null };

function chain(result: Result) {
  const builder: Record<string, unknown> = {};
  const self = new Proxy(builder, {
    get(_t, prop) {
      if (prop === "then") return (resolve: (r: Result) => unknown) => resolve(result);
      if (prop === "maybeSingle") return () => Promise.resolve(result);
      return () => self;
    },
  });
  return self;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async () => ready,
    from: (table: string) => chain(tables[table] ?? { data: null, error: null }),
  }),
}));
const listCloudTemplates = vi.fn();
vi.mock("@/features/whatsapp/cloud/template-queries", () => ({ listCloudTemplates }));

const { getRecordWhatsAppSetup } = await import("@/features/record-whatsapp/queries");

const template = (id: string, status: string) => ({ id, name: `t-${status}`, language: "he", category: "utility", body: "שלום", variables: 0, status });

beforeEach(() => {
  ready = { data: { ready: true }, error: null };
  tables.leads = { data: { id: LEAD, phone: "050-1234567", phone_e164: "+972501234567" }, error: null };
  tables.messages = { data: [{ occurred_at: "2026-12-31T08:00:00Z" }], error: null };
  listCloudTemplates.mockReset();
  listCloudTemplates.mockResolvedValue([
    template("a", "approved"),
    template("b", "draft"),
    template("c", "pending"),
    template("d", "rejected"),
    template("e", "approved"),
  ]);
});

describe("the record's WhatsApp setup", () => {
  it("lists only approved templates, with the record's phone and newest inbound message", async () => {
    const setup = await getRecordWhatsAppSetup(ORG, "lead", LEAD);
    expect(setup?.templates.map((t) => t.id)).toEqual(["a", "e"]);
    expect(setup).toMatchObject({ phone: "050-1234567", lastInboundAt: "2026-12-31T08:00:00Z" });
  });

  it("offers nothing while the business cannot send, or the record has no phone", async () => {
    ready = { data: { ready: false }, error: null };
    expect(await getRecordWhatsAppSetup(ORG, "lead", LEAD)).toBeNull();
    ready = { data: { ready: true }, error: null };
    tables.leads = { data: { id: LEAD, phone: null, phone_e164: null }, error: null };
    expect(await getRecordWhatsAppSetup(ORG, "lead", LEAD)).toBeNull();
  });

  it("a failed read of the window shows it as closed", async () => {
    tables.messages = { data: null, error: { code: "57014" } };
    expect((await getRecordWhatsAppSetup(ORG, "lead", LEAD))?.lastInboundAt).toBeNull();
  });
});
