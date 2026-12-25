import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, insertLead } from "./helpers";

afterAll(closePool);

type U = { id: string };
type Channel = { kind: string; label: string; value: string };

/**
 * Backlog 15 (CON-01 follow-up, migration 021639): in a contact merge, a pick of the duplicate's primary phone or email
 * keeps the kept contact's old primary value as a further phone / email (app.merge_keep_old_primary, handed the row
 * before the picks). A value the kept contact already has is not repeated; the new row is audited as extra_phone /
 * extra_email with the merging person; a lead merge writes the kept lead's old phone / email as one `system` timeline entry instead (owner (885) ב), which a
 * person never touches and a privacy erasure empties.
 */
describe("merge: the kept contact's old primary phone and email are kept (backlog 15)", () => {
  let owner: U, rep: U;
  let org: string;

  const contact = (fields: Record<string, string | null>) =>
    asUser(rep.id, async (q) => {
      const cols = Object.keys(fields);
      const r = await q<{ id: string }>(
        `insert into public.contacts (organization_id, ${cols.join(", ")}) values ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")}) returning id`,
        [org, ...cols.map((c) => fields[c])],
      );
      return r.rows[0].id;
    });
  const merge = (type: string, keep: string, dup: string, picks: Record<string, string>) =>
    asUser(owner.id, (q) => q("select public.merge_records($1, $2, $3, $4, $5)", [org, type, keep, dup, JSON.stringify(picks)]));
  const channels = (id: string) =>
    asAdmin(async (q) =>
      (
        await q<Channel>(
          "select kind, label, value from public.contact_channels where contact_id = $1 order by kind, position, value",
          [id],
        )
      ).rows,
    );
  const primary = (id: string) =>
    asAdmin(async (q) =>
      (await q<{ phone: string | null; email: string | null; phone_type: string | null }>(
        "select phone, email, phone_type from public.contacts where id = $1",
        [id],
      )).rows[0],
    );

  beforeAll(async () => {
    owner = await createUser("mkop-owner");
    org = await createOrg(owner.id, "עסק מיזוג ערוצים");
    rep = await addMember(org, owner.id, "member", "mkop-rep");
  });

  it("a picked phone keeps the old one as a further phone, with its type, audited by the merger", async () => {
    const keep = await contact({ first_name: "נשאר", phone: "052-1110001", phone_type: "work" });
    const dup = await contact({ first_name: "כפול", phone: "052-1110002", phone_type: "mobile" });
    await merge("contact", keep, dup, { phone: "merge", phone_type: "merge" });

    expect(await primary(keep)).toMatchObject({ phone: "052-1110002", phone_type: "mobile" });
    expect(await channels(keep)).toEqual([{ kind: "phone", label: "work", value: "052-1110001" }]);

    const audit = await asAdmin(async (q) =>
      (
        await q<{ actor: string; c: Record<string, { old: string | null; new: string }> }>(
          "select actor_id as actor, changes as c from public.audit_log where entity_type = 'contacts' and entity_id = $1 and changes ? 'extra_phone'",
          [keep],
        )
      ).rows,
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].actor).toBe(owner.id);
    expect(audit[0].c.extra_phone.new).toContain("052-1110001");
  });

  it("a picked email keeps the old one as a further email (lower case, its type)", async () => {
    const keep = await contact({ first_name: "נשאר", email: "Old@Example.com", email_type: "home" });
    const dup = await contact({ first_name: "כפול", email: "new@example.com" });
    await merge("contact", keep, dup, { email: "merge", email_type: "merge" });

    expect((await primary(keep)).email).toBe("new@example.com");
    expect(await channels(keep)).toEqual([{ kind: "email", label: "home", value: "old@example.com" }]);
    const n = await asAdmin(async (q) =>
      (await q<{ n: number }>(
        "select count(*)::int as n from public.audit_log where entity_type = 'contacts' and entity_id = $1 and changes ? 'extra_email'",
        [keep],
      )).rows[0].n,
    );
    expect(n).toBe(1);
  });

  it("both picked together keep both, and the duplicate's further copy of the old value is not repeated", async () => {
    const keep = await contact({ first_name: "נשאר", phone: "052-2220001", email: "a@example.com" });
    const dup = await contact({ first_name: "כפול", phone: "052-2220002", email: "b@example.com" });
    // the duplicate already holds the kept contact's old phone as a further one
    await asUser(rep.id, (q) =>
      q("insert into public.contact_channels (organization_id, contact_id, kind, label, value) values ($1, $2, 'phone', 'home', '0522220001')", [org, dup]),
    );
    await merge("contact", keep, dup, { phone: "merge", email: "merge" });

    expect(await primary(keep)).toMatchObject({ phone: "052-2220002", email: "b@example.com" });
    const list = await channels(keep);
    expect(list.filter((c) => c.kind === "phone")).toEqual([{ kind: "phone", label: "other", value: "052-2220001" }]);
    expect(list.filter((c) => c.kind === "email")).toEqual([{ kind: "email", label: "other", value: "a@example.com" }]);
  });

  it("a value the kept contact already has as a further one is not added twice", async () => {
    const keep = await contact({ first_name: "נשאר", phone: "052-3330001" });
    const dup = await contact({ first_name: "כפול", phone: "052-3330002" });
    // an older path left the primary also as a further one (CON-01 allows it after a merge pick)
    await asAdmin((q) =>
      q("insert into public.contact_channels (organization_id, contact_id, kind, label, value) values ($1, $2, 'phone', 'mobile', '+972523330001')", [org, keep]),
    );
    await merge("contact", keep, dup, { phone: "merge" });
    expect(await channels(keep)).toEqual([{ kind: "phone", label: "mobile", value: "+972523330001" }]);
  });

  it("no pick, the same value picked, or an empty old value adds nothing new", async () => {
    // no pick: the duplicate's primary is added as before (0109), nothing of the kept contact's
    const a = await contact({ first_name: "נשאר", phone: "052-4440001" });
    const b = await contact({ first_name: "כפול", phone: "052-4440002" });
    await merge("contact", a, b, {});
    expect(await channels(a)).toEqual([{ kind: "phone", label: "other", value: "052-4440002" }]);

    // the same number written another way
    const c = await contact({ first_name: "נשאר", phone: "052-4440003" });
    const d = await contact({ first_name: "כפול", phone: "+972524440003" });
    await merge("contact", c, d, { phone: "merge" });
    expect(await channels(c)).toEqual([]);

    // the kept contact had no email: the picked one is simply its primary
    const e = await contact({ first_name: "נשאר" });
    const f = await contact({ first_name: "כפול", email: "f@example.com" });
    await merge("contact", e, f, { email: "merge" });
    expect((await primary(e)).email).toBe("f@example.com");
    expect(await channels(e)).toEqual([]);
  });

  const oldPrimaryEntries = (lead: string) =>
    asAdmin(async (q) =>
      (
        await q<{ id: string; body: string; created_by: string | null; metadata: Record<string, unknown> }>(
          "select id, body, created_by, metadata from public.activities where lead_id = $1 and type = 'system' and metadata ->> 'kind' = 'merge_old_primary'",
          [lead],
        )
      ).rows,
    );

  it("a lead merge replaces the picked phone and email, and writes the old ones on the kept lead's timeline (owner 885 ב)", async () => {
    const keep = await insertLead(rep.id, org, { full_name: "נשאר", phone: "052-5550001", email: "LK@example.com" });
    const dup = await insertLead(rep.id, org, { full_name: "כפול", phone: "052-5550002", email: "ld@example.com" });
    await merge("lead", keep, dup, { phone: "merge", email: "merge" });
    const row = await asAdmin(async (q) =>
      (await q<{ phone: string; email: string }>("select phone, email from public.leads where id = $1", [keep])).rows[0],
    );
    expect(row).toEqual({ phone: "052-5550002", email: "ld@example.com" });
    const entries = await oldPrimaryEntries(keep);
    expect(entries).toHaveLength(1);
    expect(entries[0].body).toBe("טלפון קודם: 052-5550001 / אימייל קודם: lk@example.com");
    expect(entries[0].created_by).toBeNull();
    expect(entries[0].metadata).toEqual({ kind: "merge_old_primary", lead_id: keep, from_lead_id: dup, fields: ["phone", "email"] });
    // leads have no further phones or emails
    const n = await asAdmin(async (q) =>
      (await q<{ n: number }>("select count(*)::int as n from public.contact_channels where organization_id = $1 and contact_id = $2", [org, keep])).rows[0].n,
    );
    expect(n).toBe(0);
  });

  it("a lead merge without a pick, or picking the same number, writes nothing; only the changed part is named", async () => {
    const a = await insertLead(rep.id, org, { full_name: "א", phone: "052-6660001", email: "a6@example.com" });
    const b = await insertLead(rep.id, org, { full_name: "ב", phone: "052-6660002", email: "b6@example.com" });
    await merge("lead", a, b, {});
    expect(await oldPrimaryEntries(a)).toEqual([]);

    const c = await insertLead(rep.id, org, { full_name: "ג", phone: "052-6660003", email: "c6@example.com" });
    const d = await insertLead(rep.id, org, { full_name: "ד", phone: "+972526660003", email: "d6@example.com" });
    await merge("lead", c, d, { phone: "merge", email: "merge" });
    const entries = await oldPrimaryEntries(c);
    expect(entries.map((e) => e.body)).toEqual(["אימייל קודם: c6@example.com"]);

    // the kept lead had no phone: nothing old to keep
    const e = await insertLead(rep.id, org, { full_name: "ה" });
    const f = await insertLead(rep.id, org, { full_name: "ו", phone: "052-6660004" });
    await merge("lead", e, f, { phone: "merge" });
    expect(await oldPrimaryEntries(e)).toEqual([]);
  });

  it("a person never writes, changes or removes the entry; it is not activity for automations", async () => {
    const keep = await insertLead(rep.id, org, { full_name: "נשאר", phone: "052-7770001" });
    const dup = await insertLead(rep.id, org, { full_name: "כפול", phone: "052-7770002" });
    await merge("lead", keep, dup, { phone: "merge" });
    const [entry] = await oldPrimaryEntries(keep);
    const errorOf = async (p: Promise<unknown>) => {
      try {
        await p;
        return null;
      } catch (err) {
        return err as { code?: string; hint?: string };
      }
    };
    // the guard answers the owner directly (owners may change and delete timeline entries)
    const upd = await errorOf(asUser(owner.id, (q) => q("update public.activities set body = 'x' where id = $1", [entry.id])));
    const del = await errorOf(asUser(owner.id, (q) => q("delete from public.activities where id = $1", [entry.id])));
    const ins = await errorOf(
      asUser(owner.id, (q) =>
        q("insert into public.activities (organization_id, type, body, metadata, lead_id) values ($1, 'note', 'x', $2, $3)", [
          org,
          JSON.stringify({ kind: "merge_old_primary" }),
          keep,
        ]),
      ),
    );
    for (const e of [upd, del, ins]) {
      expect(e?.code).toBe("42501");
      expect(e?.hint).toBe("activity:merge_old_primary");
    }
    expect((await oldPrimaryEntries(keep)).map((e) => e.body)).toEqual(["טלפון קודם: 052-7770001"]);
    // the three activity rules skip the kind
    const skips = await asAdmin(async (q) =>
      (
        await q<{ n: number }>(
          "select count(*)::int as n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'app' and p.proname in ('scheduled_no_activity', 'automation_run_facts', 'automation_event_still_holds') and p.prosrc like '%merge_old_primary%'",
        )
      ).rows[0].n,
    );
    expect(skips).toBe(3);
  });

  it("a privacy erasure of the lead empties the old values, also on an entry a later merge moved", async () => {
    const first = await insertLead(rep.id, org, { full_name: "ראשון", phone: "052-8880001", email: "first8@example.com" });
    const dup = await insertLead(rep.id, org, { full_name: "כפול", phone: "052-8880002" });
    await merge("lead", first, dup, { phone: "merge" });
    // the kept lead is itself merged into a third lead: the entry moves there
    const third = await insertLead(rep.id, org, { full_name: "שלישי" });
    await merge("lead", third, first, {});
    const [moved] = await oldPrimaryEntries(third);
    expect(moved.body).toBe("טלפון קודם: 052-8880001");

    await asUser(owner.id, (q) => q("select public.audit_erase_record($1, 'leads', $2)", [org, first]));
    const [after] = await oldPrimaryEntries(third);
    expect(after.body).toBe("פרטי קשר קודמים נמחקו (מחיקת פרטיות)");
    expect(after.metadata.fields).toBeUndefined();
    expect(after.metadata.erased).toBe(true);
    const left = await asAdmin(async (q) =>
      (await q<{ t: string | null }>("select string_agg(changes::text, ' ') as t from public.audit_log where entity_type = 'activities' and entity_id = $1", [after.id])).rows[0].t,
    );
    expect(left ?? "").not.toContain("052-8880001");
  });

  it("the helper is not callable by clients", async () => {
    const grants = await asAdmin(async (q) =>
      (
        await q<{ r: string }>(
          "select grantee as r from information_schema.routine_privileges where routine_schema = 'app' and routine_name = 'merge_keep_old_primary'",
        )
      ).rows.map((x) => x.r),
    );
    expect(grants).not.toContain("authenticated");
    expect(grants).not.toContain("anon");
    expect(grants).not.toContain("service_role");
  });
});
