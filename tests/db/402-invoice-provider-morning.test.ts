import { randomBytes, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

// DOC-06 (owner, 23 November 2026; migration invoice_provider_morning): Morning, a per-business invoice provider. The key is
// stored as an INT-02 envelope only, by owners and admins of a writable business with `documents`; one live Morning account
// per business across businesses; a disconnect or a switch empties it; the worker's claim answers it, nothing else does.

const REVIEWED_MD5: Record<string, string> = {
  // a change needs a fresh independent review (the key's path: stored only as an envelope, answered only to the worker)
  "app.invoice_provider_credentials": "2ee6d40af10a242db484020838fffd7e",
  "app.invoice_provider_secrets_clear": "e10c757338565e02760e366f31665b24",
  "public.invoice_provider_secret_set": "a9055a2f9e6d2a86b3c509fbdda13ecb",
};

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
const b64 = (n: number) => randomBytes(n).toString("base64url").slice(0, n);
// the INT-02 envelope's shape (crypto.ts); the database checks the shape only
const envelope = () => `ps1.1.${b64(16)}.${b64(40)}.${b64(22)}`;
const ref = () => randomBytes(32).toString("hex");

describe("DOC-06: Morning's key per business", () => {
  let owner: U, admin: U, manager: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string, bareOrg: string, deal: string;
  const run = <T>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const setKey = (u: U, orgId: string, env: string, account: string, provider = "morning", version = 1) =>
    run(u, (q) => q("select public.invoice_provider_secret_set($1, $2, $3, $4, $5)", [orgId, provider, env, version, account]));
  const stored = (orgId: string) =>
    asAdmin((q) => one<{ provider: string; envelope: string | null; key_version: number | null; account_ref: string }>(q, "select provider, envelope, key_version, account_ref from app.invoice_provider_secrets where organization_id = $1", [orgId]));
  const settings = (orgId: string) =>
    asAdmin((q) => one<{ provider: string; status: string; last_check_ok: boolean }>(q, "select provider, status, last_check_ok from public.invoice_provider_settings where organization_id = $1", [orgId]));

  beforeAll(async () => {
    owner = await createUser("mor-owner");
    org = await createOrg(owner.id, "עסק מורנינג");
    admin = await addMember(org, owner.id, "admin", "mor-admin");
    manager = await addMember(org, owner.id, "manager", "mor-manager");
    member = await addMember(org, owner.id, "member", "mor-member");
    viewer = await addMember(org, owner.id, "viewer", "mor-viewer");
    outsider = await createUser("mor-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    bareOrg = await createOrg(owner.id, "עסק בלי מסמכים");
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = '{\"documents\": true}' where organization_id = any($1::uuid[])", [[org, otherOrg]]),
    );
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"documents\": false}' where organization_id = $1", [bareOrg]));
    await run(owner, (q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed')", [org]));
    const pipe = await defaultPipeline(org);
    deal = await run(owner, async (q) => {
      const c = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'דנה', $2) returning id", [org, owner.id])).id;
      return (
        await one<{ id: string }>(
          q,
          "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id",
          [org, pipe.pipelineId, pipe.stages.find((s) => s.kind === "open")!.id, c, owner.id],
        )
      ).id;
    });
  });

  it("only owners and admins of a writable business with documents store a key, and only an envelope", async () => {
    for (const u of [manager, member, viewer, outsider]) {
      expect((await pgError(setKey(u, org, envelope(), ref()))).code, u.email).toBe("42501");
    }
    expect(await pgError(setKey(owner, bareOrg, envelope(), ref()))).toMatchObject({ code: "P0001", hint: "feature:documents" });
    expect(await pgError(setKey(owner, org, "plain-secret", ref()))).toMatchObject({ code: "22023", hint: "integration:secret_format" });
    expect(await pgError(setKey(owner, org, envelope(), ref(), "morning", 2))).toMatchObject({ code: "22023", hint: "integration:secret_format" });
    expect((await pgError(setKey(owner, org, envelope(), "not-a-ref"))).code).toBe("22023");
    // only Morning goes this way (the fake connects without a key)
    expect(await pgError(setKey(owner, org, envelope(), ref(), "fake"))).toMatchObject({ code: "P0001", hint: "invoice:provider" });
    expect(await stored(org)).toBeUndefined();
  });

  it("stores the envelope, connects the business, and keeps the key out of the API and the audit log", async () => {
    const env = envelope();
    const account = ref();
    await setKey(admin, org, env, account);
    expect(await stored(org)).toEqual({ provider: "morning", envelope: env, key_version: 1, account_ref: account });
    expect(await settings(org)).toMatchObject({ provider: "morning", status: "connected", last_check_ok: true });
    // no client reads the stored key, owners included
    expect((await pgError(run(owner, (q) => q("select * from app.invoice_provider_secrets")))).code).toBe("42501");
    const leaked = await asAdmin((q) => one<{ n: string }>(q, "select count(*)::text as n from public.audit_log where organization_id = $1 and changes::text like $2", [org, `%${env.slice(10, 40)}%`]));
    expect(leaked.n).toBe("0");
  });

  it("one live Morning account per business: another business is refused until the first lets go", async () => {
    const account = (await stored(org)).account_ref;
    expect(await pgError(setKey(outsider, otherOrg, envelope(), account))).toMatchObject({ code: "P0001", hint: "invoice:account_taken" });
    // the business itself replaces its own key on the same account
    await setKey(owner, org, envelope(), account);
    // a disconnect empties the key (an update, nothing removed) and frees the account
    await run(owner, (q) => q("select public.invoice_provider_disconnect($1)", [org]));
    expect(await stored(org)).toMatchObject({ envelope: null, key_version: null, account_ref: account });
    await setKey(outsider, otherOrg, envelope(), account);
    expect(await settings(otherOrg)).toMatchObject({ provider: "morning", status: "connected" });
    await run(outsider, (q) => q("select public.invoice_provider_disconnect($1)", [otherOrg]));
  });

  it("switching to the fake empties the Morning key", async () => {
    // the value the suite runs with is put back afterwards (other files connect the fake)
    const before = await asAdmin((q) => one<{ value: string }>(q, "select value from app.settings where key = 'invoice_provider_fake'"));
    await asAdmin((q) => q("insert into app.settings (key, value) values ('invoice_provider_fake', 'on') on conflict (key) do update set value = 'on'"));
    try {
      await setKey(owner, org, envelope(), ref());
      await run(owner, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
      expect((await stored(org)).envelope).toBeNull();
      expect(await settings(org)).toMatchObject({ provider: "fake", status: "connected" });
    } finally {
      await asAdmin((q) => q("update app.settings set value = $1 where key = 'invoice_provider_fake'", [before?.value ?? ""]));
    }
  });

  it("the worker's claim answers the business's envelope and account ref; the fake's answer has none", async () => {
    const env = envelope();
    const account = ref();
    await setKey(owner, org, env, account);
    const key = randomUUID();
    const begun = await run(owner, async (q) =>
      (
        await one<{ r: Record<string, unknown> }>(q, "select public.invoice_issue_begin($1, $2, 'deal', $3, $4) as r", [
          org,
          key,
          deal,
          JSON.stringify({ doc_type: "tax_invoice", prices_include_vat: false, lines: [{ description: "ייעוץ", quantity: 1, unit_price_agorot: 10000, discount_agorot: 0, vat_exempt: false }] }),
        ])
      ).r,
    );
    const requestId = begun.request_id as string;
    const jobId = (await asAdmin((q) => one<{ j: string }>(q, "select job_id as j from app.invoice_issue_requests where id = $1", [requestId]))).j;
    const jobs = await asService(async (q) => (await one<{ r: { id: string; lease: string }[] }>(q, "select public.claim_jobs(array['invoice.issue'], 100) as r")).r);
    for (const other of jobs.filter((x) => x.id !== jobId)) {
      await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [other.id, other.lease]));
    }
    const job = jobs.find((x) => x.id === jobId)!;
    const claim = await asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_issue_claim($1, $2) as r", [job.id, job.lease])).r);
    expect(claim).toMatchObject({ request_id: requestId, provider: "morning", credentials: { organization_id: org, envelope: env, account_ref: account } });
    await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [job.id, job.lease]));
    // nobody but the service role calls the claim
    expect((await pgError(run(owner, (q) => q("select public.invoice_issue_claim($1, $2)", [job.id, job.lease])))).code).toBe("42501");
    await asAdmin((q) => q("update app.invoice_issue_requests set status = 'stale', error_code = 'stale', finished_at = now() where id = $1", [requestId]));
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null, finished_at = now() where id = $1", [jobId]));
  });

  it("the new functions are the reviewed ones, with their grants", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string; acl: string | null }>(
            `select n.nspname || '.' || p.proname as name, md5(replace(pg_get_functiondef(p.oid), chr(13), '')) as md5, p.proacl::text as acl
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where (n.nspname, p.proname) in (('app', 'invoice_provider_credentials'), ('app', 'invoice_provider_secrets_clear'),
                                               ('public', 'invoice_provider_secret_set'))`,
          )
        ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
    const acl = Object.fromEntries(rows.map((r) => [r.name, r.acl ?? ""]));
    expect(acl["public.invoice_provider_secret_set"]).toContain("authenticated=X");
    expect(acl["public.invoice_provider_secret_set"]).not.toMatch(/(^|[{,])anon=|(^|[{,])=X/);
    for (const name of ["app.invoice_provider_credentials", "app.invoice_provider_secrets_clear"]) {
      expect(acl[name]).not.toMatch(/authenticated=|anon=|service_role=|(^|[{,])=X/);
    }
  });
});
