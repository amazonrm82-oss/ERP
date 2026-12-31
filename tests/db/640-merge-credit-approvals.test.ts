import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Row = Record<string, unknown>;

/**
 * RVW-266: a contact or company merge keeps the duplicate's credit approval requests (APR-01, 021971) on the kept record
 * (they used to cascade with the duplicate), computes a no-original request's fingerprint again from the moved ids,
 * voids an approved unused no-original approval (and a pending one that would clash with a pending one of the kept
 * record), and adds the kept record's key to the credits' kept scope keys so the 30-day total counts the duplicate's
 * credits.
 */
describe("a merge keeps credit approval requests (RVW-266)", () => {
  let owner: U, member: U, manager: U, outsider: U;
  let org: string, otherOrg: string;
  let seq = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const features = (id: string) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [
        id,
        JSON.stringify({ documents: true, approvals: true, companies: true, granular_permissions: true }),
      ]),
    );
  const contactIn = (orgId: string, u: U, name: string, company: string | null = null) =>
    asUser(u.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.contacts (organization_id, first_name, owner_id, company_id) values ($1, $2, $3, $4) returning id",
          [orgId, name, u.id, company],
        )
      ).id,
    );
  const companyIn = (orgId: string, u: U, name: string) =>
    asUser(u.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id) values ($1, $2, $3) returning id", [orgId, name, u.id])).id,
    );
  /** A credit request row as the server writes it (fingerprint from its own columns). */
  const request = (
    orgId: string,
    by: string | null,
    v: { amount: number; contact?: string | null; company?: string | null; document?: string | null; status?: string; used?: boolean; note?: string },
  ) =>
    asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.approval_requests (organization_id, subject_type, requested_by, requester_role, fingerprint, amount_agorot,
             steps, status, credit_document_id, credit_contact_id, credit_company_id, used_at, decided_at, note)
           values ($1, 'credit', $2, 'member', app.credit_approval_fingerprint($3, $4, null, $5, $6), $3, '[]'::jsonb, $7, $4, $5, $6,
                   case when $8 then now() end, case when $7 <> 'pending' then now() end, $9)
           returning id`,
          [orgId, by, v.amount, v.document ?? null, v.contact ?? null, v.company ?? null, v.status ?? "pending", v.used ?? false, v.note ?? null],
        )
      ).id,
    );
  const row = (id: string) => asAdmin((q) => one<Row>(q, "select * from public.approval_requests where id = $1", [id]));
  const fp = (amount: number, document: string | null, contact: string | null, company: string | null) =>
    asAdmin(async (q) =>
      (await one<{ f: string }>(q, "select app.credit_approval_fingerprint($1, $2, null, $3, $4) as f", [amount, document, contact, company])).f,
    );
  const merge = (type: "contact" | "company", keep: string, dup: string) =>
    asUser(owner.id, (q) => q("select public.merge_records($1, $2, $3, $4, '{}')", [org, type, keep, dup]));
  const count = () =>
    asAdmin(async (q) => Number((await one<{ n: string }>(q, "select count(*) as n from public.approval_requests where organization_id = $1", [org])).n));

  beforeAll(async () => {
    owner = await createUser("mca-owner");
    org = await createOrg(owner.id, "עסק המיזוגים");
    member = await addMember(org, owner.id, "member", "mca-member");
    manager = await addMember(org, owner.id, "manager", "mca-manager");
    outsider = await createUser("mca-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await features(org);
    await features(otherOrg);
    await asUser(owner.id, (q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed')", [org]));
    // members record documents (PRM-01 `documents`); every member credit needs a manager's approval
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, member.id, ["documents"]]));
    await asUser(owner.id, (q) =>
      q(
        "insert into public.approval_rules (organization_id, kind, threshold_agorot, requester_roles, approver_kind, approver_role) values ($1, 'credit_amount', 0, array['member'], 'role', 'manager')",
        [org],
      ),
    );
  });
  const askCredit = (document: string | null, contactId: string | null, amount: number) =>
    asUser(member.id, async (q) =>
      (
        await one<{ r: { status: string; id: string } }>(q, "select public.approval_request_credit($1, $2, null, $3, null, $4, null) as r", [
          org,
          document,
          contactId,
          amount,
        ])
      ).r,
    );
  const decide = (id: string) =>
    asUser(manager.id, async (q) => (await one<{ r: { status: string } }>(q, "select public.approval_decide($1, $2, 'approve', null) as r", [org, id])).r);
  const originalOn = (contactId: string) =>
    asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, net_agorot, vat_agorot, vat_rate_bp) values ($1, $2, 'tax_invoice', $3, 10000, 10000, 0, 0) returning id",
          [org, contactId, `T-${++seq}`],
        )
      ).id,
    );

  it("a contact merge moves every request to the kept contact; only the right ones are voided; nothing is deleted", async () => {
    const keep = await contactIn(org, owner, "שמור");
    const dup = await contactIn(org, owner, "כפול");
    const original = await asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'tax_invoice', $3, 117000) returning id",
          [org, dup, `T-${++seq}`],
        )
      ).id,
    );
    const docApproved = await request(org, member.id, { amount: 1000, document: original, contact: dup, status: "approved" });
    const pending = await request(org, member.id, { amount: 2000, contact: dup });
    const clash = await request(org, member.id, { amount: 3000, contact: dup });
    const keptPending = await request(org, member.id, { amount: 3000, contact: keep });
    const approved = await request(org, member.id, { amount: 4000, contact: dup, status: "approved" });
    const used = await request(org, member.id, { amount: 5000, contact: dup, status: "approved", used: true });
    const declined = await request(org, member.id, { amount: 6000, contact: dup, status: "declined" });
    const docFp = (await row(docApproved)).fingerprint;
    const before = await count();

    await merge("contact", keep, dup);

    expect(await count()).toBe(before);
    // with an original: moved, its fingerprint and approval untouched
    const d = await row(docApproved);
    expect(d.credit_contact_id).toBe(keep);
    expect(d.fingerprint).toBe(docFp);
    expect(d.status).toBe("approved");
    // pending without an original: moved, fingerprint of the kept contact, still pending
    const p = await row(pending);
    expect(p.credit_contact_id).toBe(keep);
    expect(p.status).toBe("pending");
    expect(p.fingerprint).toBe(await fp(2000, null, keep, null));
    // a pending one that would clash with the kept contact's own pending request: voided
    expect((await row(clash)).status).toBe("voided");
    expect((await row(clash)).credit_contact_id).toBe(keep);
    expect((await row(keptPending)).status).toBe("pending");
    // an approved, unused approval given for the duplicate is never spent on the kept contact
    const a = await row(approved);
    expect(a.status).toBe("voided");
    expect(a.credit_contact_id).toBe(keep);
    // history moves as it is
    const u = await row(used);
    expect(u.status).toBe("approved");
    expect(u.used_at).not.toBeNull();
    expect(u.credit_contact_id).toBe(keep);
    expect((await row(declined)).status).toBe("declined");
    // the requester is told about each void
    const notices = await asAdmin(async (q) =>
      (await q<{ entity_id: string }>("select entity_id from public.notifications where user_id = $1 and type = 'approval' and organization_id = $2", [member.id, org]))
        .rows.map((r) => r.entity_id),
    );
    expect(notices.sort()).toEqual([approved, clash].sort());
  });

  it("a company merge moves the company's requests", async () => {
    const keep = await companyIn(org, owner, "חברה שמורה");
    const dup = await companyIn(org, owner, "חברה כפולה");
    const pending = await request(org, member.id, { amount: 7000, company: dup });
    await merge("company", keep, dup);
    const p = await row(pending);
    expect(p.credit_company_id).toBe(keep);
    expect(p.status).toBe("pending");
    expect(p.fingerprint).toBe(await fp(7000, null, null, keep));
  });

  it("the kept customer's 30-day total counts the duplicate's credits made before the merge", async () => {
    const keep = await companyIn(org, owner, "שמורה לסכום");
    const dup = await companyIn(org, owner, "כפולה לסכום");
    const elsewhere = await companyIn(org, owner, "אחרת");
    const person = await contactIn(org, owner, "לקוח", dup);
    // an owner's hand credit on a contact of the duplicate company: its keys are kept as made (company:<dup>)
    await asUser(owner.id, (q) =>
      q("insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'credit_invoice', $3, 11700)", [
        org,
        person,
        `C-${++seq}`,
      ]),
    );
    // the contact later moves to another company, so its current keys no longer meet the kept company
    await asAdmin((q) => q("update public.contacts set company_id = $2 where id = $1", [person, elsewhere]));
    const total = () =>
      asAdmin(async (q) =>
        Number((await one<{ t: string }>(q, "select app.credit_recent_total($1, array['company:' || $2::text], null, null) as t", [org, keep])).t),
      );
    expect(await total()).toBe(0);
    await merge("company", keep, dup);
    expect(await total()).toBeGreaterThan(0);
    // the duplicate's own key stays beside it
    const keys = await asAdmin(async (q) =>
      (await q<{ keys: string[] }>("select keys from app.credit_scope_keys_kept where organization_id = $1", [org])).rows.map((r) => r.keys),
    );
    expect(keys.some((k) => k.includes(`company:${dup}`) && k.includes(`company:${keep}`))).toBe(true);
  });

  it("another business's requests are never touched", async () => {
    const theirs = await contactIn(otherOrg, outsider, "זר");
    const foreign = await request(otherOrg, outsider.id, { amount: 8000, contact: theirs, status: "approved" });
    const fpBefore = (await row(foreign)).fingerprint;
    const keep = await contactIn(org, owner, "א");
    const dup = await contactIn(org, owner, "ב");
    await merge("contact", keep, dup);
    const f = await row(foreign);
    expect(f.credit_contact_id).toBe(theirs);
    expect(f.status).toBe("approved");
    expect(f.fingerprint).toBe(fpBefore);
  });

  it("the merge entry alone, naming a duplicate of another business, moves nothing", async () => {
    const theirs = await contactIn(otherOrg, outsider, "זר2");
    const foreign = await request(otherOrg, outsider.id, { amount: 9000, contact: theirs });
    const mine = await contactIn(org, owner, "שלי");
    await asAdmin((q) =>
      q("insert into public.activities (organization_id, type, body, metadata, contact_id) values ($1, 'system', 'x', $2, $3)", [
        org,
        JSON.stringify({ merged_id: theirs }),
        mine,
      ]),
    );
    expect((await row(foreign)).credit_contact_id).toBe(theirs);
  });
  it("a pending request moved by the merge is decided as approved, not voided as changed", async () => {
    const keep = await contactIn(org, owner, "ממתין שמור");
    const dup = await contactIn(org, owner, "ממתין כפול");
    const asked = await askCredit(null, dup, 2500);
    expect(asked.status).toBe("pending");
    await merge("contact", keep, dup);
    expect((await decide(asked.id)).status).toBe("approved");
    const r = await row(asked.id);
    expect(r.status).toBe("approved");
    expect(r.credit_contact_id).toBe(keep);
  });

  it("a moved approval of a credit of an original is spent by the credit on the kept contact", async () => {
    const keep = await contactIn(org, owner, "מסמך שמור");
    const dup = await contactIn(org, owner, "מסמך כפול");
    const original = await originalOn(dup);
    const asked = await askCredit(original, null, 10000);
    expect(asked.status).toBe("pending");
    expect((await decide(asked.id)).status).toBe("approved");
    await merge("contact", keep, dup);
    expect((await row(asked.id)).status).toBe("approved");
    const credit = await asUser(member.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, original_document_id) values ($1, $2, 'credit_invoice', $3, 10000, $4) returning id",
          [org, keep, `C-${++seq}`, original],
        )
      ).id,
    );
    const r = await row(asked.id);
    expect(r.used_at).not.toBeNull();
    expect(r.used_document_id).toBe(credit);
  });

  it("a contact merge widens the duplicate's credits' kept keys with the kept contact", async () => {
    const keep = await contactIn(org, owner, "מפתח שמור");
    const dup = await contactIn(org, owner, "מפתח כפול");
    const credit = await asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'credit_invoice', $3, 11700) returning id",
          [org, dup, `C-${++seq}`],
        )
      ).id,
    );
    await merge("contact", keep, dup);
    const keys = await asAdmin(async (q) =>
      (await one<{ keys: string[] }>(q, "select keys from app.credit_scope_keys_kept where organization_id = $1 and document_id = $2", [org, credit])).keys,
    );
    expect(keys).toContain(`contact:${dup}`);
    expect(keys).toContain(`contact:${keep}`);
  });

  it("a request with no requester (the person left) moves too; its approval is voided with no notice", async () => {
    const keep = await contactIn(org, owner, "בלי מבקש שמור");
    const dup = await contactIn(org, owner, "בלי מבקש כפול");
    const approved = await request(org, null, { amount: 1100, contact: dup, status: "approved" });
    const pending = await request(org, null, { amount: 1200, contact: dup });
    await merge("contact", keep, dup);
    const a = await row(approved);
    expect(a.status).toBe("voided");
    expect(a.decided_by).toBe(owner.id);
    expect(a.credit_contact_id).toBe(keep);
    const p = await row(pending);
    expect(p.status).toBe("pending");
    expect(p.credit_contact_id).toBe(keep);
    const n = await asAdmin(async (q) =>
      Number((await one<{ n: string }>(q, "select count(*) as n from public.notifications where entity_id = any ($1::uuid[])", [[approved, pending]])).n),
    );
    expect(n).toBe(0);
  });

  it("erasing the duplicate after the merge reaches the requests moved from it", async () => {
    const keep = await contactIn(org, owner, "מחיקה שמור");
    const dup = await contactIn(org, owner, "מחיקה כפול");
    const moved = await request(org, member.id, { amount: 1300, contact: dup, note: "בקשה של הכפול" });
    const untouched = await request(org, member.id, { amount: 1400, contact: keep, note: "בקשה של השמור" });
    await merge("contact", keep, dup);
    const entries = () =>
      asAdmin(async (q) =>
        (await q<{ changes: Row }>("select changes from public.audit_log where organization_id = $1 and entity_type = 'approval_requests' and entity_id = $2", [org, moved]))
          .rows.map((r) => r.changes),
      );
    // the merge's update entry names the duplicate's id
    expect((await entries()).some((c) => JSON.stringify(c).includes(dup))).toBe(true);
    await asUser(owner.id, (q) => q("select public.audit_erase_record($1, 'contacts', $2)", [org, dup]));
    expect((await row(moved)).note).toBeNull();
    const after = await entries();
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((c) => JSON.stringify(c) === JSON.stringify({ erased: true }))).toBe(true);
    expect((await row(untouched)).note).toBe("בקשה של השמור");
  });
});
