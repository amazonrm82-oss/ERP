import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  asAdmin,
  asUser,
  closePool,
  createOrg,
  createUser,
  pgError,
  type Query,
} from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * Backlog "השלמות אחרי הבדיקה החוזרת" item 6: a company merge keeps the duplicate company's own accounting documents.
 * app.merge_company_opening_balances (021076, from the `merged` entry) moves EVERY document whose company_id is the
 * duplicate (an opening balance, and since DOC-11 any type recorded on a company), under app.document_server = 'on';
 * the kept debt and credit totals follow through their deferred triggers; an allocation and an opening-credit offset stay;
 * when both companies hold an active opening balance both stay active (nothing is cancelled by a merge; the next
 * opening_balance_set replaces both, unless one is offset, 021085). Item 9 L1: app.merge_credit_approvals (022030) takes both customers' credit scope
 * locks before it moves anything.
 */
describe("a company merge keeps the duplicate company's documents (backlog 6) and takes the credit scope locks (9 L1)", () => {
  let owner: U, stranger: U;
  let org: string, otherOrg: string;
  let n = 0;
  const one = async <T extends object>(
    q: Query,
    sql: string,
    params: unknown[] = [],
  ) => (await q<T>(sql, params)).rows[0];
  const run = <T>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const company = (orgId: string, u: U) =>
    run(
      u,
      async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into public.companies (organization_id, name, owner_id) values ($1, $2, $3) returning id",
            [orgId, `חברה ${++n}`, u.id],
          )
        ).id,
    );
  const setOb = (u: U, orgId: string, companyId: string, amount: number) =>
    run(
      u,
      async (q) =>
        (
          await one<{ id: string }>(
            q,
            "select public.opening_balance_set($1, null, $2, $3, '2026-01-01') as id",
            [orgId, companyId, amount],
          )
        ).id,
    );
  /** a document recorded on a company (DOC-11: any type may sit on a company without a deal or contact) */
  const companyDoc = (companyId: string, type: string, amount: number) =>
    run(
      owner,
      async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into public.accounting_documents (organization_id, company_id, doc_type, number, doc_date, amount_agorot, due_date) values ($1, $2, $3, $4, '2026-02-01', $5, case when $3 = 'tax_invoice' then date '2026-02-10' end) returning id",
            [org, companyId, type, `CM-${++n}`, amount],
          )
        ).id,
    );
  const doc = (id: string) =>
    asAdmin((q) =>
      one<{
        company_id: string | null;
        status: string;
        cancel_reason: string | null;
      }>(
        q,
        "select company_id, status, cancel_reason from public.accounting_documents where id = $1",
        [id],
      ),
    );
  const merge = (keep: string, dup: string) =>
    run(owner, (q) =>
      q("select public.merge_records($1, 'company', $2, $3, '{}'::jsonb)", [
        org,
        keep,
        dup,
      ]),
    );

  beforeAll(async () => {
    owner = await createUser("cmd-owner");
    org = await createOrg(owner.id, "עסק המיזוגים");
    stranger = await createUser("cmd-stranger");
    otherOrg = await createOrg(stranger.id, "עסק אחר");
    for (const id of [org, otherOrg]) {
      await asAdmin((q) =>
        q(
          "update public.subscriptions set feature_overrides = $2 where organization_id = $1",
          [
            id,
            JSON.stringify({
              documents: true,
              payments: true,
              balances: true,
              collection: true,
              companies: true,
              approvals: true,
            }),
          ],
        ),
      );
    }
  });

  it("moves every document of the duplicate company; offsets stay; both opening balances stay active; totals follow", async () => {
    const keep = await company(org, owner);
    const dup = await company(org, owner);
    const obKeep = await setOb(owner, org, keep, 3000);
    const obDup = await setOb(owner, org, dup, -2000);
    const inv = await companyDoc(dup, "tax_invoice", 5000);
    const receipt = await companyDoc(dup, "receipt", 700);
    const offset = await run(
      owner,
      async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into public.opening_credit_allocations (organization_id, credit_document_id, document_id, amount_agorot) values ($1, $2, $3, 1000) returning id",
            [org, obDup, inv],
          )
        ).id,
    );
    const promise = await run(
      owner,
      async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into public.payment_promises (organization_id, company_id, promised_date) values ($1, $2, current_date + 3) returning id",
            [org, dup],
          )
        ).id,
    );
    const hold = await run(
      owner,
      async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into public.customer_holds (organization_id, company_id, reason) values ($1, $2, 'חוב פתוח') returning id",
            [org, dup],
          )
        ).id,
    );
    // another business's company opening balance is not touched
    const strangerCo = await company(otherOrg, stranger);
    const strangerOb = await setOb(stranger, otherOrg, strangerCo, 900);

    await merge(keep, dup);

    for (const id of [obKeep, obDup, inv, receipt])
      expect((await doc(id)).company_id).toBe(keep);
    // the safe side for "one active opening balance per customer": a merge cancels nothing, both stay active
    expect((await doc(obKeep)).status).toBe("active");
    expect((await doc(obDup)).status).toBe("active");
    expect(
      await asAdmin(
        async (q) =>
          await one<{ removed_at: string | null; released_at: string | null }>(
            q,
            "select removed_at, released_at from public.opening_credit_allocations where id = $1",
            [offset],
          ),
      ),
    ).toEqual({ removed_at: null, released_at: null });
    expect(
      (
        await asAdmin((q) =>
          one<{ company_id: string }>(
            q,
            "select company_id from public.payment_promises where id = $1",
            [promise],
          ),
        )
      ).company_id,
    ).toBe(keep);
    expect(
      (
        await asAdmin((q) =>
          one<{ company_id: string }>(
            q,
            "select company_id from public.customer_holds where id = $1",
            [hold],
          ),
        )
      ).company_id,
    ).toBe(keep);
    // the kept company's debt and credit totals now count the moved documents; nothing is kept on the duplicate
    const debt = await asAdmin((q) =>
      q<{ company_id: string; open_agorot: string }>(
        "select company_id, open_agorot from public.customer_debt_totals where company_id = any($1)",
        [[keep, dup]],
      ),
    );
    expect(debt.rows).toEqual([
      { company_id: keep, open_agorot: String(3000 + 5000 - 1000) },
    ]);
    const credit = await asAdmin((q) =>
      q<{ company_id: string; credit_agorot: string }>(
        "select company_id, credit_agorot from public.customer_credit_totals where company_id = any($1)",
        [[keep, dup]],
      ),
    );
    expect(credit.rows).toEqual([{ company_id: keep, credit_agorot: "1000" }]);
    const debtDocs = await asAdmin((q) =>
      q<{ document_id: string }>(
        "select document_id from public.debt_document_customers where company_id = $1 order by document_id",
        [dup],
      ),
    );
    expect(debtDocs.rows).toEqual([]);
    expect((await doc(strangerOb)).company_id).toBe(strangerCo);
  });

  const scopeLockHolder = (key: string) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const ready = new Promise<void>((r) => (locked = r));
    const done = asAdmin(async (q) => {
      await q("select app.credit_scope_lock($1, array[$2])", [org, key]);
      locked();
      await gate;
    });
    return { ready, release, done };
  };
  const mergeWithin = (keep: string, dup: string) =>
    run(owner, async (q) => {
      await q("set local lock_timeout = '300ms'");
      await q(
        "select public.merge_records($1, 'company', $2, $3, '{}'::jsonb)",
        [org, keep, dup],
      );
    });

  it("waits for a credit that holds the kept customer's or the duplicate's scope lock, then merges", async () => {
    for (const which of ["keep", "dup"] as const) {
      const keep = await company(org, owner);
      const dup = await company(org, owner);
      const holder = scopeLockHolder(
        `company:${which === "keep" ? keep : dup}`,
      );
      await holder.ready;
      try {
        expect((await pgError(mergeWithin(keep, dup))).code).toBe("55P03");
      } finally {
        holder.release();
        await holder.done;
      }
      // the duplicate is still there (the merge rolled back), and merges once the credit committed
      expect(
        await asAdmin(
          async (q) =>
            (await q("select 1 from public.companies where id = $1", [dup]))
              .rowCount,
        ),
      ).toBe(1);
      await mergeWithin(keep, dup);
      expect(
        await asAdmin(
          async (q) =>
            (await q("select 1 from public.companies where id = $1", [dup]))
              .rowCount,
        ),
      ).toBe(0);
    }
  });

  const contact = () =>
    run(
      owner,
      async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into public.contacts (organization_id, first_name, owner_id) values ($1, $2, $3) returning id",
            [org, `איש קשר ${++n}`, owner.id],
          )
        ).id,
    );
  const exists = async (table: string, id: string) =>
    (
      await asAdmin((q) =>
        q(`select 1 from public.${table} where id = $1`, [id]),
      )
    ).rowCount;

  it("a contact merge waits for the kept contact's scope lock too", async () => {
    const keep = await contact();
    const dup = await contact();
    const holder = scopeLockHolder(`contact:${keep}`);
    await holder.ready;
    try {
      expect(
        (
          await pgError(
            run(owner, async (q) => {
              await q("set local lock_timeout = '300ms'");
              await q(
                "select public.merge_records($1, 'contact', $2, $3, '{}'::jsonb)",
                [org, keep, dup],
              );
            }),
          )
        ).code,
      ).toBe("55P03");
    } finally {
      holder.release();
      await holder.done;
    }
    expect(await exists("contacts", dup)).toBe(1);
  });

  it("a credit holding KEY SHARE on a merged contact makes the merge wait before it holds any scope key", async () => {
    for (const which of ["keep", "dup"] as const) {
      const keep = await contact();
      const dup = await contact();
      // the kept contact takes the duplicate's external id (app.merge_external_id), an update that needs FOR UPDATE on it
      await asAdmin((q) =>
        q("update public.contacts set external_id = $2 where id = $1", [
          dup,
          `ext-${++n}`,
        ]),
      );
      const held = which === "keep" ? keep : dup;
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let shared!: () => void;
      const ready = new Promise<void>((r) => (shared = r));
      let freeKeys: boolean[] = [];
      // as a hand credit invoice's FK check: KEY SHARE on the contact row, then (later) the scope keys
      const credit = asAdmin(async (q) => {
        await q("select 1 from public.contacts where id = $1 for key share", [
          held,
        ]);
        shared();
        await gate;
        freeKeys = [];
        for (const key of [`contact:${dup}`, `contact:${keep}`]) {
          const r = await one<{ ok: boolean }>(
            q,
            "select pg_try_advisory_xact_lock(hashtextextended('credit_scope:' || $1 || ':' || $2, 0)) as ok",
            [org, key],
          );
          freeKeys.push(r.ok);
        }
      });
      await ready;
      const merging = run(owner, (q) =>
        q("select public.merge_records($1, 'contact', $2, $3, '{}'::jsonb)", [
          org,
          keep,
          dup,
        ]),
      );
      // wait until the merge waits on a row lock
      for (let i = 0; i < 100; i++) {
        const waiting = await asAdmin(
          async (q) =>
            (
              await q(
                "select 1 from pg_stat_activity where wait_event_type = 'Lock' and query like '%merge_records%' and query not like '%pg_stat_activity%'",
              )
            ).rowCount,
        );
        if (waiting) {
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      release();
      await credit;
      await merging;
      // the merge held neither scope key while it waited, so the credit could take both and commit
      expect(freeKeys).toEqual([true, true]);
      expect(await exists("contacts", dup)).toBe(0);
    }
  });

  it("a lock on another customer's key does not hold the merge", async () => {
    const keep = await company(org, owner);
    const dup = await company(org, owner);
    const other = await company(org, owner);
    const holder = scopeLockHolder(`company:${other}`);
    await holder.ready;
    try {
      await mergeWithin(keep, dup);
    } finally {
      holder.release();
      await holder.done;
    }
    expect(
      await asAdmin(
        async (q) =>
          (await q("select 1 from public.companies where id = $1", [dup]))
            .rowCount,
      ),
    ).toBe(0);
  });

  it("the widened kept keys still name the kept customer after the merge (022001's rule)", async () => {
    const keep = await company(org, owner);
    const dup = await company(org, owner);
    const credit = await companyDoc(dup, "tax_invoice", 100);
    await asAdmin((q) =>
      q(
        "insert into app.credit_scope_keys_kept (organization_id, document_id, keys) values ($1, $2, array[$3])",
        [org, credit, `company:${dup}`],
      ),
    );
    await merge(keep, dup);
    const keys = await asAdmin(
      async (q) =>
        (
          await one<{ keys: string[] }>(
            q,
            "select keys from app.credit_scope_keys_kept where document_id = $1",
            [credit],
          )
        ).keys,
    );
    expect(keys).toEqual([`company:${dup}`, `company:${keep}`]);
  });
});
