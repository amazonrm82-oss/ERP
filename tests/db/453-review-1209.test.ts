import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, defaultLeadStatus } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = { status: number; body: Record<string, unknown> & { data?: Record<string, unknown>; result?: string; error?: { code: string } } };

const sha = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

/**
 * Weekly review of 9 December 2026 (migration 20261006021458_review_1209.sql): the public API's write (RVW-176, RVW-180),
 * the claims it hands back (RVW-179) and a merge's external_id (RVW-175). RVW-170 is in 449-review-1207.
 */
describe("review 2026-12-09: the public API and a merge", () => {
  let owner: U, outsider: U;
  let org: string, orgB: string, token: string;

  const call = (fn: string, args: unknown[]) =>
    asService(async (q) => {
      const ph = args.map((_, i) => `$${i + 1}`).join(", ");
      return (await q<{ r: Answer }>(`select public.${fn}(${ph}) as r`, args)).rows[0].r;
    });
  const create = (object: string, body: unknown) => call("api_create", [sha(token), object, JSON.stringify(body), null]);
  const update = (object: string, id: string, body: unknown) => call("api_update", [sha(token), object, id, JSON.stringify(body), null]);

  beforeAll(async () => {
    owner = await createUser("r1209-owner");
    org = await createOrg(owner.id, "עסק סקירה 1209");
    await addMember(org, owner.id, "member", "r1209-m");
    outsider = await createUser("r1209-outsider");
    orgB = await createOrg(outsider.id, "עסק זר 1209");
    token = `mxz_live_${randomBytes(32).toString("base64url")}`;
    await asAdmin(async (q) => {
      await q(
        "update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"api_access\": true}', limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || '{\"max_api_requests_per_minute\": null, \"max_api_requests_per_day\": null}' where organization_id = $1",
        [org],
      );
      const key = (
        await q<{ id: string }>(
          "insert into public.api_keys (organization_id, user_id, name, key_prefix, read_only, objects, created_by) values ($1, $2, 'test', $3, false, $4, $2) returning id",
          [org, owner.id, token.slice(0, 13), ["lead", "contact", "company", "deal", "task", "note", "product"]],
        )
      ).rows[0].id;
      await q("insert into app.api_key_secrets (api_key_id, organization_id, key_sha256) values ($1, $2, $3)", [key, org, sha(token)]);
    });
  });

  it("RVW-176: tag_ids keeps only the business's own tags, on create and on update", async () => {
    const [mine, theirs] = await asAdmin(async (q) => [
      (await q<{ id: string }>("insert into public.tags (organization_id, name) values ($1, 'שלי') returning id", [org])).rows[0].id,
      (await q<{ id: string }>("insert into public.tags (organization_id, name) values ($1, 'זרה') returning id", [orgB])).rows[0].id,
    ]);
    const stray = "00000000-0000-4000-8000-000000000001";
    const made = await create("lead", { full_name: "ליד עם תגיות", tag_ids: [mine, theirs, stray] });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.data?.tag_ids).toEqual([mine]);
    const id = made.body.data?.id as string;
    const changed = await update("lead", id, { tag_ids: [theirs] });
    expect(changed.status).toBe(200);
    expect(changed.body.data?.tag_ids).toEqual([]);
    const back = await update("lead", id, { tag_ids: [mine.toUpperCase()] });
    expect(back.body.data?.tag_ids).toEqual([mine]);
    expect(await asAdmin(async (q) => (await q<{ t: string[] }>("select tag_ids as t from public.leads where id = $1", [id])).rows[0].t)).toEqual([mine]);
  });

  it("RVW-180: a tax_id upsert locks the number whatever country the body names", async () => {
    // hold the lock of the number "12345" in one transaction; an upsert of that number, with or without a country and
    // with or without its leading zeros, waits for it (the API's 3 s lock_timeout answers 503)
    const answers = await asAdmin(async (q) => {
      await q("select pg_advisory_xact_lock(hashtextextended('api_company_tax_id:' || $1 || ':12345', 0))", [org]);
      return [
        await call("api_upsert", [sha(token), "company", JSON.stringify({ tax_id: "000012345", name: "ישראלית", match_on: "tax_id" }), null]),
        await call("api_upsert", [sha(token), "company", JSON.stringify({ tax_id: " 12345 ", country: "US", name: "Foreign", match_on: "tax_id" }), null]),
      ];
    });
    expect(answers.map((a) => [a.status, a.body.error?.code])).toEqual([
      [503, "timeout"],
      [503, "timeout"],
    ]);
    // once free, the upsert runs
    expect((await call("api_upsert", [sha(token), "company", JSON.stringify({ tax_id: "12345", country: "US", name: "Foreign", match_on: "tax_id" }), null])).status).toBe(201);
  });

  it("RVW-179: a direct caller without claims gets them back as an object, so a later reader in the transaction works", async () => {
    const after = await asAdmin(async (q) => {
      // a session that never had claims, or had them reset to '' by an earlier transaction
      await q("select set_config('request.jwt.claims', '', true)");
      await q("select public.api_list($1, 'lead', '{}'::jsonb)", [sha(token)]);
      const claims = (await q<{ c: string }>("select current_setting('request.jwt.claims', true) as c")).rows[0].c;
      const aal = (await q<{ a: string }>("select app.session_aal() as a")).rows[0].a;
      return { claims, aal };
    });
    expect(after).toEqual({ claims: "{}", aal: "" });
  });

  it("RVW-175: a merge carries the duplicate's external_id to a kept record that has none; a kept id stays", async () => {
    const status = await defaultLeadStatus(org);
    const [keep, dup, keep2, dup2, lead, leadDup] = await asAdmin(async (q) => {
      const contact = async (name: string, ext: string | null) =>
        (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, external_id) values ($1, $2, $3) returning id", [org, name, ext])).rows[0].id;
      const leadRow = async (name: string, ext: string | null) =>
        (await q<{ id: string }>("insert into public.leads (organization_id, status_id, full_name, external_id) values ($1, $2, $3, $4) returning id", [org, status, name, ext])).rows[0].id;
      return [
        await contact("נשמר", null),
        await contact("כפול", "crm-9"),
        await contact("נשמר עם מזהה", "crm-keep"),
        await contact("כפול עם מזהה", "crm-dup"),
        await leadRow("ליד נשמר", null),
        await leadRow("ליד כפול", "lead-9"),
      ];
    });
    const merge = (type: string, k: string, m: string) => asUser(owner.id, (q) => q("select public.merge_records($1, $2, $3, $4, '{}'::jsonb)", [org, type, k, m]));
    await merge("contact", keep, dup);
    await merge("contact", keep2, dup2);
    await merge("lead", lead, leadDup);
    const ext = (table: string, id: string) => asAdmin(async (q) => (await q<{ e: string | null }>(`select external_id as e from public.${table} where id = $1`, [id])).rows[0]?.e);
    expect(await ext("contacts", keep)).toBe("crm-9");
    expect(await ext("contacts", keep2)).toBe("crm-keep");
    expect(await ext("leads", lead)).toBe("lead-9");
    // the outside system's next upsert by the duplicate's id reaches the merged record
    const again = await call("api_upsert", [sha(token), "contact", JSON.stringify({ external_id: "crm-9", city: "חיפה" }), null]);
    expect([again.status, again.body.result, again.body.data?.id]).toEqual([200, "updated", keep]);
  });
});
