import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, insertLead } from "./helpers";

// the owner fills app.settings 'consent_hash_key' per environment; the tests use their own
const KEY = "test-consent-key";

afterAll(closePool);

const mint = (user: string, org: string, id: string) =>
  asUser(user, async (q) => (await q<{ t: string }>("select public.consent_preference_link_create($1, 'lead', $2, 'email') as t", [org, id])).rows[0].t);
// the link a message carries (a marketing job's live lease): no person minted it
const sent = async (org: string, id: string) => {
  const job = await asAdmin(
    async (q) =>
      (
        await q<{ id: string; lease_id: string }>(
          `insert into app.jobs (organization_id, kind, payload, status, lease_id, locked_until)
           values ($1, 'message.send', $2, 'running', gen_random_uuid(), now() + interval '1 minute') returning id, lease_id`,
          [org, JSON.stringify({ channel: "email", lead_id: id, message_type: "marketing" })],
        )
      ).rows[0],
  );
  try {
    const answer = await asService(
      async (q) => (await q<{ r: { token?: string; refused?: string } }>("select public.consent_preference_link_for_job($1, $2) as r", [job.id, job.lease_id])).rows[0].r,
    );
    if (!answer.token) throw new Error(`no link: ${answer.refused}`);
    return answer.token;
  } finally {
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where id = $1", [job.id]));
  }
};
const submit = (token: string, mode: string, choices: unknown = null) =>
  asService(
    async (q) =>
      (await q<{ r: Record<string, unknown> }>("select public.consent_preferences_submit($1, $2, $3, null) as r", [token, mode, choices === null ? null : JSON.stringify(choices)]))
        .rows[0].r,
  );
const on = (token: string) => submit(token, "preferences", [{ channel: "email", on: true }]);
const consents = (org: string, lead: string) =>
  asAdmin(
    async (q) =>
      (
        await q<{ state: string; source: string; recorded_by: string | null }>(
          "select state, source, recorded_by from public.consents where organization_id = $1 and lead_id = $2 order by seq",
          [org, lead],
        )
      ).rows,
  );
const resubscribed = (org: string) =>
  asAdmin(
    async (q) =>
      (
        await q<{ removed_by: string | null }>(
          "select removed_by from public.consent_blocklist where organization_id = $1 and removed_reason = 'resubscribed' order by removed_at, id",
          [org],
        )
      ).rows.map((r) => r.removed_by),
  );

/**
 * RVW-100: a consent written through a link whose active token a person on the staff minted ('preferences_staff_link')
 * names that person as its recorder, and the link entries its re-subscribe marks 'resubscribed' name the same person as
 * remover. A message link, an older token and a maker who is gone name no one.
 */
describe("preference link recorder (RVW-100)", () => {
  let owner: { id: string }, admin: { id: string }, ownerB: { id: string };
  let org: string, orgB: string;

  beforeAll(async () => {
    await asAdmin((q) =>
      q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]),
    );
    owner = await createUser("rec-owner");
    org = await createOrg(owner.id, "עסק רושם");
    admin = await addMember(org, owner.id, "admin", "rec-admin");
    ownerB = await createUser("rec-owner-b");
    orgB = await createOrg(ownerB.id, "עסק אחר");
  });

  it("a staff link names its maker on the grant, the opt-out, the re-subscribe and the 'resubscribed' mark", async () => {
    const lead = await insertLead(owner.id, org, { email: "rec-staff@example.test" });
    const token = await mint(admin.id, org, lead);
    expect(await on(token)).toEqual({ status: "saved", results: [{ channel: "email", result: "saved" }] });
    expect(await submit(token, "unsubscribe")).toEqual({ status: "done" });
    expect(await on(token)).toEqual({ status: "saved", results: [{ channel: "email", result: "saved" }] });
    expect(await consents(org, lead)).toEqual([
      { state: "granted", source: "preferences_staff_link", recorded_by: admin.id },
      { state: "withdrawn", source: "preferences_staff_link", recorded_by: admin.id },
      { state: "granted", source: "preferences_staff_link", recorded_by: admin.id },
    ]);
    expect(await resubscribed(org)).toEqual([admin.id]);
  });

  it("a message link names no one (today's values)", async () => {
    const lead = await insertLead(owner.id, org, { email: "rec-msg@example.test" });
    const token = await sent(org, lead);
    expect(await submit(token, "unsubscribe")).toEqual({ status: "done" });
    expect(await on(token)).toEqual({ status: "saved", results: [{ channel: "email", result: "saved" }] });
    expect(await consents(org, lead)).toEqual([
      { state: "withdrawn", source: "unsubscribe", recorded_by: null },
      { state: "granted", source: "preferences", recorded_by: null },
    ]);
    // the staff test's mark stays the only one naming a person; this one names no one
    expect(await resubscribed(org)).toEqual([admin.id, null]);
  });

  it("an older token of a staff link names no one; the new token names its own maker", async () => {
    const lead = await insertLead(owner.id, org, { email: "rec-old@example.test" });
    const older = await mint(admin.id, org, lead);
    const newer = await mint(owner.id, org, lead);
    expect(await submit(older, "unsubscribe")).toEqual({ status: "done" });
    expect(await on(newer)).toEqual({ status: "saved", results: [{ channel: "email", result: "saved" }] });
    expect(await consents(org, lead)).toEqual([
      { state: "withdrawn", source: "unsubscribe", recorded_by: null },
      { state: "granted", source: "preferences_staff_link", recorded_by: owner.id },
    ]);
  });

  it("a maker who no longer exists as a user names no one (and the write still goes through)", async () => {
    const lead = await insertLead(owner.id, org, { email: "rec-gone@example.test" });
    const token = await mint(admin.id, org, lead);
    // created_by is a plain uuid: a user gone from auth.users leaves it dangling
    await asAdmin((q) =>
      q("update app.consent_preference_links set created_by = gen_random_uuid() where organization_id = $1 and lead_id = $2", [org, lead]),
    );
    expect(await on(token)).toEqual({ status: "saved", results: [{ channel: "email", result: "saved" }] });
    expect(await submit(token, "unsubscribe")).toEqual({ status: "done" });
    expect(await consents(org, lead)).toEqual([
      { state: "granted", source: "preferences_staff_link", recorded_by: null },
      { state: "withdrawn", source: "preferences_staff_link", recorded_by: null },
    ]);
  });

  it("another business's staff link names its own maker and writes nothing in this business", async () => {
    const before = await asAdmin(async (q) => (await q<{ n: string }>("select count(*) as n from public.consents where organization_id = $1", [org])).rows[0].n);
    const leadB = await insertLead(ownerB.id, orgB, { email: "rec-staff@example.test" });
    const tokenB = await mint(ownerB.id, orgB, leadB);
    expect(await on(tokenB)).toEqual({ status: "saved", results: [{ channel: "email", result: "saved" }] });
    expect(await consents(orgB, leadB)).toEqual([{ state: "granted", source: "preferences_staff_link", recorded_by: ownerB.id }]);
    const after = await asAdmin(async (q) => (await q<{ n: string }>("select count(*) as n from public.consents where organization_id = $1", [org])).rows[0].n);
    expect(after).toBe(before);
  });

  it("the page's write keeps its own statement timeout (021461)", async () => {
    const config = await asAdmin(
      async (q) =>
        (await q<{ c: string[] | null }>("select proconfig as c from pg_proc where oid = 'public.consent_preferences_submit(text, text, jsonb, text)'::regprocedure")).rows[0].c,
    );
    expect(config).toEqual(expect.arrayContaining(["search_path=\"\"", "statement_timeout=60s"]));
  });
});
