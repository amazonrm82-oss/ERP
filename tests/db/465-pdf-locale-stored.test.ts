import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Store = { status: string; path?: string; file_id?: string };

/**
 * HEB-07, owner (690) ב (migrations 021471, 021472): the language a stored customer PDF was made in is kept next to it
 * (public.files.pdf_locale, server only), from the language the server rendered with (request header x-crm-pdf-locale on the
 * staff writers), and a remake reads it back (public.pdf_kept_locale) even after the file itself was removed. Rows made before
 * stay null (= Hebrew).
 */
describe("the language a stored PDF was made in (HEB-07 (690) ב)", () => {
  let owner: U, member: U, outsider: U;
  let org: string, outsiderOrg: string;
  let pipe: { pipelineId: string; stageId: string };

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const sha = (c: string) => c.repeat(64);
  const header = (q: Query, value: string | null) =>
    value === null ? Promise.resolve() : q("select set_config('request.headers', $1, true)", [JSON.stringify({ "x-crm-pdf-locale": value })]);

  const newQuote = (u: U) =>
    asUser(u.id, async (q) => {
      const deal = (
        await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id) values ($1, 'עסקה', $2, $3, $4) returning id", [
          org,
          pipe.pipelineId,
          pipe.stageId,
          u.id,
        ])
      ).id;
      const id = (await one<{ id: string }>(q, "insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה', $2) returning id", [org, deal])).id;
      await q("insert into public.quote_lines (organization_id, quote_id, name, quantity, unit_price_agorot) values ($1, $2, 'עבודה', 1, 10000)", [org, id]);
      await q("select public.quote_send($1, $2)", [org, id]);
      return id;
    });
  const call = (u: U, quoteId: string, locale: string | null, digest = sha("a"), path: string | null = null) =>
    asService(async (q) => {
      await header(q, locale);
      return (await one<{ r: Store }>(q, "select public.quote_pdf_store($1, $2, $3, 20000, $4, 'quote.pdf', $5) as r", [org, quoteId, u.id, digest, path])).r;
    });
  const putObject = (path: string) =>
    asAdmin(async (q) => {
      await q("insert into storage.objects (bucket_id, name) values ('record-files', $1) on conflict do nothing", [path]);
      await q("update storage.objects set metadata = jsonb_build_object('size', 20000::bigint, 'mimetype', 'application/pdf') where bucket_id = 'record-files' and name = $1", [
        path,
      ]);
    });
  const storeFully = async (quoteId: string, locale: string | null) => {
    const first = await call(owner, quoteId, locale);
    expect(first.status).toBe("upload");
    await putObject(first.path!);
    const second = await call(owner, quoteId, locale, sha("a"), first.path!);
    expect(second.status).toBe("stored");
    return second.file_id!;
  };
  const fileLocale = (fileId: string) => asAdmin(async (q) => (await one<{ l: string | null }>(q, "select pdf_locale as l from public.files where id = $1", [fileId])).l);
  const kept = (u: U, quoteId: string, orgId = org) =>
    asUser(u.id, async (q) => (await one<{ l: string | null }>(q, "select public.pdf_kept_locale($1, $2) as l", [orgId, quoteId])).l);

  beforeAll(async () => {
    owner = await createUser("pls-owner");
    org = await createOrg(owner.id, "עסק השפות");
    member = await addMember(org, owner.id, "member", "pls-member");
    outsider = await createUser("pls-outsider");
    outsiderOrg = await createOrg(outsider.id, "עסק אחר");
    await asUser(owner.id, (q) =>
      q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]),
    );
    const p = await defaultPipeline(org);
    pipe = { pipelineId: p.pipelineId, stageId: p.stages.find((s) => s.kind === "open")!.id };
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"orders\": true, \"quotes\": true}'::jsonb where organization_id = $1", [org]));
    await asAdmin((q) =>
      q("update public.subscriptions set limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || '{\"max_pdf_per_month\": 1000}'::jsonb where organization_id = $1", [org]),
    );
  });

  it("is server only: no client writes it, and the constraint is valid", async () => {
    const can = (priv: string) =>
      asAdmin(async (q) => (await one<{ c: boolean }>(q, "select has_column_privilege('authenticated', 'public.files', 'pdf_locale', $1) as c", [priv])).c);
    expect(await can("INSERT")).toBe(false);
    expect(await can("UPDATE")).toBe(false);
    const valid = await asAdmin(async (q) => (await one<{ v: boolean }>(q, "select convalidated as v from pg_constraint where conname = 'files_pdf_locale'")).v);
    expect(valid).toBe(true);
    // the kept languages are a server table, read by no client
    expect((await pgError(asUser(owner.id, (q) => q("select * from app.pdf_locales_kept")))).code).toBe("42501");
    // the reader is for signed-in people only
    for (const role of ["anon", "authenticated"]) {
      const allowed = await asAdmin(async (q) => (await one<{ ok: boolean }>(q, "select has_function_privilege($1, 'public.pdf_kept_locale(uuid, uuid, uuid, uuid)', 'execute') as ok", [role])).ok);
      expect(allowed, role).toBe(role === "authenticated");
    }
  });

  it("keeps the language the server rendered with, and the document's kept language for a remake", async () => {
    const english = await newQuote(owner);
    const file = await storeFully(english, "en");
    expect(await fileLocale(file)).toBe("en");
    // every member who reads the quote reads its kept language; an outsider reads nothing
    expect(await kept(owner, english)).toBe("en");
    expect(await kept(member, english)).toBe("en");
    expect(await kept(outsider, english)).toBeNull();
    expect(await kept(outsider, english, outsiderOrg)).toBeNull();
    // a later write without the header never changes it, nor can a direct server write
    await asAdmin((q) => q("update public.files set pdf_locale = 'he', name = 'x.pdf' where id = $1", [file]));
    expect(await fileLocale(file)).toBe("en");
  });

  it("no header, or a language we have no file for, stores nothing (= Hebrew)", async () => {
    const plain = await newQuote(owner);
    expect(await fileLocale(await storeFully(plain, null))).toBeNull();
    expect(await kept(owner, plain)).toBe("he");
    const french = await newQuote(owner);
    expect(await fileLocale(await storeFully(french, "fr"))).toBeNull();
    expect(await kept(owner, french)).toBe("he");
  });

  it("the kept language outlives the file (a recipient's erasure removes the PDF as sent)", async () => {
    const quote = await newQuote(owner);
    const file = await storeFully(quote, "en");
    await asAdmin(async (q) => {
      await q("select set_config('app.quote_pdf_erase', $1, true)", [org]);
      await q("delete from public.files where id = $1", [file]);
    });
    expect(await asAdmin(async (q) => (await q("select 1 from public.files where id = $1", [file])).rowCount)).toBe(0);
    expect(await kept(owner, quote)).toBe("en");
    // the remake is stored in the language the server passes (the kept one)
    expect(await fileLocale(await storeFully(quote, "en"))).toBe("en");
  });

  it("a session never stamps a language, even with the setting set", async () => {
    const quote = await newQuote(owner);
    const file = await storeFully(quote, null);
    await asAdmin((q) => q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: owner.id, role: "authenticated" })]).then(() =>
      q("select set_config('app.pdf_locale', 'en', true)").then(() => q("update public.files set name = 'y.pdf' where id = $1", [file])),
    ));
    expect(await fileLocale(file)).toBeNull();
  });

  describe("orders (order_pdf_store)", () => {
    const newOrder = () =>
      asUser(owner.id, async (q) => {
        const contact = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'נועה', $2) returning id", [org, owner.id])).id;
        const order = (await one<{ id: string }>(q, "insert into public.orders (organization_id, contact_id, notes) values ($1, $2, 'הערה') returning id", [org, contact])).id;
        await q("insert into public.order_lines (organization_id, order_id, name, quantity, unit_price_agorot) values ($1, $2, 'עבודה', 1, 10000)", [org, order]);
        await q("select public.order_confirm($1, $2)", [org, order]);
        return order;
      });
    const stampOf = (orderId: string) =>
      asAdmin(async (q) => (await one<{ s: string | null }>(q, "select pdf_content_changed_at::text as s from public.orders where id = $1", [orderId])).s);
    const orderCall = async (orderId: string, locale: string | null, digest: string, path: string | null) => {
      const stamp = await stampOf(orderId);
      return asService(async (q) => {
        await header(q, locale);
        return (await one<{ r: Store }>(q, "select public.order_pdf_store($1, $2, $3, 20000, $4, 'order.pdf', $5, $6::timestamptz) as r", [org, orderId, owner.id, digest, path, stamp])).r;
      });
    };
    const storeOrder = async (orderId: string, locale: string | null, digest: string) => {
      const first = await orderCall(orderId, locale, digest, null);
      expect(first.status).toBe("upload");
      await putObject(first.path!);
      const second = await orderCall(orderId, locale, digest, first.path!);
      expect(second.status).toBe("stored");
      return second.file_id!;
    };
    const keptOrder = (orderId: string) =>
      asUser(owner.id, async (q) => (await one<{ l: string }>(q, "select public.pdf_kept_locale($1, null, $2) as l", [org, orderId])).l);
    const keptRow = (orderId: string) =>
      asAdmin(async (q) => (await q<{ pdf_locale: string; kept_at: string }>("select pdf_locale, kept_at::text from app.pdf_locales_kept where order_id = $1", [orderId])).rows);

    it("keeps the language from the header; the kept language follows the latest confirmed version", async () => {
      const order = await newOrder();
      const first = await storeOrder(order, "en", sha("1"));
      expect(await fileLocale(first)).toBe("en");
      expect(await keptOrder(order)).toBe("en");
      // a new version after a content change, made in Hebrew: the kept language follows it
      await asUser(owner.id, (q) => q("update public.orders set notes = 'הערה חדשה' where id = $1", [order]));
      // a version still waiting for its object does not move the kept language yet
      const waiting = await orderCall(order, "he", sha("2"), null);
      expect(waiting.status).toBe("upload");
      expect(await keptOrder(order)).toBe("en");
      await putObject(waiting.path!);
      const second = await orderCall(order, "he", sha("2"), waiting.path!);
      expect(second.status).toBe("stored");
      expect(await fileLocale(second.file_id!)).toBe("he");
      expect(await keptOrder(order)).toBe("he");
      expect(await fileLocale(first)).toBe("en");
    });

    it("a later write of a confirmed row never changes the kept language", async () => {
      const order = await newOrder();
      const file = await storeOrder(order, "en", sha("3"));
      const before = await keptRow(order);
      expect(before).toHaveLength(1);
      // later writes of the confirmed row (no language setting): neither the file's language nor the kept row moves
      await asAdmin((q) => q("update public.files set name = 'renamed.pdf' where id = $1", [file]));
      await asAdmin((q) => q("update public.files set upload_checked_at = now() where id = $1", [file]));
      expect(await fileLocale(file)).toBe("en");
      expect(await keptRow(order)).toEqual(before);
    });
  });
});
