import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Item = { record_id: string; product: string; remaining: string; total?: string | null; expires_on?: string | null };

/**
 * GAP-12 (owner's answer (2) ג): a contacts import opens each row's punch card with its remaining entries, through
 * public.import_punch_cards (the caller's own running contacts import, an owner or admin, the plan key, a contact the job
 * made or one an update-mode job may edit, an offerable punch card product by SKU or name). The entries already used are
 * imported uses; undoing the import cancels the job's untouched cards and keeps a card someone used.
 */
describe("punch card balances in an import (GAP-12)", () => {
  let owner: U, admin: U, manager: U, outsider: U;
  let org: string, otherOrg: string;
  let product: string;
  const FEATURES = { products: true, payments: true, punch_cards: true, granular_permissions: true };

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const newJob = (who: U, mode = "skip", o = org, entity = "contact") =>
    asUser(who.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.import_jobs (organization_id, entity_type, file_name, duplicate_mode, total_rows) values ($1, $2, 'cards.csv', $3, 5) returning id",
          [o, entity, mode],
        )
      ).id,
    );
  const finish = (who: U, job: string) => asUser(who.id, (q) => q("update public.import_jobs set status = 'done' where id = $1", [job]));
  const importedContact = (who: U, job: string, name: string, o = org) =>
    asUser(who.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, import_job_id) values ($1, $2, $3) returning id", [o, name, job])).id,
    );
  const cards = (who: U, job: string, items: Item[], o = org) =>
    asUser(who.id, async (q) => (await one<{ r: string[] }>(q, "select public.import_punch_cards($1, $2, $3) as r", [o, job, JSON.stringify(items)])).r);
  const cardOf = (contactId: string) =>
    asAdmin(async (q) =>
      (
        await q<{ id: string; status: string; total: number; manual: boolean; payment_id: string | null; job: string | null; left: number; expires_on: string | null; reason: string | null }>(
          `select c.id, c.status, c.entries_total as total, c.activated_manually as manual, c.payment_id, c.import_job_id as job,
                  c.expires_on::text as expires_on, c.cancel_reason as reason,
                  c.entries_total - (select count(*) from public.punch_card_uses u where u.card_id = c.id and u.returned_at is null)::int as left
             from public.punch_cards c where c.contact_id = $1 order by c.created_at`,
          [contactId],
        )
      ).rows,
    );
  const undo = (who: U, job: string) => asUser(who.id, async (q) => (await one<{ r: Record<string, number> }>(q, "select public.undo_import($1, $2) as r", [org, job])).r);
  const undoOwn = (who: U, job: string) =>
    asUser(who.id, async (q) => (await one<{ r: Record<string, number> }>(q, "select public.undo_own_import($1, $2) as r", [org, job])).r);

  beforeAll(async () => {
    owner = await createUser("ipc-owner");
    org = await createOrg(owner.id, "סטודיו מייבא");
    admin = await addMember(org, owner.id, "admin", "ipc-admin");
    manager = await addMember(org, owner.id, "manager", "ipc-manager");
    outsider = await createUser("ipc-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    for (const o of [org, otherOrg]) {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [o, JSON.stringify(FEATURES)]));
    }
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    product = await asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.products (organization_id, name, sku, kind, price_agorot, punch_entries, punch_validity_count, punch_validity_unit)
           values ($1, 'כרטיסיית פילאטיס', 'PIL-10', 'punch_card', 60000, 10, 6, 'months') returning id`,
          [org],
        )
      ).id,
    );
    // two products of the same name: never guessed
    for (const sku of ["YOGA-A", "YOGA-B"]) {
      await asUser(owner.id, (q) =>
        q("insert into public.products (organization_id, name, sku, kind, price_agorot, punch_entries) values ($1, 'כרטיסיית יוגה', $2, 'punch_card', 1000, 5)", [org, sku]),
      );
    }
    await asUser(owner.id, (q) => q("insert into public.products (organization_id, name, kind, price_agorot) values ($1, 'שירות רגיל', 'service', 1000)", [org]));
  });

  it("opens an active manual card with the remaining entries, by SKU or name, and reports every refusal", async () => {
    const job = await newJob(owner);
    const a = await importedContact(owner, job, "רונית");
    const b = await importedContact(owner, job, "דנה");
    const c = await importedContact(owner, job, "שירה");
    const future = await asAdmin(async (q) => (await one<{ d: string }>(q, "select (current_date + 30)::text as d")).d);
    const result = await cards(owner, job, [
      { record_id: a, product: "pil-10", remaining: "4" },
      { record_id: b, product: " כרטיסיית פילאטיס ", remaining: "7", total: "12", expires_on: future },
      { record_id: c, product: "כרטיסיית יוגה", remaining: "2" },
      { record_id: c, product: "שירות רגיל", remaining: "2" },
      { record_id: c, product: "PIL-10", remaining: "11" },
      { record_id: c, product: "PIL-10", remaining: "0" },
      { record_id: c, product: "PIL-10", remaining: "2", expires_on: "2001-01-01" },
      { record_id: c, product: "PIL-10", remaining: "שתיים" },
      { record_id: "not-a-uuid", product: "PIL-10", remaining: "2" },
      { record_id: c, product: "PIL-10", remaining: "2", total: "1" },
    ]);
    expect(result).toEqual(["written", "written", "product_ambiguous", "product", "entries", "entries", "date", "entries", "invalid", "entries"]);

    const [cardA] = await cardOf(a);
    expect(cardA).toMatchObject({ status: "active", total: 10, manual: true, payment_id: null, job, left: 4 });
    expect(await asAdmin(async (q) => (await one<{ p: string }>(q, "select product_id as p from public.punch_cards where id = $1", [cardA.id])).p)).toBe(product);
    // the product's validity from today in the business's zone (not the server's date: near midnight they differ)
    expect(cardA.expires_on).toBe(await asAdmin(async (q) => (await one<{ d: string }>(q,
      "select ((now() at time zone o.timezone)::date + interval '6 months')::date::text as d from public.organizations o where o.id = $1", [org])).d));
    const [cardB] = await cardOf(b);
    expect(cardB).toMatchObject({ total: 12, left: 7, expires_on: future });
    // the used entries are imported uses with no meeting
    expect(
      await asAdmin(async (q) => one(q, "select count(*)::int as n, bool_and(imported) as imported, bool_and(meeting_id is null) as no_meeting from public.punch_card_uses where card_id = $1", [cardA.id])),
    ).toEqual({ n: 6, imported: true, no_meeting: true });
    expect(await cardOf(c)).toEqual([]);

    // the same file again: the contact already holds an imported card of this product
    expect(await cards(owner, job, [{ record_id: a, product: "PIL-10", remaining: "4" }])).toEqual(["exists"]);
    // PKG-07: a manual card (count only)
    const report = await asUser(owner.id, async (q) => (await one<{ r: { totals: Record<string, number> } }>(q, "select public.report_punch_cards($1, 30) as r", [org])).r);
    expect(JSON.stringify(report)).toContain("manual");
  });

  it("only the caller's own running contacts import, an owner or admin, the plan key, and a record of the job", async () => {
    const job = await newJob(owner);
    const mine = await importedContact(owner, job, "שלי");
    const item = { record_id: mine, product: "PIL-10", remaining: "3" };
    // someone else's job, another business, a manager (no hand activation), an outsider
    expect((await pgError(cards(admin, job, [item]))).code).toBe("42501");
    const managerJob = await newJob(manager);
    expect(await pgError(cards(manager, managerJob, [item]))).toMatchObject({ hint: "punch_card:activate_admin" });
    expect((await pgError(cards(outsider, job, [item], otherOrg))).code).toBe("42501");
    // a leads import, or a finished one
    const leadJob = await newJob(owner, "skip", org, "lead");
    expect((await pgError(cards(owner, leadJob, [item]))).code).toBe("42501");
    // a contact that is not the job's (an existing one in a skip-mode job), or another business's
    const existing = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'קיים') returning id", [org])).id);
    const outsiderJob = await newJob(outsider, "skip", otherOrg);
    const foreign = await importedContact(outsider, outsiderJob, "זר", otherOrg);
    expect(await cards(owner, job, [{ ...item, record_id: existing }, { ...item, record_id: foreign }])).toEqual(["refused", "refused"]);
    // a product of another business is never found
    expect(await cards(outsider, outsiderJob, [{ record_id: foreign, product: "PIL-10", remaining: "1" }], otherOrg)).toEqual(["product"]);
    // an update-mode job may give a card to an existing contact the caller may edit
    const updateJob = await newJob(owner, "update");
    expect(await cards(owner, updateJob, [{ ...item, record_id: existing }])).toEqual(["written"]);
    // at most 1,000 a call
    expect(await pgError(cards(owner, job, Array.from({ length: 1001 }, () => item)))).toMatchObject({ hint: "import_punch_card:too_many" });
    // the plan key
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"punch_cards\": false}' where organization_id = $1", [org]));
    try {
      expect(await pgError(cards(owner, job, [item]))).toMatchObject({ hint: "feature:punch_cards" });
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"punch_cards\": true}' where organization_id = $1", [org]));
    }
    await finish(owner, job);
    expect((await pgError(cards(owner, job, [item]))).code).toBe("42501");
    await finish(owner, updateJob);
    await finish(owner, leadJob);
    await finish(manager, managerJob);
  });

  it("undoing the import cancels its untouched cards and keeps a card someone used", async () => {
    const job = await newJob(admin);
    const used = await importedContact(admin, job, "השתמשה");
    const untouched = await importedContact(admin, job, "לא נגעו");
    expect(
      await cards(admin, job, [
        { record_id: used, product: "PIL-10", remaining: "5" },
        { record_id: untouched, product: "PIL-10", remaining: "5" },
      ]),
    ).toEqual(["written", "written"]);
    await finish(admin, job);
    // a real use after the import (the server's write, as a held meeting makes)
    const [usedCard] = await cardOf(used);
    await asAdmin((q) => q("insert into public.punch_card_uses (organization_id, card_id, used_on) values ($1, $2, current_date)", [org, usedCard.id]));
    const result = await undo(admin, job);
    expect(result).toMatchObject({ punch_cards: 1, punch_cards_kept: 1 });
    expect((await cardOf(untouched))[0]).toMatchObject({ status: "cancelled", reason: "בוטל עם ביטול הייבוא" });
    expect((await cardOf(used))[0]).toMatchObject({ status: "active" });
  });

  it("undo_own_import keeps a contact whose imported card was used, and undoes one whose card was not", async () => {
    // an admin imports, then becomes a member with the import permission (PRM-01's own undo)
    const later = await addMember(org, owner.id, "admin", "ipc-later");
    const job = await newJob(later);
    const used = await importedContact(later, job, "בשימוש");
    const plain = await importedContact(later, job, "פשוט");
    await cards(later, job, [
      { record_id: used, product: "PIL-10", remaining: "3" },
      { record_id: plain, product: "PIL-10", remaining: "3", total: "3" },
    ]);
    await finish(later, job);
    await asAdmin((q) => q("update public.memberships set role = 'member' where organization_id = $1 and user_id = $2", [org, later.id]));
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, later.id, ["import"]]));
    const [usedCard] = await cardOf(used);
    await asAdmin((q) => q("insert into public.punch_card_uses (organization_id, card_id, used_on) values ($1, $2, current_date)", [org, usedCard.id]));
    const result = await undoOwn(later, job);
    // the contact whose card was used is work and stays; a member cancels no card (both are reported kept)
    expect(result).toMatchObject({ done: 1, kept: 1, punch_cards_kept: 2 });
    expect(result.punch_cards).toBeUndefined();
    expect(await asAdmin(async (q) => (await one<{ binned: boolean }>(q, "select deleted_at is not null as binned from public.contacts where id = $1", [plain])).binned)).toBe(true);
    expect(await asAdmin(async (q) => (await one<{ binned: boolean }>(q, "select deleted_at is not null as binned from public.contacts where id = $1", [used])).binned)).toBe(false);
  });

  it("at most 20,000 imported entries a call, all or nothing; an imported entry is never given back", async () => {
    const job = await newJob(owner);
    const many: string[] = [];
    for (let i = 0; i < 21; i++) many.push(await importedContact(owner, job, `רבים ${i}`));
    // 21 x 999 used entries: over the cap, so the whole call is refused and nothing stays
    expect(
      await pgError(cards(owner, job, many.map((id) => ({ record_id: id, product: "PIL-10", remaining: "1", total: "1000" })))),
    ).toMatchObject({ hint: "import_punch_card:too_many_entries" });
    expect(await cardOf(many[0])).toEqual([]);
    // 20 x 999 fits
    expect(await cards(owner, job, many.slice(0, 20).map((id) => ({ record_id: id, product: "PIL-10", remaining: "1", total: "1000" })))).toEqual(
      Array.from({ length: 20 }, () => "written"),
    );
    const [card] = await cardOf(many[0]);
    expect(card.left).toBe(1);
    const imported = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.punch_card_uses where card_id = $1 limit 1", [card.id])).id);
    expect(await pgError(asUser(owner.id, (q) => q("select public.punch_card_use_return($1, $2, 'טעות')", [org, imported])))).toMatchObject({
      hint: "punch_card_use:imported",
    });
    // a real use is still given back
    const real = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.punch_card_uses (organization_id, card_id, used_on) values ($1, $2, current_date) returning id", [org, card.id])).id,
    );
    await asUser(owner.id, (q) => q("select public.punch_card_use_return($1, $2, 'טעות')", [org, real]));
    await finish(owner, job);
  });

  it("the import's alert baseline reads the same candidates as the job, for the given cards only", async () => {
    const job = await newJob(owner);
    const a = await importedContact(owner, job, "בדיקה א");
    const b = await importedContact(owner, job, "בדיקה ב");
    await cards(owner, job, [
      { record_id: a, product: "PIL-10", remaining: "8" },
      { record_id: b, product: "PIL-10", remaining: "9" },
    ]);
    await finish(owner, job);
    const ids = [(await cardOf(a))[0].id, (await cardOf(b))[0].id];
    // low_entries 9: both cards meet "few left" now; compare the two readings before anything marks them
    await asAdmin((q) => q("insert into public.punch_card_alert_settings (organization_id, low_entries) values ($1, 9) on conflict (organization_id) do update set low_entries = 9", [org]));
    try {
      const both = await asAdmin(async (q) => {
        await q("delete from app.punch_card_alerts_sent where card_id = any ($1)", [ids]);
        const of = (await q("select card_id, kind, remaining, used from app.punch_card_alert_candidates_of_cards($1, $2) order by card_id, kind", [org, ids])).rows;
        const all = (
          await q("select card_id, kind, remaining, used from app.punch_card_alert_candidates(array[$1]::uuid[], true) where card_id = any ($2) order by card_id, kind", [org, ids])
        ).rows;
        return { of, all };
      });
      expect(both.of.length).toBe(2);
      expect(both.of).toEqual(both.all);
    } finally {
      await asAdmin((q) => q("update public.punch_card_alert_settings set low_entries = 2 where organization_id = $1", [org]));
    }
  });

  it("a card imported at or under the alert number tells no one (an existing state)", async () => {
    const job = await newJob(owner);
    const few = await importedContact(owner, job, "מעט");
    expect(await cards(owner, job, [{ record_id: few, product: "PIL-10", remaining: "1" }])).toEqual(["written"]);
    const [card] = await cardOf(few);
    expect(await asAdmin(async (q) => one(q, "select kind, baseline, done_at is not null as done from app.punch_card_alerts_sent where card_id = $1", [card.id]))).toEqual({
      kind: "low",
      baseline: true,
      done: true,
    });
    await finish(owner, job);
  });
});
