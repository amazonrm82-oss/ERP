import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

/**
 * HEB-07, owner's answer (678) ב (migration _customer_locale_strict_templates.sql): a customer who prefers English never
 * gets a Hebrew message the system chose. The choosers take only an English template for such a customer (on any channel of
 * their own order); when none is found nothing is sent, and the active owners and admins get ONE `system` notice that a
 * template is missing in the customer's language, at most once a business, kind and business day, and only when the
 * language is the reason. Hebrew customers are unchanged.
 */
describe("an English customer gets only English templates (HEB-07, (678) ב)", () => {
  let owner: { id: string };
  let admin: { id: string };
  let member: { id: string };
  let org: string;
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const TITLE = "הודעה ללקוח לא נשלחה";

  const contact = (pref: string | null, email: string | null = "dana@example.test") =>
    asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.contacts (organization_id, first_name, email, preferred_locale) values ($1, 'Dana', $2, $3) returning id",
          [org, email, pref],
        )
      ).id,
    );
  const reviewPick = (c: string) =>
    asAdmin(async (q) =>
      (
        await one<{ r: string }>(
          q,
          "select app.review_request_person($1, 'deal', gen_random_uuid(), null, $2, current_date, 'Asia/Jerusalem') as r",
          [org, c],
        )
      ).r,
    );
  const notices = (user: string, like = "%") =>
    asAdmin(async (q) =>
      (
        await q<{ body: string; type: string; entity_type: string | null }>(
          "select body, type, entity_type from public.notifications where organization_id = $1 and user_id = $2 and title = $3 and body like $4",
          [org, user, TITLE, like],
        )
      ).rows,
    );
  const setActive = (locale: string, channel: string, active: boolean) =>
    asAdmin((q) =>
      q(
        "update public.message_templates set is_active = $4 where organization_id = $1 and notice_kind = 'review_request' and locale = $2 and channel = $3",
        [org, locale, channel, active],
      ),
    );
  // each case starts with no notice sent today and none in the bell
  const forgetToday = () =>
    asAdmin(async (q) => {
      await q("delete from app.message_refusal_notices where organization_id = $1 and reason like 'english_missing:%'", [org]);
      await q("delete from public.notifications where organization_id = $1 and title = $2", [org, TITLE]);
    });

  beforeAll(async () => {
    owner = await createUser("strict-owner");
    org = await createOrg(owner.id, "עסק שפה קפדני");
    admin = await createUser("strict-admin");
    member = await createUser("strict-member");
    await asAdmin(async (q) => {
      await q("insert into public.memberships (organization_id, user_id, role, status) values ($1, $2, 'admin', 'active'), ($1, $3, 'member', 'active')", [
        org,
        admin.id,
        member.id,
      ]);
      await q("select app.seed_review_request_templates($1)", [org]);
    });
    // a customer who prefers English: the English counterparts are seeded now
    await contact("en");
    const english = await asAdmin(async (q) =>
      (await q<{ channel: string }>("select channel from public.message_templates where organization_id = $1 and notice_kind = 'review_request' and locale = 'en'", [org])).rows,
    );
    expect(english.map((t) => t.channel).sort()).toEqual(["email", "sms"]);
  });

  it("the rule: an English customer counts only English templates; anyone else never an English one", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ ok: boolean }>(
            `select app.template_locale_ok(t, c) as ok
               from (values ('he', null), ('he', 'en'), ('en', 'en'), ('en', 'he'), ('en', null), ('ar', 'ar'), (null, 'en'), (null, null)) v(t, c)`,
          )
        ).rows,
    );
    expect(rows.map((r) => r.ok)).toEqual([true, false, true, false, false, true, false, true]);
  });

  it("an English customer with no English template gets nothing, and the owners and admins are told once a day", async () => {
    await forgetToday();
    await setActive("en", "email", false);
    try {
      const en = await contact("en");
      expect(await reviewPick(en)).toBe("no_template");
      const owners = await notices(owner.id, "%בקשה לביקורת%");
      expect(owners).toHaveLength(1);
      expect(owners[0]).toMatchObject({ type: "system", entity_type: "message_template" });
      expect(owners[0].body).toContain("אנגלית");
      expect(await notices(admin.id, "%בקשה לביקורת%")).toHaveLength(1);
      // not to a member
      expect(await notices(member.id)).toHaveLength(0);
      // a second customer the same day: no second notice
      expect(await reviewPick(await contact("en"))).toBe("no_template");
      expect(await notices(owner.id, "%בקשה לביקורת%")).toHaveLength(1);
    } finally {
      await setActive("en", "email", true);
    }
  });

  it("a Hebrew customer is unchanged: the Hebrew template is chosen, and nobody is told", async () => {
    await forgetToday();
    await setActive("en", "email", false);
    try {
      const he = await contact(null);
      // the Hebrew template was found; without a recorded grant the outcome is no_consent, as before
      expect(await reviewPick(he)).toBe("no_consent");
      const ar = await contact("ar");
      expect(await reviewPick(ar)).toBe("no_consent");
      expect(await notices(owner.id, "%בקשה לביקורת%")).toHaveLength(0);
    } finally {
      await setActive("en", "email", true);
    }
  });

  it("with an English template the English customer gets it, and nobody is told", async () => {
    await forgetToday();
    const en = await contact("en");
    expect(await reviewPick(en)).toBe("no_consent");
    const chosen = await asAdmin(async (q) =>
      one<{ l: string }>(
        q,
        `select t.locale as l from public.message_templates t
          where t.organization_id = $1 and t.notice_kind = 'review_request' and t.channel = 'email' and t.is_active
            and app.template_locale_ok(t.locale, 'en')`,
        [org],
      ),
    );
    expect(chosen.l).toBe("en");
    expect(await notices(owner.id, "%בקשה לביקורת%")).toHaveLength(0);
  });

  it("an English customer who cannot be reached is not a language case: nobody is told", async () => {
    await forgetToday();
    await setActive("en", "email", false);
    try {
      expect(await reviewPick(await contact("en", null))).toBe("no_address");
      // an outcome row that says no_template for a customer with no address is not a language gap either
      const noAddress = await contact("en", null);
      await asAdmin((q) =>
        q("insert into app.review_requests (organization_id, source_kind, source_id, contact_id, outcome) values ($1, 'deal', gen_random_uuid(), $2, 'no_template')", [
          org,
          noAddress,
        ]),
      );
      expect(await notices(owner.id, "%בקשה לביקורת%")).toHaveLength(0);
    } finally {
      await setActive("en", "email", true);
    }
  });

  it("every chooser's outcome row tells, and only on no_template", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ t: string; def: string }>(
          `select c.relname as t, pg_get_triggerdef(g.oid) as def from pg_trigger g join pg_class c on c.oid = g.tgrelid
             join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'app' and g.tgname = c.relname || '_english' order by 1`,
        )
      ).rows,
    );
    expect(rows.map((r) => r.t)).toEqual([
      // CAL-16 (owner (960) ב): the unpaid deposit's reminder
      "booking_deposit_holds",
      "collection_reminders_sent",
      // CAP-07 double opt-in: the confirmation of an awaiting consent
      "consent_confirmations",
      "document_messages",
      "instant_replies",
      "meeting_customer_messages",
      "punch_card_customer_notices",
      "quote_reminders",
      // SUB-08, owner (789) ב: the card-update notice after a failed automatic charge
      "recurring_card_update_messages",
      "review_requests",
      "signature_customer_reminders",
    ]);
    for (const r of rows) {
      if (r.t === "punch_card_customer_notices") expect(r.def).toContain("done_at IS NOT NULL");
      else expect(r.def, r.t).toContain("'no_template'::text");
    }
  });

  it("the helpers are the server's only", async () => {
    expect((await pgError(asUser(owner.id, (q) => q("select app.english_template_missing($1, 'review_request')", [org])))).code).toBe("42501");
    const grants = await asAdmin(async (q) =>
      (
        await q<{ f: string; r: string }>(
          `select f, r from unnest(array['app.english_template_missing(uuid,text)', 'app.english_template_gap(uuid,text[],text[],boolean,uuid,uuid,uuid,boolean,text)',
                                         'app.english_template_tell(uuid,text[],text,text[],boolean,uuid,uuid,uuid,boolean,text)']) f,
                          unnest(array['anon', 'authenticated', 'service_role']) r
            where has_function_privilege(r, f, 'execute')`,
        )
      ).rows,
    );
    expect(grants).toEqual([]);
  });

  it("a notice row another job holds is skipped, never waited for (review 6)", async () => {
    await forgetToday();
    const { Client } = await import("pg");
    const { TEST_DB_URL } = await import("./helpers");
    const holder = new Client({ connectionString: TEST_DB_URL });
    await holder.connect();
    try {
      await holder.query("begin");
      await holder.query("select pg_advisory_xact_lock(hashtextextended('english_missing:' || $1 || ':review_request', 0))", [org]);
      const told = await asAdmin(async (q) => {
        await q("set local lock_timeout = '2s'");
        return (await one<{ n: number }>(q, "select app.english_template_missing($1, 'review_request') as n", [org])).n;
      });
      expect(told).toBe(0);
      await holder.query("rollback");
    } finally {
      await holder.end();
    }
    // once free, it tells
    expect(await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.english_template_missing($1, 'review_request') as n", [org])).n)).toBeGreaterThan(0);
  });

  it("the gap follows the chooser: its channels, its SMS rule and the deal's contact (review 5)", async () => {
    await setActive("en", "email", false);
    try {
      const en = await contact("en");
      const gap = (channels: string[], sms: boolean, c: string | null, deal: string | null = null) =>
        asAdmin(async (q) =>
          (await one<{ g: boolean }>(q, "select app.english_template_gap($1, array['review_request'], $2, $3, $4, null, $5) as g", [org, channels, sms, c, deal])).g,
        );
      expect(await gap(["sms", "email"], false, en)).toBe(true);
      // the email channel is not the chooser's: no gap (the English SMS template is active)
      expect(await gap(["sms"], true, en)).toBe(false);
      expect(await gap(["whatsapp"], true, en)).toBe(false);
      // through a deal's contact
      const pipe = await asAdmin(async (q) => one<{ p: string; s: string }>(q, "select p.id as p, s.id as s from public.pipelines p join public.stages s on s.pipeline_id = p.id where p.organization_id = $1 limit 1", [org]));
      const deal = await asAdmin(async (q) =>
        (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id) values ($1, 'עבודה', $2, $3, $4) returning id", [org, pipe.p, pipe.s, en])).id,
      );
      expect(await gap(["email"], false, null, deal)).toBe(true);
    } finally {
      await setActive("en", "email", true);
    }
  });


  it("no channel fallback for an English customer: the first channel it can reach decides (owner (685) ב)", async () => {
    await forgetToday();
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"sms\": true}' where organization_id = $1", [org]);
      await q("select app.sms_balance_move($1, 'grant', 5000, null, 5000, null, null)", [org]);
    });
    await setActive("en", "sms", false);
    try {
      const withPhone = (pref: string | null) =>
        asAdmin(async (q) =>
          (
            await one<{ id: string }>(
              q,
              "insert into public.contacts (organization_id, first_name, email, phone, preferred_locale) values ($1, 'Dana', 'dana@example.test', '0501234567', $2) returning id",
              [org, pref],
            )
          ).id,
        );
      const en = await withPhone("en");
      // SMS comes first and has no English template: nothing, never the English email
      expect(await reviewPick(en)).toBe("no_template");
      expect(await notices(owner.id, "%בקשה לביקורת%")).toHaveLength(1);
      const gap = await asAdmin(async (q) =>
        (await one<{ g: boolean }>(q, "select app.english_template_gap($1, array['review_request'], array['sms','email'], true, $2, null, null, true) as g", [org, en])).g,
      );
      expect(gap).toBe(true);
      // a Hebrew customer is unchanged: the Hebrew SMS template is chosen (no grant: no_consent)
      expect(await reviewPick(await withPhone(null))).toBe("no_consent");
      // an English customer who prefers email starts with email, which has its English template
      const byEmail = await withPhone("en");
      await asAdmin((q) => q("update public.contacts set preferred_channel = 'email' where id = $1", [byEmail]));
      expect(await reviewPick(byEmail)).toBe("no_consent");
    } finally {
      await setActive("en", "sms", true);
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides - 'sms' where organization_id = $1", [org]));
    }
  });
  describe("adding an English system template back (review 1)", () => {
    const restore = (u: string, kind: string, channel: string) =>
      asUser(u, async (q) => (await one<{ r: { status: string; id: string } }>(q, "select public.english_template_restore($1, $2, $3) as r", [org, kind, channel])).r);
    const englishEmail = () =>
      asAdmin(async (q) =>
        (await q<{ id: string; name: string; is_active: boolean }>(
          "select id, name, is_active from public.message_templates where organization_id = $1 and notice_kind = 'review_request' and channel = 'email' and locale = 'en'",
          [org],
        )).rows,
      );

    it("only owners and admins; an English one already held is answered, never doubled", async () => {
      expect((await pgError(restore(member.id, "review_request", "email"))).code).toBe("42501");
      const r = await restore(owner.id, "review_request", "email");
      expect(r.status).toBe("exists");
      expect(await englishEmail()).toHaveLength(1);
    });

    it("puts the DRAFT back after a delete, whatever the seeds row says, and the audit names the person", async () => {
      await asAdmin((q) => q("delete from public.message_templates where organization_id = $1 and notice_kind = 'review_request' and channel = 'email' and locale = 'en'", [org]));
      const r = await restore(admin.id, "review_request", "email");
      expect(r.status).toBe("added");
      const rows = await englishEmail();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: r.id, name: "בקשת ביקורת (אימייל, אנגלית)", is_active: true });
      const audit = await asAdmin(async (q) =>
        (await q<{ actor_id: string }>("select actor_id from public.audit_log where organization_id = $1 and entity_type = 'message_templates' and entity_id = $2 and action = 'insert'", [org, r.id])).rows,
      );
      expect(audit.map((a) => a.actor_id)).toEqual([admin.id]);
    });

    it("a taken name gets a number; no Hebrew template of the kind = nothing to add back", async () => {
      await asAdmin(async (q) => {
        await q("delete from public.message_templates where organization_id = $1 and notice_kind = 'review_request' and channel = 'email' and locale = 'en'", [org]);
        await q("insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, 'בקשת ביקורת (אימייל, אנגלית)', 'sms', 'marketing', 'שלום')", [org]);
      });
      const r = await restore(owner.id, "review_request", "email");
      expect((await englishEmail()).map((t) => t.name)).toEqual(["בקשת ביקורת (אימייל, אנגלית) 2"]);
      expect(r.status).toBe("added");
      expect((await pgError(restore(owner.id, "meeting_day", "sms"))).hint).toBe("english_template:no_hebrew");
      expect((await pgError(restore(owner.id, "review_request", "fax"))).hint).toBe("english_template:no_hebrew");
    });

    it("the real cap of 50 holds", async () => {
      await asAdmin(async (q) => {
        await q("delete from public.message_templates where organization_id = $1 and notice_kind = 'review_request' and channel = 'email' and locale = 'en'", [org]);
        const { n } = await one<{ n: number }>(q, "select count(*)::int as n from public.message_templates where organization_id = $1", [org]);
        for (let i = n; i < 50; i++) {
          await q("insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, $2, 'sms', 'marketing', 'שלום')", [org, `מילוי ${i}`]);
        }
      });
      expect((await pgError(restore(owner.id, "review_request", "email"))).hint).toBe("message_templates:max");
    });

    it("callable by authenticated only", async () => {
      const grants = await asAdmin(async (q) =>
        (await q<{ r: string }>(
          "select r from unnest(array['anon', 'authenticated', 'service_role']) r where has_function_privilege(r, 'public.english_template_restore(uuid,text,text)', 'execute')",
        )).rows.map((x) => x.r),
      );
      expect(grants).toEqual(["authenticated"]);
    });
  });
});
