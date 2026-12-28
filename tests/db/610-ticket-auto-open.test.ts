import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type R = Record<string, unknown>;
type Ticket = { id: string; subject: string; description: string | null; contact_id: string | null; lead_id: string | null; channel: string; opened_via: string; owner_id: string | null; team_id: string | null };

/**
 * TKT-02 (owner's answer (1026) ב, migration ticket_auto_open): a web form marked "opens a support ticket" and a shared inbox
 * marked "opens support tickets" open one on the record intake answered, through the existing service_role paths
 * (public.intake_submit and public.email_inbound); no new service-key function. An unproven sender's text never reaches an
 * existing record ((996) א): its ticket gets a fixed text. Caps per record and business; the tickets key.
 */
describe("tickets opened by a web form or a shared inbox (TKT-02, owner (1026) ב)", () => {
  let owner: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let seq = (process.pid % 100000) * 1000 + 300;
  const next = () => (seq += 1);
  const mid = () => `<tk${next()}@mail.example>`;

  const setFeatures = (o: string, f: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [o, JSON.stringify(f)]));
  let phone = 5000000 + (process.pid % 1000) * 1000;
  /** A web form's inquiry: a name and a phone of its own unless given (the default form asks both). */
  const submit = (token: string, payload: R) =>
    asService(async (q) =>
      (await q<{ r: R }>("select public.intake_submit($1, 'form', $2, null, null, false) as r", [token, JSON.stringify({ full_name: "פונה", phone: `05${(phone += 1)}`, ...payload })])).rows[0].r);
  const inbound = (local: string, email: R, aligned: boolean | null = true) =>
    asService(async (q) => (await q<{ r: R }>("select public.email_inbound('fake', $1, $2, $3) as r", [local, JSON.stringify(email), aligned])).rows[0].r);
  const ticketsOf = (field: "lead_id" | "contact_id", id: string) =>
    asAdmin(async (q) =>
      (await q<Ticket>(`select id, subject, description, contact_id, lead_id, channel, opened_via, owner_id, team_id from public.tickets where ${field} = $1 order by created_at, number`, [id])).rows,
    );
  const makeForm = async (o: string, u: U, name: string) =>
    asUser(u.id, async (q) => (await q<{ id: string; token: string }>("insert into public.forms (organization_id, name) values ($1, $2) returning id, token", [o, name])).rows[0]);

  beforeAll(async () => {
    owner = await createUser("tk-owner");
    org = await createOrg(owner.id, "עסק הפניות");
    member = await addMember(org, owner.id, "member", "tk-member");
    viewer = await addMember(org, owner.id, "viewer", "tk-viewer");
    outsider = await createUser("tk-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await setFeatures(org, { tickets: true, shared_inbox: true });
  });

  it("marking a web form needs the key and a web form; unmarking never does; a viewer or an outsider cannot", async () => {
    const form = await makeForm(org, owner, "תמיכה");
    await setFeatures(org, { tickets: false });
    expect((await pgError(asUser(owner.id, (q) => q("update public.forms set opens_ticket = true where id = $1", [form.id])))).hint).toBe("feature:tickets");
    await setFeatures(org, { tickets: true });
    await asUser(owner.id, (q) => q("update public.forms set opens_ticket = true where id = $1", [form.id]));
    // a business that lost the key may still unmark it
    await setFeatures(org, { tickets: false });
    await asUser(owner.id, (q) => q("update public.forms set opens_ticket = false where id = $1", [form.id]));
    await setFeatures(org, { tickets: true });
    // only a web form
    const widget = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.forms where organization_id = $1 and kind <> 'form' limit 1", [org])).rows[0]);
    if (widget) {
      expect((await pgError(asUser(owner.id, (q) => q("update public.forms set opens_ticket = true where id = $1", [widget.id])))).hint).toBe("form:opens_ticket");
    }
    // a viewer changes no form (RLS), an outsider learns nothing
    expect(await asUser(viewer.id, async (q) => (await q("update public.forms set opens_ticket = true where id = $1", [form.id])).rowCount)).toBe(0);
    expect(await asUser(outsider.id, async (q) => (await q("update public.forms set opens_ticket = true where id = $1", [form.id])).rowCount)).toBe(0);
    // the server's paths only: lead_id and opened_via have no client grant
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.tickets (organization_id, subject, lead_id) values ($1, 'x', null)", [org])))).code).toBe("42501");
  });

  it("a marked form's inquiry opens a ticket on the new lead (subject the form, text the message); an unmarked one never", async () => {
    const plain = await makeForm(org, owner, "יצירת קשר");
    const support = await makeForm(org, owner, "תמיכה טכנית");
    await asUser(owner.id, (q) => q("update public.forms set opens_ticket = true where id = $1", [support.id]));
    const a = await submit(plain.token, { full_name: "רון", email: "ron@cust.example", message: "רק שאלה" });
    expect(a.status).toBe("accepted");
    expect(await ticketsOf("lead_id", a.lead_id as string)).toEqual([]);
    const b = await submit(support.token, { full_name: "גל", email: "gal@cust.example", message: "המדפסת לא עובדת" });
    expect(b.status).toBe("accepted");
    const [t] = await ticketsOf("lead_id", b.lead_id as string);
    expect(t).toMatchObject({ subject: "תמיכה טכנית", description: "המדפסת לא עובדת", contact_id: null, channel: "web", opened_via: "form" });
    // the inquiry itself is kept as before
    expect(await asAdmin((q) => count(q, "select 1 from public.form_submissions where lead_id = $1", [b.lead_id]))).toBe(1);
  });

  it("a repeat inquiry of a contact opens it on the contact; the record's owner owns it while active and not a viewer", async () => {
    const support = await makeForm(org, owner, "תמיכה ללקוחות");
    await asUser(owner.id, (q) => q("update public.forms set opens_ticket = true where id = $1", [support.id]));
    const contact = await asUser(member.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, email, owner_id) values ($1, 'מיה', 'mia@cust.example', $2) returning id", [org, member.id])).rows[0].id,
    );
    await asAdmin((q) => q("update public.org_modules set leads_enabled = false where organization_id = $1", [org]).then(() =>
      q("insert into public.org_modules (organization_id, leads_enabled) values ($1, false) on conflict (organization_id) do update set leads_enabled = false", [org])));
    // review (LOW): the record's team goes with its owner
    const team = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'צוות שירות') returning id", [org])).rows[0].id);
    await asAdmin((q) => q("update public.contacts set team_id = $2 where id = $1", [contact, team]));
    const r = await submit(support.token, { full_name: "מיה", email: "mia@cust.example", message: "בעיה בחשבון" });
    expect(r.contact_id).toBe(contact);
    const [t] = await ticketsOf("contact_id", contact);
    expect(t).toMatchObject({ description: "בעיה בחשבון", lead_id: null, owner_id: member.id, team_id: team, opened_via: "form" });
    await asAdmin((q) => q("update public.org_modules set leads_enabled = true where organization_id = $1", [org]));
  });

  it("caps: 3 a record and 200 a business in 24 hours (lowered per transaction in the test); over a cap the inquiry is kept, no ticket", async () => {
    const support = await makeForm(org, owner, "תמיכה מוגבלת");
    await asUser(owner.id, (q) => q("update public.forms set opens_ticket = true where id = $1", [support.id]));
    let lead = "";
    for (let i = 0; i < 4; i += 1) {
      const r = await submit(support.token, { full_name: "חוזר", phone: "0521111111", email: "again@cust.example", message: `פעם ${i}` });
      lead = (r.lead_id as string) ?? lead;
    }
    expect((await ticketsOf("lead_id", lead)).length).toBe(3);
    expect(await asAdmin((q) => count(q, "select 1 from public.activities where lead_id = $1 and type = 'inquiry'", [lead]))).toBe(3);
    // the business cap
    const capped = await asService(async (q) => {
      await q("begin");
      await q("set local app.ticket_auto_business_max = '0'");
      const res = (await q<{ r: R }>("select public.intake_submit($1, 'form', $2, null, null, false) as r", [support.token, JSON.stringify({ full_name: "תקרה", phone: "0522222222", email: "cap@cust.example", message: "x" })])).rows[0].r;
      const n = (await q<{ n: number }>("select count(*)::int n from public.tickets where lead_id = $1", [res.lead_id])).rows[0].n;
      await q("rollback");
      return n;
    });
    expect(capped).toBe(0);
  });

  it("without the key, or in a business that cannot write, nothing is opened and the inquiry is kept", async () => {
    const support = await makeForm(org, owner, "תמיכה בלי מפתח");
    await asUser(owner.id, (q) => q("update public.forms set opens_ticket = true where id = $1", [support.id]));
    await setFeatures(org, { tickets: false });
    const r = await submit(support.token, { email: "nokey@cust.example", message: "x" });
    expect(r.status).toBe("accepted");
    expect(await ticketsOf("lead_id", r.lead_id as string)).toEqual([]);
    await setFeatures(org, { tickets: true });
  });

  it("a shared inbox: owners and admins mark it (the key to switch on); a proven or new sender's email opens a ticket with its text", async () => {
    const made = await asUser(owner.id, async (q) => (await q<{ r: { items: { id: string; local_part: string; opens_tickets: boolean }[]; tickets_in_plan: boolean } }>("select public.shared_inbox_save($1, null, 'שירות', 'none', null) as r", [org])).rows[0].r);
    const inbox = made.items[made.items.length - 1];
    expect(inbox.opens_tickets).toBe(false);
    expect(made.tickets_in_plan).toBe(true);
    expect((await pgError(asUser(member.id, (q) => q("select public.shared_inbox_tickets_set($1, $2, true)", [org, inbox.id])))).code).toBe("42501");
    await setFeatures(org, { tickets: false });
    expect((await pgError(asUser(owner.id, (q) => q("select public.shared_inbox_tickets_set($1, $2, true)", [org, inbox.id])))).hint).toBe("feature:tickets");
    await setFeatures(org, { tickets: true });
    const on = await asUser(owner.id, async (q) => (await q<{ r: { items: { id: string; opens_tickets: boolean }[] } }>("select public.shared_inbox_tickets_set($1, $2, true) as r", [org, inbox.id])).rows[0].r);
    expect(on.items.find((i) => i.id === inbox.id)?.opens_tickets).toBe(true);
    const audit = await asAdmin(async (q) => (await q<{ changes: R }>("select changes from public.audit_log where organization_id = $1 and action = 'shared_inbox' and changes ->> 'action' = 'tickets_on'", [org])).rows);
    expect(audit.length).toBe(1);
    expect(JSON.stringify(audit)).not.toContain("inbox-");

    // a new sender (unproven): a new lead, its ticket with the email's subject and text
    expect(await inbound(inbox.local_part, { id: mid(), from: { address: "new@cust.example" }, subject: "החשבונית שגויה", text: "נא לתקן" }, false)).toEqual({ status: "stored" });
    const lead = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and email = 'new@cust.example'", [org])).rows[0].id);
    const [t] = await ticketsOf("lead_id", lead);
    expect(t).toMatchObject({ subject: "החשבונית שגויה", description: "נא לתקן", channel: "email", opened_via: "email" });

    // the same existing lead, a proven sender: its text
    expect(await inbound(inbox.local_part, { id: mid(), from: { address: "new@cust.example" }, subject: "עוד", text: "שוב" })).toEqual({ status: "stored" });
    expect((await ticketsOf("lead_id", lead)).map((x) => x.description)).toEqual(["נא לתקן", "שוב"]);

    // (996) א: an unproven sender to an existing record: a fixed text, never the sender's
    expect(await inbound(inbox.local_part, { id: mid(), from: { address: "new@cust.example" }, subject: "זיוף", text: "טקסט זדוני" }, false)).toEqual({ status: "stored" });
    const all = await ticketsOf("lead_id", lead);
    expect(all.length).toBe(3);
    expect(all[2].subject).toBe("פנייה לתיבה שירות");
    expect(all[2].description).toBe("התקבל אימייל משולח שלא אומת. תוכן האימייל לא נשמר ברשומה.");
    expect(JSON.stringify(all)).not.toContain("זדוני");
    expect(JSON.stringify(all)).not.toContain("זיוף");

    // review (LOW): an empty email kept on its record (here a new sender's new lead) is not "unproven": the inbox's subject and
    // no description, never the fixed unproven text
    expect(await inbound(inbox.local_part, { id: mid(), from: { address: "empty@cust.example" } }, false)).toEqual({ status: "stored" });
    const emptyLead = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and email = 'empty@cust.example'", [org])).rows[0].id);
    const [empty] = await ticketsOf("lead_id", emptyLead);
    expect(empty).toMatchObject({ subject: "פנייה לתיבה שירות", description: null });

    // an unmarked inbox opens none
    await asUser(owner.id, (q) => q("select public.shared_inbox_tickets_set($1, $2, false)", [org, inbox.id]));
    expect(await inbound(inbox.local_part, { id: mid(), from: { address: "other@cust.example" }, text: "x" })).toEqual({ status: "stored" });
    const other = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and email = 'other@cust.example'", [org])).rows[0].id);
    expect(await ticketsOf("lead_id", other)).toEqual([]);
  });

  it("reading a ticket on a lead needs the lead; a conversion moves it to the contact; a merge to the kept lead; an erasure empties it", async () => {
    const support = await makeForm(org, owner, "תמיכה סופית");
    await asUser(owner.id, (q) => q("update public.forms set opens_ticket = true where id = $1", [support.id]));
    const r = await submit(support.token, { full_name: "שי", email: "shai@cust.example", message: "תקלה" });
    const lead = r.lead_id as string;
    const [t] = await ticketsOf("lead_id", lead);
    // as 574's customer rule: a ticket the member created and someone else owns, on a lead the member does not read
    await asAdmin((q) => q("update public.leads set owner_id = $2 where id = $1", [lead, owner.id]));
    await asAdmin(async (q) => {
      // the row as a person would have made it (created_by is kept by the touch trigger)
      await q("set local session_replication_role = replica");
      await q("update public.tickets set owner_id = $2, created_by = $3, team_id = null where id = $1", [t.id, owner.id, member.id]);
    });
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    const sees = () => asUser(member.id, (q) => count(q, "select 1 from public.tickets where id = $1", [t.id]));
    expect(await sees()).toBe(0);
    await asAdmin((q) => q("update public.leads set owner_id = $2 where id = $1", [lead, member.id]));
    expect(await sees()).toBe(1);
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));

    // a merge: the duplicate's ticket goes to the kept lead
    const dup = (await submit(support.token, { full_name: "שי כפול", email: "shai2@cust.example", message: "כפול" })).lead_id as string;
    const [dt] = await ticketsOf("lead_id", dup);
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, '{}'::jsonb)", [org, lead, dup]));
    expect(await asAdmin(async (q) => (await q<{ lead_id: string }>("select lead_id from public.tickets where id = $1", [dt.id])).rows[0].lead_id)).toBe(lead);

    // a conversion: both tickets move to the new contact
    const converted = await asUser(owner.id, async (q) => (await q<{ r: R }>("select public.convert_lead($1) as r", [lead])).rows[0].r);
    const contact = (converted.contact_id ?? converted.contactId) as string;
    expect(contact).toBeTruthy();
    expect((await ticketsOf("contact_id", contact)).length).toBe(2);
    expect(await ticketsOf("lead_id", lead)).toEqual([]);

    // an erasure of an unconverted lead empties its tickets' text
    const gone = (await submit(support.token, { full_name: "למחיקה", email: "erase@cust.example", message: "פרטים אישיים" })).lead_id as string;
    const [et] = await ticketsOf("lead_id", gone);
    expect(await asAdmin((q) => q("select app.tickets_erase($1, 'leads', $2) as n", [org, gone]))).toBeTruthy();
    const after = await asAdmin(async (q) => (await q<{ subject: string; description: string | null }>("select subject, description from public.tickets where id = $1", [et.id])).rows[0]);
    expect(after).toEqual({ subject: "פנייה (פרטי הלקוח נמחקו)", description: null });
  });

  it("review (MEDIUM): a purged lead's ticket keeps former_lead_id and is read only by owners, admins and managers; the erasure still finds it", async () => {
    const manager = await addMember(org, owner.id, "manager", "tk-manager");
    const support = await makeForm(org, owner, "תמיכה לפני מחיקה");
    await asUser(owner.id, (q) => q("update public.forms set opens_ticket = true where id = $1", [support.id]));
    const lead = (await submit(support.token, { full_name: "נמחק", email: "purge@cust.example", message: "הטקסט של הפונה" })).lead_id as string;
    const [t] = await ticketsOf("lead_id", lead);
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.tickets set owner_id = null, team_id = null, created_by = null where id = $1", [t.id]);
    });
    const sees = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.tickets where id = $1", [t.id]));
    expect(await sees(member)).toBe(1);
    // the purge (the recycle bin's last step)
    await asAdmin((q) => q("delete from public.leads where id = $1", [lead]));
    const row = await asAdmin(async (q) => (await q<{ lead_id: string | null; former_lead_id: string | null; customer_deleted_at: string | null; description: string | null }>("select lead_id, former_lead_id, customer_deleted_at, description from public.tickets where id = $1", [t.id])).rows[0]);
    expect(row.lead_id).toBeNull();
    expect(row.former_lead_id).toBe(lead);
    expect(row.customer_deleted_at).not.toBeNull();
    expect(row.description).toBe("הטקסט של הפונה");
    expect(await sees(member)).toBe(0);
    expect(await asUser(member.id, async (q) => (await q("update public.tickets set priority = 'high' where id = $1", [t.id])).rowCount)).toBe(0);
    expect(await sees(manager)).toBe(1);
    expect(await sees(owner)).toBe(1);
    expect(await asAdmin(async (q) => (await q<{ ok: boolean }>("select app.ticket_recipient_may_read($1, $2, $3) as ok", [org, t.id, member.id])).rows[0].ok)).toBe(false);
    expect(await asAdmin(async (q) => (await q<{ ok: boolean }>("select app.ticket_recipient_may_read($1, $2, $3) as ok", [org, t.id, manager.id])).rows[0].ok)).toBe(true);
    // a person cannot write former_lead_id
    await asUser(owner.id, (q) => q("update public.tickets set subject = subject where id = $1", [t.id]));
    expect(await asAdmin(async (q) => (await q<{ f: string }>("select former_lead_id as f from public.tickets where id = $1", [t.id])).rows[0].f)).toBe(lead);
    // the person's erasure after the purge
    await asAdmin((q) => q("select app.tickets_erase($1, 'leads', $2)", [org, lead]));
    const after = await asAdmin(async (q) => (await q<{ subject: string; description: string | null }>("select subject, description from public.tickets where id = $1", [t.id])).rows[0]);
    expect(after).toEqual({ subject: "פנייה (פרטי הלקוח נמחקו)", description: null });
  });

  it("no client calls the server's openers; the other business is untouched", async () => {
    for (const sql of [
      "select app.ticket_auto_open($1, 'form', null, null, 'x', 'y')",
      "select app.form_ticket_open($1, null, null, null)",
      "select app.shared_inbox_ticket_open($1, 'x', null, null, null, null, true)",
    ]) {
      expect((await pgError(asUser(owner.id, (q) => q(sql, [org])))).code).toBe("42501");
    }
    expect(await asAdmin((q) => count(q, "select 1 from public.tickets where organization_id = $1", [otherOrg]))).toBe(0);
  });
});
