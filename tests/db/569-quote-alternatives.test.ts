import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type PageQuote = {
  quote: { net_total_agorot: number };
  alternatives: string[] | null;
  lines: { name: string; alternative: number | null; is_optional: boolean; optional_selected: boolean }[];
};

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/**
 * QUO-21: a quote with 2..3 alternatives (package A, B, C). An alternative is a group of optional item lines
 * (quote_lines.alternative) with names on the quote (quotes.alternative_names); no alternative is preselected ((927) ב); the
 * quote is sent only whole; the customer accepts exactly one whole alternative (public.quote_public_answer), which becomes the
 * accepted quote's lines and totals and is kept on the decision. A quote without alternatives keeps its fingerprint. Plan key
 * `quote_alternatives` (basic and up, owner (967) ב).
 */
describe("quote alternatives (QUO-21)", () => {
  let owner: U, member: U;
  let org: string;
  let pipelineId: string, stageId: string;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const setKey = (on: boolean) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ quotes: true, quote_alternatives: on })]));

  const draft = (names: string[] | null) =>
    asUser(member.id, async (q) => {
      const contact = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'רון', $2) returning id", [org, member.id])).id;
      const deal = (
        await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'חבילות', $2, $3, $4, $5) returning id", [
          org,
          pipelineId,
          stageId,
          contact,
          member.id,
        ])
      ).id;
      const quote = (
        await one<{ id: string }>(q, "insert into public.quotes (organization_id, title, deal_id, contact_id, alternative_names) values ($1, 'אתר', $2, $3, $4) returning id", [
          org,
          deal,
          contact,
          names,
        ])
      ).id;
      return { quote, deal, contact };
    });
  const line = (quote: string, position: number, name: string, price: number, alternative: number | null, optional = false) =>
    asUser(member.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.quote_lines (organization_id, quote_id, position, kind, name, unit_price_agorot, is_optional, alternative)
           values ($1, $2, $3, 'item', $4, $5, $6, $7) returning id`,
          [org, quote, position, name, price, optional, alternative],
        )
      ).id,
    );
  const send = (quote: string) => asUser(member.id, (q) => q("select public.quote_send($1, $2)", [org, quote]));
  const linkOf = (quote: string) => asUser(member.id, async (q) => (await one<{ t: string }>(q, "select public.quote_link_create($1, $2) as t", [org, quote])).t);
  const page = (token: string) => asService(async (q) => (await one<{ p: PageQuote }>(q, "select public.quote_public($1) as p", [token])).p);
  const fingerprint = (token: string) =>
    asService(async (q) => (await one<{ v: { fingerprint: string } }>(q, "select public.quote_public_version($1) as v", [token])).v.fingerprint);
  const choiceTotal = (quote: string, keys: number[]) =>
    asAdmin(
      async (q) =>
        (
          await one<{ t: string }>(
            q,
            `select (app.quote_counted_totals(q, q.vat_rate_bp,
                       (select array_agg(o.id) from (select l.id, row_number() over (order by l.position, l.id) as place
                                                       from public.quote_lines l where l.quote_id = q.id) o where o.place = any ($2::integer[])))
                     ->> 'total_agorot') as t
               from public.quotes q where q.id = $1`,
            [quote, keys],
          )
        ).t,
    );
  const answer = (token: string, fp: string, keys: number[], total: number) =>
    asService(
      async (q) =>
        (
          await one<{ a: { status: string } }>(
            q,
            `select public.quote_public_answer(p_token => $1, p_decision => 'accepted', p_fingerprint => $2, p_signer_name => 'רון כהן',
                      p_signature_kind => 'drawn', p_signature_image => $3, p_wording_version => 'draft-2026-10-18', p_agreed => true,
                      p_optional_keys => $4::integer[], p_accepted_total_agorot => $5) as a`,
            [token, fp, PNG, keys, total],
          )
        ).a,
    );

  beforeAll(async () => {
    owner = await createUser("qalt-owner");
    org = await createOrg(owner.id, "עסק החבילות");
    member = await addMember(org, owner.id, "member", "qalt-member");
    await setKey(true);
    await asUser(owner.id, (q) =>
      q("insert into public.org_document_settings (organization_id, vat_status, quote_accept_deal) values ($1, 'licensed', 'auto') on conflict (organization_id) do update set quote_accept_deal = 'auto'", [org]),
    );
    const pipe = await asAdmin((q) =>
      one<{ p: string; s: string }>(
        q,
        "select p.id as p, s.id as s from public.pipelines p join public.stages s on s.pipeline_id = p.id where p.organization_id = $1 and p.is_default and s.kind = 'open' order by s.position limit 1",
        [org],
      ),
    );
    pipelineId = pipe.p;
    stageId = pipe.s;
  });

  it("the key is basic and up (owner (967) ב), off in the fallback", async () => {
    const plans = await asAdmin((q) => q<{ key: string; v: string | null }>("select key, features ->> 'quote_alternatives' as v from public.plans"));
    const expected: Record<string, string> = { free: "false", personal: "false", basic: "true", pro: "true", business: "true" };
    for (const r of plans.rows) expect(r.v, r.key).toBe(expected[r.key]);
    expect((await asAdmin((q) => one<{ v: string }>(q, "select app.plan_key_defaults() -> 'features' ->> 'quote_alternatives' as v"))).v).toBe("false");
  });

  it("without the key no names or line alternative are written; clearing needs no key", async () => {
    const { quote } = await draft(["בסיס", "מורחב"]);
    await setKey(false);
    try {
      const err = await pgError(asUser(member.id, (q) => q("update public.quotes set alternative_names = array['א','ב','ג'] where id = $1", [quote])));
      expect(err.hint).toBe("feature:quote_alternatives");
      expect((await pgError(line(quote, 1, "x", 100, 1))).hint).toBe("feature:quote_alternatives");
      await asUser(member.id, (q) => q("update public.quotes set alternative_names = null where id = $1", [quote]));
    } finally {
      await setKey(true);
    }
  });

  it("names are 2..3, distinct and trimmed; a line names an existing alternative and is an optional, never preselected ((927) ב)", async () => {
    expect((await pgError(draft(["רק אחת"]))).hint).toBe("quote_alternative:names");
    expect((await pgError(draft(["א", " א "]))).hint).toBe("quote_alternative:names");
    const { quote } = await draft([" בסיס ", "מורחב"]);
    const names = await asAdmin((q) => one<{ n: string[] }>(q, "select alternative_names as n from public.quotes where id = $1", [quote]));
    expect(names.n).toEqual(["בסיס", "מורחב"]);
    expect((await pgError(line(quote, 1, "x", 100, 3))).hint).toBe("quote_alternative:unknown");
    const a1 = await line(quote, 1, "אתר בסיסי", 100000, 1);
    const a2 = await line(quote, 2, "אתר מורחב", 200000, 2);
    const rows = await asAdmin((q) => q<{ id: string; is_optional: boolean; optional_selected: boolean }>("select id, is_optional, optional_selected from public.quote_lines where quote_id = $1", [quote]));
    expect(Object.fromEntries(rows.rows.map((r) => [r.id, [r.is_optional, r.optional_selected]]))).toEqual({ [a1]: [true, false], [a2]: [true, false] });
    // a name in use cannot be removed
    const inUse = await pgError(asUser(member.id, (q) => q("update public.quotes set alternative_names = null where id = $1", [quote])));
    expect([inUse.hint, inUse.message]).toEqual(["quote_alternative:in_use", inUse.message]);
  });

  it("is sent only whole; the stored totals leave the alternatives out ((927) ב); names and alternatives freeze", async () => {
    const { quote } = await draft(["בסיס", "מורחב", "פרימיום"]);
    await line(quote, 1, "הקמה", 50000, null);
    await line(quote, 2, "בסיס", 100000, 1);
    await line(quote, 3, "מורחב", 200000, 2);
    expect((await pgError(send(quote))).hint).toBe("quote_alternative:incomplete");
    await line(quote, 4, "פרימיום", 300000, 3);
    await send(quote);
    const row = await asAdmin((q) => one<{ net: string }>(q, "select net_total_agorot as net from public.quotes where id = $1", [quote]));
    // only the line outside the alternatives is counted until the customer picks one
    expect(Number(row.net)).toBe(50000);
    // a person no longer edits a sent quote (RLS: 0 rows); the server's own writes are refused by the trigger
    const touched = await asUser(member.id, (q) => q("update public.quotes set alternative_names = array['a','b'] where id = $1", [quote]));
    expect(touched.rowCount).toBe(0);
    expect((await pgError(asAdmin((q) => q("update public.quotes set alternative_names = array['a','b'] where id = $1", [quote])))).hint).toBe("quote:frozen");
  });

  it("the page lists the names and each line's alternative; the customer accepts exactly one whole alternative", async () => {
    const { quote, deal } = await draft(["בסיס", "מורחב"]);
    await line(quote, 1, "הקמה", 50000, null);
    await line(quote, 2, "בסיס א", 100000, 1);
    await line(quote, 3, "בסיס ב", 10000, 1);
    await line(quote, 4, "מורחב", 200000, 2);
    await line(quote, 5, "תוספת", 5000, null, true);
    await send(quote);
    const token = await linkOf(quote);
    const shown = await page(token);
    expect(shown.alternatives).toEqual(["בסיס", "מורחב"]);
    expect(shown.lines.map((l) => l.alternative)).toEqual([null, 1, 1, 2, null]);
    const fp = await fingerprint(token);

    // two alternatives, part of one, or none: refused
    expect(await answer(token, fp, [2, 3, 4], Number(await choiceTotal(quote, [2, 3, 4])))).toEqual({ status: "invalid" });
    expect(await answer(token, fp, [2], Number(await choiceTotal(quote, [2])))).toEqual({ status: "invalid" });
    expect(await answer(token, fp, [5], Number(await choiceTotal(quote, [5])))).toEqual({ status: "invalid" });
    // alternative 2 with the extra optional line
    const total = Number(await choiceTotal(quote, [4, 5]));
    expect(await answer(token, fp, [4, 5], total)).toEqual({ status: "accepted" });

    const decision = await asAdmin((q) => one<{ alternative: number; accepted_total_agorot: string }>(q, "select alternative, accepted_total_agorot from public.quote_decisions where quote_id = $1", [quote]));
    expect(decision.alternative).toBe(2);
    expect(Number(decision.accepted_total_agorot)).toBe(total);
    const net = await asAdmin((q) => one<{ net: string }>(q, "select net_total_agorot as net from public.quotes where id = $1", [quote]));
    expect(Number(net.net)).toBe(255000);
    // the deal takes the picked alternative's lines only (QUO-13 auto)
    const lines = await asAdmin((q) => q<{ description: string }>("select description from public.deal_lines where deal_id = $1 order by position", [deal]));
    expect(lines.rows.map((r) => r.description)).toEqual(["הקמה", "מורחב", "תוספת"]);
  });

  // review 7: the rep's in-person acceptance (SGN-07) takes the same rule as the customer's link
  it("in person, a mixed or partial choice is refused; one whole alternative is accepted", async () => {
    const { quote } = await draft(["בסיס", "מורחב"]);
    await line(quote, 1, "הקמה", 50000, null);
    await line(quote, 2, "בסיס א", 100000, 1);
    await line(quote, 3, "בסיס ב", 10000, 1);
    await line(quote, 4, "מורחב", 200000, 2);
    await send(quote);
    await linkOf(quote);
    const fp = await asUser(member.id, async (q) => (await one<{ r: { fingerprint: string } }>(q, "select public.quote_in_person_open($1, $2) as r", [org, quote])).r.fingerprint);
    const accept = (keys: number[], total: number) =>
      asUser(member.id, async (q) =>
        (
          await one<{ r: { status: string } }>(
            q,
            `select public.quote_in_person_accept(p_org => $1, p_quote => $2, p_fingerprint => $3, p_signer_name => 'רון כהן',
                     p_signature_kind => 'drawn', p_signature_image => $4, p_wording_version => 'draft-2026-10-18', p_agreed => true,
                     p_user_agent => 'rep-tablet', p_optional_keys => $5::integer[], p_accepted_total_agorot => $6) as r`,
            [org, quote, fp, PNG, keys, total],
          )
        ).r,
      );
    expect(await accept([2, 4], Number(await choiceTotal(quote, [2, 4])))).toMatchObject({ status: "invalid" });
    expect(await accept([2], Number(await choiceTotal(quote, [2])))).toMatchObject({ status: "invalid" });
    expect(await accept([], Number(await choiceTotal(quote, [])))).toMatchObject({ status: "invalid" });
    expect(await accept([2, 3], Number(await choiceTotal(quote, [2, 3])))).toMatchObject({ status: "accepted" });
    const decision = await asAdmin((q) => one<{ alternative: number }>(q, "select alternative from public.quote_decisions where quote_id = $1", [quote]));
    expect(decision.alternative).toBe(1);
  });

  it("a quote without alternatives keeps its fingerprint formula; a version keeps the alternatives", async () => {
    const plain = await draft(null);
    await line(plain.quote, 1, "פריט", 1000, null);
    // 021136's formula, written out: a quote without alternatives hashes exactly as before
    const fps = await asAdmin((q) =>
      one<{ a: string; b: string }>(
        q,
        `select app.quote_fingerprint(q) as a,
                encode(sha256(convert_to(jsonb_build_object(
                  'number', q.number_display, 'title', q.title,
                  'customer', jsonb_build_array(q.customer_name, q.customer_contact_name),
                  'dates', jsonb_build_array(q.quote_date, q.valid_until, q.sent_at),
                  'vat', jsonb_build_array(q.prices_include_vat, q.no_vat_reason, q.no_vat_note, q.vat_rate_bp),
                  'discount', jsonb_build_array(q.discount_bp, q.discount_agorot),
                  'totals', jsonb_build_array(q.subtotal_agorot, q.discount_total_agorot, q.net_total_agorot, q.vat_agorot, q.total_agorot, q.currency),
                  'texts', jsonb_build_array(q.notes, q.terms),
                  'lines', (select jsonb_agg(jsonb_build_array(l.position, l.kind, l.name, l.description, l.unit_name, l.quantity,
                                     l.unit_price_agorot, l.discount_bp, l.discount_agorot, l.vat_exempt, l.billing, l.is_optional,
                                     l.optional_selected, l.total_agorot) order by l.position, l.id) from public.quote_lines l where l.quote_id = q.id),
                  'schedule', '[]'::jsonb)::text, 'UTF8')), 'hex') as b
           from public.quotes q where q.id = $1`,
        [plain.quote],
      ),
    );
    expect(fps.a).toBe(fps.b);

    const { quote } = await draft(["בסיס", "מורחב"]);
    await line(quote, 1, "בסיס", 100000, 1);
    await line(quote, 2, "מורחב", 200000, 2);
    await send(quote);
    const v = await asUser(member.id, async (q) => (await one<{ v: string }>(q, "select public.quote_new_version($1, $2) as v", [org, quote])).v);
    const copy = await asAdmin((q) => one<{ n: string[] }>(q, "select alternative_names as n from public.quotes where id = $1", [v]));
    expect(copy.n).toEqual(["בסיס", "מורחב"]);
    const alts = await asAdmin((q) => q<{ a: number }>("select alternative as a from public.quote_lines where quote_id = $1 order by position", [v]));
    expect(alts.rows.map((r) => r.a)).toEqual([1, 2]);
  });

  it("review of (927): before the choice, money waiting and the quotes report count the base plus the cheapest alternative", async () => {
    const report = () =>
      asUser(member.id, async (q) =>
        (await one<{ r: { totals: { open_amount: number; open_cheapest_alternatives: number } } }>(q, "select public.report_quotes($1, now() - interval '1 day', now() + interval '1 day', $2) as r", [org, member.id])).r.totals,
      );
    const before = await report();
    const { quote } = await draft(["יקרה", "זולה"]);
    await line(quote, 1, "בסיס", 1000, null);
    await line(quote, 2, "חלופה יקרה", 5000, 1, true);
    await line(quote, 3, "חלופה זולה", 3000, 2, true);
    await send(quote);
    const cheapest = Number(await choiceTotal(quote, [1, 3]));
    const stored = await asAdmin((q) => one<{ t: string }>(q, "select total_agorot::text as t from public.quotes where id = $1", [quote]));
    expect(Number(stored.t)).toBeLessThan(cheapest);
    const money = await asUser(member.id, async (q) =>
      (await one<{ r: { quotes: { cheapest_alternatives: number; rows: { id: string; total_agorot: number; cheapest_alternative: boolean }[] } } }>(q, "select public.report_money_waiting($1, $2) as r", [org, member.id])).r.quotes,
    );
    expect(money.rows.find((r) => r.id === quote)).toMatchObject({ total_agorot: cheapest, cheapest_alternative: true });
    expect(money.cheapest_alternatives).toBeGreaterThanOrEqual(1);
    const after = await report();
    expect(after.open_amount - before.open_amount).toBe(cheapest);
    expect(after.open_cheapest_alternatives - before.open_cheapest_alternatives).toBe(1);
    // an outsider's call answers nothing; after acceptance the stored totals stand (the floor answers null)
    const floor = (u: U) => asUser(u.id, async (q) => (await one<{ f: unknown }>(q, "select app.quote_alternatives_floor($1, $2) as f", [org, quote])).f);
    expect(await floor(member)).toEqual({ net_total_agorot: expect.any(Number), total_agorot: cheapest });
    const stranger = await createUser("qalt-stranger");
    expect(await floor(stranger)).toBeNull();
    // RVW-261: a member of the business who does not read the quote's deal gets nothing either
    const colleague = await addMember(org, owner.id, "member", "qalt-colleague");
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    expect(await floor(colleague)).toBeNull();
    expect(await floor(owner)).toEqual({ net_total_agorot: expect.any(Number), total_agorot: cheapest });
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    expect(await floor(colleague)).toEqual({ net_total_agorot: expect.any(Number), total_agorot: cheapest });
    await asAdmin((q) => q("update public.quotes set status = 'accepted' where id = $1", [quote]));
    expect(await floor(member)).toBeNull();
  });
});
