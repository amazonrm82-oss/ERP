import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Link = { id: string; quote_id: string; amount_agorot: string; status: string; created_by: string | null; title: string; max_installments: number; provider: string };

const ROLLBACK = "rollback-on-purpose";

/**
 * QUO-19 part two (owner (484) ב): when the customer accepts a quote with a payment schedule on its page, the server makes ONE
 * payment link for the schedule's first step, only while the business switched it on (off by default), a provider is usable,
 * the business is writable with payments + payment_links + quotes and the quote is open for a link. Never twice for a quote,
 * never across businesses, never beside a link a person already sent, and a failure never fails the acceptance.
 */
describe("a deposit link when the customer accepts a quote (QUO-19 part two)", () => {
  let owner: U, member: U, other: U;
  let org: string, otherOrg: string;
  const FEATURES = { documents: true, payments: true, payment_links: true, quotes: true, orders: true };
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

  const setSwitch = (o: string, u: U, on: boolean) =>
    asUser(u.id, (q) => q("update public.org_document_settings set quote_accept_deposit_link = $2 where organization_id = $1", [o, on]));
  const features = (o: string, f: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [o, JSON.stringify(f)]));

  // a sent quote with one line of 100.00 before VAT and, unless asked otherwise, a schedule of 30% then 70%
  const sentQuote = (u: U, o: string, opts: { schedule?: boolean; validDays?: number | null } = {}) =>
    asUser(u.id, async (q) => {
      const contact = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'נועה', $2) returning id", [o, u.id])).id;
      const quote = (
        await one<{ id: string }>(
          q,
          "insert into public.quotes (organization_id, title, contact_id, valid_until) values ($1, 'שיפוץ', $2, (now() at time zone 'Asia/Jerusalem')::date + $3::integer) returning id",
          [o, contact, opts.validDays === undefined ? 14 : opts.validDays],
        )
      ).id;
      await q("insert into public.quote_lines (organization_id, quote_id, position, name, quantity, unit_price_agorot) values ($1, $2, 1, 'עבודה', 1, 10000)", [o, quote]);
      if (opts.schedule !== false) {
        await q("insert into public.quote_payment_steps (organization_id, quote_id, position, name, percent_bp, milestone) values ($1, $2, 1, 'מקדמה', 3000, 'בחתימה')", [o, quote]);
        await q("insert into public.quote_payment_steps (organization_id, quote_id, position, name, percent_bp, milestone) values ($1, $2, 2, 'יתרה', 7000, 'בסיום')", [o, quote]);
      }
      await q("select public.quote_send($1, $2)", [o, quote]);
      const token = (await one<{ t: string }>(q, "select public.quote_link_create($1, $2) as t", [o, quote])).t;
      return { quote, contact, token };
    });
  const decideSql = `select public.quote_public_decide(p_token => $1, p_decision => 'accepted', p_fingerprint => $2, p_signer_name => 'נועה כהן',
                       p_signature_kind => 'typed', p_wording_version => 'draft-2026-10-18', p_agreed => true) as a`;
  const fingerprint = (q: Query, token: string) =>
    one<{ v: { fingerprint: string } }>(q, "select public.quote_public_version($1) as v", [token]).then((r) => r.v.fingerprint);
  const accept = (token: string) =>
    asService(async (q) => (await one<{ a: { status: string } }>(q, decideSql, [token, await fingerprint(q, token)])).a);
  const links = (quote: string) =>
    asAdmin(async (q) =>
      (
        await q<Link>(
          "select id, quote_id, amount_agorot::text, status, created_by, title, max_installments, provider from public.payment_links where quote_id = $1 order by created_at, id",
          [quote],
        )
      ).rows,
    );
  const firstStep = (o: string, quote: string) =>
    asAdmin(async (q) =>
      (
        await one<{ a: string }>(q, "select (app.quote_schedule(q.organization_id, q.id, q.total_agorot) -> 0 ->> 'amount_agorot') as a from public.quotes q where q.organization_id = $1 and q.id = $2", [
          o,
          quote,
        ])
      ).a,
    );
  // runs fn as the service role inside one admin transaction, then rolls everything back (a setting or a trigger that only
  // this case may see)
  const inRolledBack = async (arrange: (q: Query) => Promise<void>, fn: (q: Query) => Promise<void>) => {
    await expect(
      asAdmin(async (q) => {
        await arrange(q);
        await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
        await q("set local role service_role");
        await fn(q);
        await q("reset role");
        throw new Error(ROLLBACK);
      }),
    ).rejects.toThrow(ROLLBACK);
  };

  beforeAll(async () => {
    owner = await createUser("qdl-owner");
    org = await createOrg(owner.id, "עסק המקדמות");
    member = await addMember(org, owner.id, "member", "qdl-member");
    other = await createUser("qdl-other");
    otherOrg = await createOrg(other.id, "עסק אחר");
    for (const [o, u] of [
      [org, owner],
      [otherOrg, other],
    ] as const) {
      await features(o, FEATURES);
      await asUser(u.id, (q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed')", [o]));
    }
    await asAdmin((q) => q("insert into app.settings (key, value) values ('payment_links_fake', 'on') on conflict (key) do update set value = excluded.value"));
    // ADM-06 (619) ב (migration 021438): the deposit link is under gradual rollout; these two businesses are allow-listed
    await asAdmin((q) =>
      q("update app.rollout_flags set enabled = true, allow_orgs = allow_orgs || $1::uuid[] where key = 'quote_deposit_link'", [[org, otherOrg]]),
    );
  });

  afterAll(async () => {
    await asAdmin((q) =>
      q(
        "update app.rollout_flags set allow_orgs = array(select o from unnest(allow_orgs) o where o <> all($1::uuid[])), enabled = false where key = 'quote_deposit_link'",
        [[org, otherOrg]],
      ),
    );
  });

  it("off by default; only owners and admins switch it on", async () => {
    expect(await asAdmin(async (q) => (await one<{ v: boolean }>(q, "select quote_accept_deposit_link as v from public.org_document_settings where organization_id = $1", [org])).v)).toBe(false);
    const a = await sentQuote(owner, org);
    expect(await accept(a.token)).toEqual({ status: "accepted" });
    expect(await links(a.quote)).toEqual([]);
    expect(await asAdmin((q) => count(q, "select 1 from app.quote_deposit_links where quote_id = $1", [a.quote]))).toBe(0);

    const n = await asUser(member.id, async (q) => (await q("update public.org_document_settings set quote_accept_deposit_link = true where organization_id = $1 returning 1", [org])).rowCount);
    expect(n).toBe(0);
    await setSwitch(org, owner, true);
    expect(await asAdmin(async (q) => (await one<{ v: boolean }>(q, "select quote_accept_deposit_link as v from public.org_document_settings where organization_id = $1", [org])).v)).toBe(true);
  });

  it("on: one link for the first step, no maker, LNK-02's title, and its page job like any link", async () => {
    await setSwitch(org, owner, true);
    const a = await sentQuote(owner, org);
    expect(await accept(a.token)).toEqual({ status: "accepted" });
    const made = await links(a.quote);
    expect(made).toHaveLength(1);
    const step = await firstStep(org, a.quote);
    const total = await asAdmin(async (q) => Number((await one<{ t: string }>(q, "select total_agorot::text as t from public.quotes where id = $1", [a.quote])).t));
    expect(Number(step)).toBe(Math.round(total * 0.3));
    expect(made[0]).toMatchObject({ amount_agorot: step, status: "pending", created_by: null, max_installments: 1, provider: "fake" });
    expect(made[0].title).toMatch(/^מקדמה להצעת מחיר /);
    expect(await asAdmin((q) => one<{ link_id: string }>(q, "select link_id from app.quote_deposit_links where quote_id = $1", [a.quote]))).toEqual({ link_id: made[0].id });
    // the OPS-04 worker's job, exactly as for a staff link: the link's id only
    const jobs = await asAdmin(async (q) => (await q<{ payload: unknown }>("select payload from app.jobs where kind = 'payment_link.create' and payload ->> 'link_id' = $1", [made[0].id])).rows);
    expect(jobs).toEqual([{ payload: { link_id: made[0].id } }]);
    // the customer's page offers it once the worker records the page (LNK-06's rule, unchanged)
    expect((await asAdmin(async (q) => (await one<{ c: string }>(q, "select closed_reason as c from public.payment_links where id = $1", [made[0].id])).c))).toBeNull();
  });

  it("ADM-06 (619) ב: no link outside the rollout flag, even with the switch on; allow-listed = a link as before", async () => {
    await setSwitch(org, owner, true);
    const flag = (sql: string) => asAdmin((q) => q(sql, [[org]]));
    // off for everyone: the flag as the migration made it, this business not listed
    await flag("update app.rollout_flags set allow_orgs = array(select o from unnest(allow_orgs) o where o <> all($1::uuid[])) where key = 'quote_deposit_link'");
    const off = await sentQuote(owner, org);
    expect(await accept(off.token)).toEqual({ status: "accepted" });
    expect(await links(off.quote)).toHaveLength(0);
    expect(await asAdmin((q) => count(q, "select 1 from app.quote_deposit_links where quote_id = $1", [off.quote]))).toBe(0);
    // switched on for everyone but this business on the deny list: still none
    await flag("update app.rollout_flags set percent = 100, deny_orgs = deny_orgs || $1::uuid[] where key = 'quote_deposit_link'");
    const denied = await sentQuote(owner, org);
    expect(await accept(denied.token)).toEqual({ status: "accepted" });
    expect(await links(denied.quote)).toHaveLength(0);
    // allow-listed again: the link as before
    await flag(
      "update app.rollout_flags set percent = 0, deny_orgs = array(select o from unnest(deny_orgs) o where o <> all($1::uuid[])), allow_orgs = allow_orgs || $1::uuid[] where key = 'quote_deposit_link'",
    );
    const on = await sentQuote(owner, org);
    expect(await accept(on.token)).toEqual({ status: "accepted" });
    expect(await links(on.quote)).toHaveLength(1);
  });

  it("at most one per quote: a repeat acceptance, a second call of the step, a new version of the chain", async () => {
    await setSwitch(org, owner, true);
    const a = await sentQuote(owner, org);
    expect(await accept(a.token)).toEqual({ status: "accepted" });
    // the page answered once; a second answer is 'already_decided' and makes nothing
    const again = await asService(async (q) => (await one<{ a: { status: string } }>(q, decideSql, [a.token, "x"])).a);
    expect(again.status).toBe("already_decided");
    // the step itself, run again by the server, finds its row
    const second = await asAdmin(async (q) =>
      (await one<{ r: string | null }>(q, "select app.quote_accept_deposit_link(q) as r from public.quotes q where q.id = $1", [a.quote])).r,
    );
    expect(second).toBeNull();
    expect(await links(a.quote)).toHaveLength(1);

    // a chain: version 1 is declined, version 2 is accepted; only version 2 gets a link, once
    const v1 = await sentQuote(owner, org);
    await asService(async (q) => {
      await q(
        `select public.quote_public_decide(p_token => $1, p_decision => 'rejected', p_fingerprint => $2, p_decline_reason => 'יקר') as a`,
        [v1.token, await fingerprint(q, v1.token)],
      );
    });
    const v2 = await asUser(owner.id, async (q) => {
      const quote = (await one<{ r: string }>(q, "select public.quote_new_version($1, $2) as r", [org, v1.quote])).r;
      await q("select public.quote_send($1, $2)", [org, quote]);
      return quote;
    });
    // the first version's link now shows the newest sent version
    expect(await accept(v1.token)).toEqual({ status: "accepted" });
    expect(await links(v1.quote)).toEqual([]);
    expect(await links(v2)).toHaveLength(1);
    expect(await asAdmin((q) => count(q, "select 1 from app.quote_deposit_links where quote_id = any($1)", [[v1.quote, v2]]))).toBe(1);
  });

  it("nothing without a schedule, without the keys, without a provider, or beside a link a person sent", async () => {
    await setSwitch(org, owner, true);
    const noSchedule = await sentQuote(owner, org, { schedule: false });
    expect(await accept(noSchedule.token)).toEqual({ status: "accepted" });
    expect(await links(noSchedule.quote)).toEqual([]);

    // a link the business already sent for the quote: no second request
    const sentLink = await sentQuote(owner, org);
    await asUser(owner.id, (q) =>
      q(
        `insert into public.payment_links (organization_id, quote_id, amount_agorot, max_installments, expires_on, provider)
         values ($1, $2, 1000, 1, (now() at time zone 'Asia/Jerusalem')::date + 7, 'fake')`,
        [org, sentLink.quote],
      ),
    );
    expect(await accept(sentLink.token)).toEqual({ status: "accepted" });
    expect((await links(sentLink.quote)).map((l) => l.amount_agorot)).toEqual(["1000"]);

    // without payment_links in the plan
    const noKey = await sentQuote(owner, org);
    await features(org, { ...FEATURES, payment_links: false });
    try {
      expect(await accept(noKey.token)).toEqual({ status: "accepted" });
    } finally {
      await features(org, FEATURES);
    }
    expect(await links(noKey.quote)).toEqual([]);

    // without payments in the plan
    const noPayments = await sentQuote(owner, org);
    await features(org, { ...FEATURES, payments: false });
    try {
      expect(await accept(noPayments.token)).toEqual({ status: "accepted" });
    } finally {
      await features(org, FEATURES);
    }
    expect(await links(noPayments.quote)).toEqual([]);

    // no usable provider here (the fake switched off), seen only inside this transaction
    const noProvider = await sentQuote(owner, org);
    await inRolledBack(
      (q) => q("update app.settings set value = 'off' where key = 'payment_links_fake'").then(() => undefined),
      async (q) => {
        expect((await one<{ a: { status: string } }>(q, decideSql, [noProvider.token, await fingerprint(q, noProvider.token)])).a).toEqual({ status: "accepted" });
        expect((await q("select 1 from public.payment_links where quote_id = $1", [noProvider.quote])).rowCount).toBe(0);
      },
    );

    // switched off again: nothing
    await setSwitch(org, owner, false);
    const off = await sentQuote(owner, org);
    expect(await accept(off.token)).toEqual({ status: "accepted" });
    expect(await links(off.quote)).toEqual([]);
    await setSwitch(org, owner, true);
  });

  it("the step under a person's session makes nothing (the in-person path sets the rep's claims aside first)", async () => {
    // accepted while the switch was off: no link yet
    await setSwitch(org, owner, false);
    const a = await sentQuote(owner, org);
    expect(await accept(a.token)).toEqual({ status: "accepted" });
    await setSwitch(org, owner, true);
    const step = "select app.quote_accept_deposit_link(q) as r from public.quotes q where q.id = $1";
    await expect(
      asAdmin(async (q) => {
        // under a person's claims: nothing
        await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: owner.id, role: "authenticated" })]);
        expect((await one<{ r: string | null }>(q, step, [a.quote])).r).toBeNull();
        expect((await q("select 1 from public.payment_links where quote_id = $1", [a.quote])).rowCount).toBe(0);
        // the same step without a session makes the link (shown only inside this transaction)
        await q("select set_config('request.jwt.claims', '', true)");
        expect((await one<{ r: string | null }>(q, step, [a.quote])).r).not.toBeNull();
        throw new Error(ROLLBACK);
      }),
    ).rejects.toThrow(ROLLBACK);
    expect(await links(a.quote)).toEqual([]);
  });

  it("never across businesses: another business's switch, quote or token makes nothing here", async () => {
    await setSwitch(org, owner, true);
    await setSwitch(otherOrg, other, false);
    const ours = await asAdmin((q) => count(q, "select 1 from public.payment_links where organization_id = $1", [org]));
    // the other business (switch off) accepts: nothing there, nothing here
    const theirs = await sentQuote(other, otherOrg);
    expect(await accept(theirs.token)).toEqual({ status: "accepted" });
    expect(await links(theirs.quote)).toEqual([]);
    expect(await asAdmin((q) => count(q, "select 1 from public.payment_links where organization_id = $1", [org]))).toBe(ours);
    // a quote record naming this business with the other business's quote id finds nothing (the step reads by both)
    const forged2 = await asAdmin(async (q) => {
      const rec = await one<{ r: string | null }>(
        q,
        "select app.quote_accept_deposit_link(jsonb_populate_record(null::public.quotes, to_jsonb(q) || jsonb_build_object('organization_id', $1::uuid))) as r from public.quotes q where q.id = $2",
        [org, theirs.quote],
      );
      return rec.r;
    });
    expect(forged2).toBeNull();
    expect(await asAdmin((q) => count(q, "select 1 from public.payment_links where organization_id = $1", [org]))).toBe(ours);
    // with its own switch on, the other business's quote gets its own link, in its own business only
    await setSwitch(otherOrg, other, true);
    const theirs2 = await sentQuote(other, otherOrg);
    expect(await accept(theirs2.token)).toEqual({ status: "accepted" });
    expect((await asAdmin(async (q) => (await q<{ organization_id: string }>("select organization_id from public.payment_links where quote_id = $1", [theirs2.quote])).rows))).toEqual([
      { organization_id: otherOrg },
    ]);
    expect(await asAdmin((q) => count(q, "select 1 from public.payment_links where organization_id = $1", [org]))).toBe(ours);
    // no client reaches the step or its table
    for (const role of ["authenticated", "service_role"]) {
      const err = await asAdmin(async (q) => {
        await q(`set local role ${role}`);
        return q("select count(*) from app.quote_deposit_links").then(
          () => null,
          (e: { code?: string }) => e.code,
        );
      }).catch((e: { code?: string }) => e.code);
      expect(err).toBe("42501");
    }
  });

  it("never a second deposit request across a version chain: a paid link or a recorded advance on any version", async () => {
    await setSwitch(org, owner, true);
    const newVersion = (from: string) =>
      asUser(owner.id, async (q) => {
        const quote = (await one<{ r: string }>(q, "select public.quote_new_version($1, $2) as r", [org, from])).r;
        await q("select public.quote_send($1, $2)", [org, quote]);
        return quote;
      });
    // A: a deposit link on v1, paid (as the webhook leaves it), then v2 is sent and accepted
    const a1 = await sentQuote(owner, org);
    const paidLink = await asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.payment_links (organization_id, quote_id, amount_agorot, max_installments, expires_on, provider)
           values ($1, $2, 1000, 1, (now() at time zone 'Asia/Jerusalem')::date + 7, 'fake') returning id`,
          [org, a1.quote],
        )
      ).id,
    );
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.payment_links set status = 'paid', paid_at = now() where id = $1", [paidLink]);
    });
    const a2 = await newVersion(a1.quote);
    expect(await accept(a1.token)).toEqual({ status: "accepted" });
    expect(await asAdmin(async (q) => (await one<{ s: string }>(q, "select status as s from public.quotes where id = $1", [a2])).s)).toBe("accepted");
    expect(await links(a2)).toEqual([]);

    // B: a deposit recorded by hand as an advance on v1, then v2 is accepted
    const b1 = await sentQuote(owner, org);
    await asUser(owner.id, (q) =>
      q(
        "insert into public.payments (organization_id, contact_id, amount_agorot, method, is_advance, advance_quote_id) values ($1, $2, 3000, 'cash', true, $3)",
        [org, b1.contact, b1.quote],
      ),
    );
    const b2 = await newVersion(b1.quote);
    expect(await accept(b1.token)).toEqual({ status: "accepted" });
    expect(await links(b2)).toEqual([]);
    expect(await links(b1.quote)).toEqual([]);

    // a cancelled advance does not count: the link is made
    const c1 = await sentQuote(owner, org);
    await asUser(owner.id, async (q) => {
      const p = (
        await one<{ id: string }>(
          q,
          "insert into public.payments (organization_id, contact_id, amount_agorot, method, is_advance, advance_quote_id) values ($1, $2, 3000, 'cash', true, $3) returning id",
          [org, c1.contact, c1.quote],
        )
      ).id;
      await q("update public.payments set status = 'cancelled', cancel_reason = 'טעות' where id = $1", [p]);
    });
    expect(await accept(c1.token)).toEqual({ status: "accepted" });
    expect(await links(c1.quote)).toHaveLength(1);
  });

  it("nothing in a business that is not writable or without the quotes key; a quote with no customer still accepts", async () => {
    // an accepted quote with no link yet (accepted while the switch was off); the step itself is then judged with the switch on
    // in a business that is read-only, suspended, or without the quotes key: nothing (each case rolled back)
    await setSwitch(org, owner, false);
    const a = await sentQuote(owner, org);
    expect(await accept(a.token)).toEqual({ status: "accepted" });
    await setSwitch(org, owner, true);
    const step = "select app.quote_accept_deposit_link(q) as r from public.quotes q where q.id = $1";
    const arrangements: [string, unknown[]][] = [
      ["update public.organizations set status = 'read_only' where id = $1", [org]],
      ["update public.organizations set status = 'suspended' where id = $1", [org]],
      ["update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ ...FEATURES, quotes: false })]],
    ];
    for (const [sql, params] of arrangements) {
      await expect(
        asAdmin(async (q) => {
          await q(sql, params);
          await q("select set_config('request.jwt.claims', '', true)");
          expect((await one<{ r: string | null }>(q, step, [a.quote])).r).toBeNull();
          expect((await q("select 1 from public.payment_links where quote_id = $1", [a.quote])).rowCount).toBe(0);
          throw new Error(ROLLBACK);
        }),
        sql,
      ).rejects.toThrow(ROLLBACK);
    }
    // the same step with nothing changed makes the link (rolled back): the cases above were refused by their own rule
    await expect(
      asAdmin(async (q) => {
        await q("select set_config('request.jwt.claims', '', true)");
        expect((await one<{ r: string | null }>(q, step, [a.quote])).r).not.toBeNull();
        throw new Error(ROLLBACK);
      }),
    ).rejects.toThrow(ROLLBACK);

    // a quote left with neither deal nor contact: LNK-02 refuses the link (payment_link:no_customer), the acceptance stands
    const orphan = await sentQuote(owner, org);
    await inRolledBack(
      async (q) => {
        await q("set local session_replication_role = replica");
        await q("update public.quotes set contact_id = null, deal_id = null where id = $1", [orphan.quote]);
        await q("set local session_replication_role = origin");
      },
      async (q) => {
        expect((await one<{ a: { status: string } }>(q, decideSql, [orphan.token, await fingerprint(q, orphan.token)])).a).toEqual({ status: "accepted" });
        await q("reset role");
        expect((await q("select 1 from public.payment_links where quote_id = $1", [orphan.quote])).rowCount).toBe(0);
        expect((await q("select 1 from public.quote_decisions where quote_id = $1 and decision = 'accepted'", [orphan.quote])).rowCount).toBe(1);
      },
    );
  });

  it("no client may execute the step", async () => {
    for (const role of ["authenticated", "service_role"]) {
      const code = await asAdmin(async (q) => {
        await q(`set local role ${role}`);
        return q("select app.quote_accept_deposit_link(null::public.quotes)").then(
          () => null,
          (e: { code?: string }) => e.code,
        );
      }).catch((e: { code?: string }) => e.code);
      expect(code).toBe("42501");
    }
  });

  it("a failure to make the link never fails the acceptance", async () => {
    await setSwitch(org, owner, true);
    const a = await sentQuote(owner, org);
    await inRolledBack(
      async (q) => {
        await q("create function public.zz_qdl_fail() returns trigger language plpgsql as $$ begin raise exception 'forced'; end $$");
        await q("create trigger zz_qdl_fail before insert on public.payment_links for each row execute function public.zz_qdl_fail()");
      },
      async (q) => {
        expect((await one<{ a: { status: string } }>(q, decideSql, [a.token, await fingerprint(q, a.token)])).a).toEqual({ status: "accepted" });
        await q("reset role");
        expect((await one<{ s: string }>(q, "select status as s from public.quotes where id = $1", [a.quote])).s).toBe("accepted");
        expect((await q("select 1 from public.quote_decisions where quote_id = $1 and decision = 'accepted'", [a.quote])).rowCount).toBe(1);
        expect((await q("select 1 from public.payment_links where quote_id = $1", [a.quote])).rowCount).toBe(0);
        expect((await q("select 1 from app.quote_deposit_links where quote_id = $1", [a.quote])).rowCount).toBe(0);
      },
    );
  });
  // ---------------------------------------------------------------------------------------------------------------------------
  // Owner's answers (485)-(488), migration 021364
  // ---------------------------------------------------------------------------------------------------------------------------
  const NOTE = "קישור המקדמה לא נוצר, אפשר ליצור אותו ידנית";
  const expires = (quote: string) =>
    asAdmin(async (q) =>
      (
        await one<{ e: string; d: number }>(
          q,
          "select expires_on::text as e, expires_on - (now() at time zone 'Asia/Jerusalem')::date as d from public.payment_links where quote_id = $1",
          [quote],
        )
      ),
    );
  const noticeBodies = (quote: string) =>
    asAdmin(async (q) => (await q<{ body: string | null }>("select body from public.notifications where entity_type = 'quote' and entity_id = $1 and type = 'quote' order by created_at, id", [quote])).rows.map((r) => r.body ?? ""));

  it("(487) ב: the link lasts until the quote's last valid day; none or under 3 days left = 14; never past 90", async () => {
    await setSwitch(org, owner, true);
    const cases: [number | null, number][] = [
      [20, 20],
      [3, 3],
      [2, 14],
      [0, 14],
      [null, 14],
      [200, 90],
    ];
    for (const [valid, want] of cases) {
      const a = await sentQuote(owner, org, { validDays: valid });
      expect(await accept(a.token)).toEqual({ status: "accepted" });
      expect((await expires(a.quote)).d, `valid ${valid}`).toBe(want);
    }
  });

  it("(488) ב: the acceptance notice says the link was not made only when it should have been", async () => {
    await setSwitch(org, owner, true);
    // made: no line
    const made = await sentQuote(owner, org);
    expect(await accept(made.token)).toEqual({ status: "accepted" });
    expect(await links(made.quote)).toHaveLength(1);
    expect((await noticeBodies(made.quote)).join("|")).not.toContain(NOTE);

    // nothing to make (no schedule, a link already sent, switch off): no line
    const noSchedule = await sentQuote(owner, org, { schedule: false });
    expect(await accept(noSchedule.token)).toEqual({ status: "accepted" });
    expect((await noticeBodies(noSchedule.quote)).join("|")).not.toContain(NOTE);
    const already = await sentQuote(owner, org);
    await asUser(owner.id, (q) =>
      q(
        `insert into public.payment_links (organization_id, quote_id, amount_agorot, max_installments, expires_on, provider)
         values ($1, $2, 1000, 1, (now() at time zone 'Asia/Jerusalem')::date + 7, 'fake')`,
        [org, already.quote],
      ),
    );
    expect(await accept(already.token)).toEqual({ status: "accepted" });
    expect((await noticeBodies(already.quote)).join("|")).not.toContain(NOTE);
    await setSwitch(org, owner, false);
    const off = await sentQuote(owner, org);
    expect(await accept(off.token)).toEqual({ status: "accepted" });
    expect((await noticeBodies(off.quote)).join("|")).not.toContain(NOTE);
    await setSwitch(org, owner, true);

    // should have been made and was not: a missing key, and a refusal while making it (no customer); the line, never the error
    const noKey = await sentQuote(owner, org);
    await features(org, { ...FEATURES, payment_links: false });
    try {
      expect(await accept(noKey.token)).toEqual({ status: "accepted" });
    } finally {
      await features(org, FEATURES);
    }
    const bodies = await noticeBodies(noKey.quote);
    expect(bodies.length).toBeGreaterThan(0);
    for (const b of bodies) expect(b).toContain(NOTE);

    // review of 021364: nothing to make stays silent even while the link could not be made (no key): no schedule, a link sent
    const silentNoSchedule = await sentQuote(owner, org, { schedule: false });
    const silentLinked = await sentQuote(owner, org);
    await asUser(owner.id, (q) =>
      q(
        `insert into public.payment_links (organization_id, quote_id, amount_agorot, max_installments, expires_on, provider)
         values ($1, $2, 1000, 1, (now() at time zone 'Asia/Jerusalem')::date + 7, 'fake')`,
        [org, silentLinked.quote],
      ),
    );
    await features(org, { ...FEATURES, payment_links: false });
    try {
      expect(await accept(silentNoSchedule.token)).toEqual({ status: "accepted" });
      expect(await accept(silentLinked.token)).toEqual({ status: "accepted" });
    } finally {
      await features(org, FEATURES);
    }
    expect((await noticeBodies(silentNoSchedule.quote)).join("|")).not.toContain(NOTE);
    expect((await noticeBodies(silentLinked.quote)).join("|")).not.toContain(NOTE);

    const orphan = await sentQuote(owner, org);
    await inRolledBack(
      async (q) => {
        await q("set local session_replication_role = replica");
        await q("update public.quotes set contact_id = null, deal_id = null where id = $1", [orphan.quote]);
        await q("set local session_replication_role = origin");
      },
      async (q) => {
        expect((await one<{ a: { status: string } }>(q, decideSql, [orphan.token, await fingerprint(q, orphan.token)])).a).toEqual({ status: "accepted" });
        await q("reset role");
        const rows = (await q<{ body: string | null }>("select body from public.notifications where entity_id = $1 and type = 'quote'", [orphan.quote])).rows;
        expect(rows.length).toBeGreaterThan(0);
        for (const r of rows) {
          expect(r.body ?? "").toContain(NOTE);
          expect(r.body ?? "").not.toMatch(/payment_link|no_customer|P0001/);
        }
      },
    );
  });

  it("(485) ב: the rep's in-person acceptance makes the same link, with no maker, and the notice line when it fails", async () => {
    await setSwitch(org, owner, true);
    const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const inPerson = (u: U, quote: string) =>
      asUser(u.id, async (q) => {
        const fp = (await one<{ r: { fingerprint: string } }>(q, "select public.quote_in_person_open($1, $2) as r", [org, quote])).r.fingerprint;
        const r = (
          await one<{ r: { status: string } }>(
            q,
            `select public.quote_in_person_accept(p_org => $1, p_quote => $2, p_fingerprint => $3, p_signer_name => 'נועה לוי',
                     p_signature_kind => 'drawn', p_signature_image => $4, p_wording_version => 'draft-2026-10-18', p_agreed => true,
                     p_user_agent => 'rep-tablet') as r`,
            [org, quote, fp, PNG],
          )
        ).r;
        // the rep's claims are back after the call, in the same transaction
        expect((await one<{ u: string | null }>(q, "select auth.uid()::text as u")).u).toBe(u.id);
        return r;
      });
    const a = await sentQuote(member, org);
    expect(await inPerson(member, a.quote)).toEqual({ status: "accepted" });
    const made = await links(a.quote);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ amount_agorot: await firstStep(org, a.quote), status: "pending", created_by: null, max_installments: 1 });
    expect((await expires(a.quote)).d).toBe(14);
    // (487) ב on the in-person path: the quote's own last day
    const v = await sentQuote(member, org, { validDays: 30 });
    expect(await inPerson(member, v.quote)).toEqual({ status: "accepted" });
    expect((await expires(v.quote)).d).toBe(30);
    expect((await noticeBodies(a.quote)).join("|")).not.toContain(NOTE);
    // a second in-person answer makes nothing more
    expect((await inPerson(member, a.quote)).status).not.toBe("accepted");
    expect(await links(a.quote)).toHaveLength(1);

    // without payment_links: accepted, no link, the line in the notice
    const b = await sentQuote(member, org);
    await features(org, { ...FEATURES, payment_links: false });
    try {
      expect(await inPerson(member, b.quote)).toEqual({ status: "accepted" });
    } finally {
      await features(org, FEATURES);
    }
    expect(await links(b.quote)).toEqual([]);
    const bodies = await noticeBodies(b.quote);
    expect(bodies.length).toBeGreaterThan(0);
    for (const x of bodies) expect(x).toContain(NOTE);

    // switched off: nothing, no line
    await setSwitch(org, owner, false);
    const c = await sentQuote(member, org);
    expect(await inPerson(member, c.quote)).toEqual({ status: "accepted" });
    expect(await links(c.quote)).toEqual([]);
    expect((await noticeBodies(c.quote)).join("|")).not.toContain(NOTE);
    await setSwitch(org, owner, true);
  });

  it("no client may execute the new step or the note", async () => {
    for (const fn of ["app.quote_accept_deposit(null::public.quotes)", "app.quote_deposit_note(null::public.quotes)"]) {
      for (const role of ["authenticated", "service_role"]) {
        const code = await asAdmin(async (q) => {
          await q(`set local role ${role}`);
          return q(`select ${fn}`).then(
            () => null,
            (e: { code?: string }) => e.code,
          );
        }).catch((e: { code?: string }) => e.code);
        expect(code, `${fn} as ${role}`).toBe("42501");
      }
    }
  });
});
