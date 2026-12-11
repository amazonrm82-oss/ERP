import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, defaultPipeline, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

const MARK = "סיכום AI";

/**
 * AI-03, owner's answer (702) ב: a summary the person saves is an 'ai_summary' entry by the person, first line "סיכום AI".
 * A person's note on the timeline (share_note's pattern), never contact and never activity; it may be private (review H2).
 */
describe("AI summary note (AI-03, 702 ב)", () => {
  let owner: U, rep: U, other: U, viewer: U, outsider: U;
  let org: string;

  const save = (who: U, column: "lead_id" | "contact_id" | "deal_id", id: string, body = `${MARK}\n\nהלקוחה ביקשה הצעה.`, priv = false, o = org) =>
    asUser(who.id, async (q) =>
      (
        await q<{ id: string }>(`insert into public.activities (organization_id, type, body, ${column}, is_private) values ($1, 'ai_summary', $2, $3, $4) returning id`, [
          o,
          body,
          id,
          priv,
        ])
      ).rows[0].id,
    );

  beforeAll(async () => {
    owner = await createUser("aisum-owner");
    org = await createOrg(owner.id, "עסק הסיכומים");
    rep = await addMember(org, owner.id, "member", "aisum-rep");
    other = await addMember(org, owner.id, "member", "aisum-other");
    viewer = await addMember(org, owner.id, "viewer", "aisum-viewer");
    outsider = await createUser("aisum-outsider");
    await createOrg(outsider.id, "עסק זר");
  });

  it("is written by the person with the mark; the mark is kept on every edit and an author is required", async () => {
    const lead = await insertLead(rep.id, org, { owner_id: rep.id });
    const id = await save(rep, "lead_id", lead);
    expect(await asAdmin(async (q) => (await q("select type, created_by from public.activities where id = $1", [id])).rows[0])).toEqual({ type: "ai_summary", created_by: rep.id });
    expect((await pgError(save(rep, "lead_id", lead, "סתם טקסט"))).hint).toBe("ai_summary:mark");
    expect((await pgError(save(rep, "lead_id", lead, `שלום\n${MARK}`))).hint).toBe("ai_summary:mark");
    // an edit that removes the mark is refused; one that keeps it passes
    expect((await pgError(asUser(rep.id, (q) => q("update public.activities set body = 'בלי סימון' where id = $1", [id])))).hint).toBe("ai_summary:mark");
    expect(await asUser(rep.id, async (q) => (await q("update public.activities set body = $2 where id = $1", [id, `${MARK}\nמתוקן`])).rowCount)).toBe(1);
    expect(
      (await pgError(asAdmin((q) => q("insert into public.activities (organization_id, type, body, lead_id) values ($1, 'ai_summary', $2, $3)", [org, MARK, lead])))).hint,
    ).toBe("ai_summary:mark");
  });

  it("anyone who may write a note there writes one; a viewer and an outsider do not", async () => {
    const lead = await insertLead(rep.id, org, { owner_id: rep.id });
    expect(await save(other, "lead_id", lead)).toMatch(/^[0-9a-f-]{36}$/);
    expect((await pgError(save(viewer, "lead_id", lead))).code).toBe("42501");
    expect((await pgError(save(outsider, "lead_id", lead))).code).toBe("42501");
    // the author deletes it like a note; another member does not
    const id = await save(rep, "lead_id", lead);
    expect(await asUser(other.id, async (q) => (await q("delete from public.activities where id = $1", [id])).rowCount)).toBe(0);
    expect(await asUser(rep.id, async (q) => (await q("delete from public.activities where id = $1", [id])).rowCount)).toBe(1);
  });

  it("may be private: only its author and owners/admins read it; other types still may not be", async () => {
    const lead = await insertLead(rep.id, org, { owner_id: rep.id });
    const id = await save(rep, "lead_id", lead, `${MARK}\nפרטי`, true);
    expect(await asUser(rep.id, (q) => count(q, "select 1 from public.activities where id = $1", [id]))).toBe(1);
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.activities where id = $1", [id]))).toBe(1);
    expect(await asUser(other.id, (q) => count(q, "select 1 from public.activities where id = $1", [id]))).toBe(0);
    for (const type of ["share_note", "call"]) {
      const body = type === "share_note" ? "שותף מהטלפון" : "שיחה";
      expect(
        (await pgError(asUser(rep.id, (q) => q("insert into public.activities (organization_id, type, body, lead_id, is_private) values ($1, $2, $3, $4, true)", [org, type, body, lead])))).code,
      ).toBe("23514");
    }
    const validated = await asAdmin(async (q) => (await q<{ v: boolean }>("select convalidated as v from pg_constraint where conname = 'activities_private_types'")).rows[0].v);
    expect(validated).toBe(true);
  });

  it("is never contact: the lead keeps waiting and its contact times stay empty", async () => {
    const fresh = await createUser("aisum-fresh");
    const freshOrg = await createOrg(fresh.id, "עסק חדש לסיכומים");
    const token = await asUser(fresh.id, async (q) =>
      (await q<{ token: string }>("insert into public.forms (organization_id, kind, name, owner_id) values ($1, 'webhook', 'אתר', $2) returning token", [freshOrg, fresh.id])).rows[0].token,
    );
    const lead = await asService(
      async (q) => (await q<{ r: { lead_id: string } }>("select public.intake_submit($1, 'webhook', $2) as r", [token, JSON.stringify({ full_name: "פונה", phone: "0501234567" })])).rows[0].r.lead_id,
    );
    const waiting = async () =>
      (await asUser(fresh.id, async (q) => (await q<{ r: { leads: { id: string }[] } }>("select public.report_money_waiting($1) as r", [freshOrg])).rows[0].r)).leads.map((l) => l.id);
    await save(fresh, "lead_id", lead, `${MARK}\nפנייה חדשה`, false, freshOrg);
    expect(await asAdmin(async (q) => (await q("select last_contacted_at, first_contacted_at from public.leads where id = $1", [lead])).rows[0])).toEqual({
      last_contacted_at: null,
      first_contacted_at: null,
    });
    expect(await asAdmin((q) => count(q, "select 1 from app.org_activation where organization_id = $1", [freshOrg]))).toBe(0);
    expect(await waiting()).toContain(lead);
    expect(await asAdmin((q) => count(q, "select 1 where 'ai_summary' = any (app.contact_types())"))).toBe(0);
  });

  it("is not activity for the 'no activity' rule facts or a deal's last activity", async () => {
    const quiet = await insertLead(owner.id, org, { full_name: "שקט" });
    const facts = () =>
      asAdmin(async (q) => (await q<{ f: unknown }>("select app.automation_run_facts('no_activity', '{\"days\": 3}', 'lead', $1, $2, 'noact:ai') as f", [org, quiet])).rows[0].f);
    const before = await facts();
    await save(owner, "lead_id", quiet);
    expect(await facts()).toEqual(before);

    const { pipelineId, stages } = await defaultPipeline(org);
    const deal = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה', $2, $3) returning id", [org, pipelineId, stages.find((s) => s.kind === "open")!.id])).rows[0].id,
    );
    await save(owner, "deal_id", deal);
    const attention = async () =>
      (await asUser(owner.id, async (q) => (await q<{ l: string | null }>("select last_activity_at as l from app.deal_attention_rows($1, null, null, 14, array[$2::uuid])", [org, deal])).rows[0])).l;
    expect(await attention()).toBeNull();
  });

  it("is a note for followers (a public one only) and for search", async () => {
    const lead = await insertLead(rep.id, org, { full_name: "מעקב סיכום", owner_id: rep.id });
    await asUser(other.id, (q) => q("insert into public.record_followers (organization_id, lead_id) values ($1, $2)", [org, lead]));
    const told = () => asAdmin((q) => count(q, "select 1 from public.notifications where user_id = $1 and type = 'follow' and body like '%סיכום AI%'", [other.id]));
    await save(rep, "lead_id", lead, `${MARK}\nפרטי`, true);
    expect(await told()).toBe(0);
    await save(rep, "lead_id", lead, `${MARK}\nגלוי`);
    expect(await told()).toBe(1);
  });
});
