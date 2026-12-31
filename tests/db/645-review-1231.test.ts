import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, insertLead, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Step = { action: string; status: string; warning?: string; project_id?: string };

/**
 * Weekly review of 31 December 2026 (migrations review_1231_automation_projects(_validate), review_1231_fixes,
 * review_1231_purge_paste):
 * RVW-267: the create_project step's mark (app.automation_projects) follows a contact merge and goes with a purged record.
 * RVW-268: three schema-app tables lose rows that ended more than 13 months ago through app.run_old_rows_purge.
 * RVW-270: a low satisfaction score on a ticket in the recycle bin tells no one.
 * RVW-271: (a) a held message refused for another reason than the merge gets the neutral notice; (b) a fold repair adopts the
 *   snapshot's assignee after a server touch of the target, unless a person changed the assignee since the snapshot.
 * (RVW-269 is in test 620.)
 */
describe("weekly review of 31 December 2026 (RVW-267, RVW-268, RVW-270, RVW-271)", () => {
  let owner: U, member: U, other: U;
  let org: string;

  const one = async <R extends Record<string, unknown>>(q: Query, sql: string, params: unknown[] = []) => (await q<R>(sql, params)).rows[0];

  beforeAll(async () => {
    owner = await createUser("r1231-owner");
    org = await createOrg(owner.id, "עסק הסקירה של סוף השנה");
    member = await addMember(org, owner.id, "member", "r1231-member");
    other = await addMember(org, owner.id, "member", "r1231-other");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [
        org,
        JSON.stringify({ projects: true, tickets: true }),
      ]);
      await q("update public.organizations set record_visibility = 'org' where id = $1", [org]);
      await q("insert into public.org_modules (organization_id, projects_enabled) values ($1, true) on conflict (organization_id) do update set projects_enabled = true", [org]);
    });
  });

  describe("RVW-267: the create_project mark follows its contact", () => {
    const contact = (first: string) =>
      asAdmin(async (q) =>
        (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, last_name, owner_id) values ($1, $2, 'לוי', $3) returning id", [org, first, member.id])).id,
      );
    const rule = () =>
      asUser(owner.id, async (q) =>
        (
          await one<{ id: string }>(
            q,
            `insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions, is_active)
             values ($1, 'פרויקט לאיש קשר', 'contact', 'created', '{}', '[]', '[{"type":"create_project"}]', false) returning id`,
            [org],
          )
        ).id,
      );
    const runNow = async (ruleId: string, record: string) => {
      await asUser(owner.id, (q) => q("select public.run_automation_now($1, $2)", [ruleId, record]));
      return asAdmin(async (q) =>
        (await one<{ steps: Step[] }>(q, "select steps from public.automation_runs where automation_id = $1 order by created_at desc, id desc limit 1", [ruleId])).steps,
      );
    };
    const marks = (ruleId: string) =>
      asAdmin(async (q) =>
        (
          await q<{ entity_id: string; contact_id: string | null; deal_id: string | null }>(
            "select entity_id, contact_id, deal_id from app.automation_projects where automation_id = $1 order by created_at, entity_id",
            [ruleId],
          )
        ).rows,
      );
    const merge = (keep: string, dup: string) => asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}')", [org, keep, dup]));

    it("a mark carries its contact; a merge moves it to the kept contact, so the rule makes no second project", async () => {
      const keep = await contact("שמורה");
      const dup = await contact("כפולה");
      const id = await rule();
      expect((await runNow(id, dup))[0]).toMatchObject({ action: "create_project", status: "ok" });
      expect(await marks(id)).toEqual([{ entity_id: dup, contact_id: dup, deal_id: null }]);
      await merge(keep, dup);
      expect(await marks(id)).toEqual([{ entity_id: keep, contact_id: keep, deal_id: null }]);
      const again = await runNow(id, keep);
      expect(again[0]).toMatchObject({ status: "ok", warning: "a project from this rule already exists for this record" });
      expect(await asAdmin((q) => count(q, "select 1 from public.projects where contact_id = $1", [keep]))).toBe(1);
    });

    it("a kept contact that already has the rule's mark keeps its own; the duplicate's goes with the duplicate", async () => {
      const keep = await contact("שמורה ב");
      const dup = await contact("כפולה ב");
      const id = await rule();
      await runNow(id, keep);
      await runNow(id, dup);
      await merge(keep, dup);
      expect(await marks(id)).toEqual([{ entity_id: keep, contact_id: keep, deal_id: null }]);
    });

    it("a purged contact frees its mark (the foreign key cascades)", async () => {
      const gone = await contact("נמחקת");
      const id = await rule();
      await runNow(id, gone);
      expect(await marks(id)).toHaveLength(1);
      await asAdmin((q) => q("delete from public.contacts where id = $1", [gone]));
      expect(await marks(id)).toEqual([]);
    });

    it("the shape check and the validated foreign keys hold; the new functions have no grants", async () => {
      const cons = await asAdmin(async (q) =>
        (
          await q<{ conname: string; convalidated: boolean }>(
            "select conname, convalidated from pg_constraint where conrelid = 'app.automation_projects'::regclass and conname in ('automation_projects_contact_fk', 'automation_projects_deal_fk', 'automation_projects_record_shape') order by conname",
          )
        ).rows,
      );
      expect(cons).toEqual([
        { conname: "automation_projects_contact_fk", convalidated: true },
        { conname: "automation_projects_deal_fk", convalidated: true },
        { conname: "automation_projects_record_shape", convalidated: true },
      ]);
      const granted = await asAdmin(async (q) =>
        (
          await q<{ proname: string; granted: boolean }>(
            `select p.proname, has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute') as granted
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'app' and p.proname in ('automation_projects_links', 'merge_automation_projects',
                    'run_whatsapp_media_paths_purge', 'run_merge_held_messages_purge', 'run_conversation_fold_retries_purge',
                    'whatsapp_media_paths_purge_rows', 'merge_held_messages_purge_rows', 'conversation_fold_retries_purge_rows')
              order by p.proname`,
          )
        ).rows,
      );
      expect(granted).toHaveLength(8);
      expect(granted.every((g) => !g.granted)).toBe(true);
    });
  });

  it("RVW-268: rows that ended more than 13 months ago go; newer, open and still pending ones stay", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד ישן" });
    const ids = await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      const r = async (sql: string, params: unknown[]) => (await one<{ id: string }>(q, sql, params)).id;
      const pathOld = `${org}/${crypto.randomUUID()}`;
      const pathNew = `${org}/${crypto.randomUUID()}`;
      const pathUnchecked = `${org}/${crypto.randomUUID()}`;
      await q(
        `insert into app.whatsapp_media_paths (path, organization_id, media_row_id, minted_at, rechecked_at) values
           ($1, $4, gen_random_uuid(), now() - interval '15 months', now() - interval '14 months'),
           ($2, $4, gen_random_uuid(), now() - interval '15 months', now() - interval '11 months'),
           ($3, $4, gen_random_uuid(), now() - interval '15 months', null)`,
        [pathOld, pathNew, pathUnchecked, org],
      );
      return {
        pathOld,
        pathNew,
        pathUnchecked,
        heldOld: await r("insert into app.merge_held_messages (organization_id, lead_id, sender_id, ended_at, outcome) values ($1, $2, $3, now() - interval '14 months', 'sent') returning id", [org, lead, member.id]),
        heldNew: await r("insert into app.merge_held_messages (organization_id, lead_id, sender_id, ended_at, outcome) values ($1, $2, $3, now() - interval '1 month', 'sent') returning id", [org, lead, member.id]),
        heldOpen: await r("insert into app.merge_held_messages (organization_id, job_id, lead_id, sender_id, created_at) values ($1, gen_random_uuid(), $2, $3, now() - interval '15 months') returning id", [org, lead, member.id]),
        foldOld: await r("insert into app.conversation_fold_retries (organization_id, to_lead_id, status, last_message_at, last_direction, done_at, outcome) values ($1, $2, 'open', now(), 'inbound', now() - interval '14 months', 'folded') returning id", [org, lead]),
        foldOpen: await r("insert into app.conversation_fold_retries (organization_id, to_lead_id, status, last_message_at, last_direction, created_at) values ($1, $2, 'open', now(), 'inbound', now() - interval '15 months') returning id", [org, lead]),
      };
    });
    await asAdmin((q) => q("select app.run_old_rows_purge()"));
    const left = await asAdmin(async (q) =>
      (
        await q<{ id: string }>(
          `select path as id from app.whatsapp_media_paths where path = any($1::text[])
           union all select id::text from app.merge_held_messages where id = any($2::uuid[])
           union all select id::text from app.conversation_fold_retries where id = any($2::uuid[])`,
          [
            [ids.pathOld, ids.pathNew, ids.pathUnchecked],
            [ids.heldOld, ids.heldNew, ids.heldOpen, ids.foldOld, ids.foldOpen],
          ],
        )
      ).rows.map((r) => r.id).sort(),
    );
    expect(left).toEqual([ids.pathNew, ids.pathUnchecked, ids.heldNew, ids.heldOpen, ids.foldOpen].sort());
  });

  it("RVW-270: a low score on a ticket in the recycle bin tells no one; a live one tells its handler", async () => {
    const ticket = () =>
      asAdmin(async (q) =>
        (await one<{ id: string }>(q, "insert into public.tickets (organization_id, subject, channel, owner_id) values ($1, 'המדפסת', 'email', $2) returning id", [org, member.id])).id,
      );
    const live = await ticket();
    const binned = await ticket();
    await asAdmin((q) => q("update public.tickets set deleted_at = now() where id = $1", [binned]));
    const notice = (t: string) => asAdmin(async (q) => (await one<{ n: number }>(q, "select app.ticket_survey_low_score_notice($1, $2, 1) as n", [org, t])).n);
    expect(await notice(binned)).toBe(0);
    expect(await notice(live)).toBe(1);
  });

  describe("RVW-271", () => {
    it("(a) a held message refused for the merge gets the merge wording; one refused for another reason the neutral one", async () => {
      const keep = await insertLead(owner.id, org, { full_name: "נשמר מיזוג", owner_id: member.id });
      const job = (code: string, status: "refused" | "dead") =>
        asAdmin(async (q) => {
          const id = (
            await one<{ id: string }>(q, "select app.enqueue_job($1, 'message.send', $2::jsonb) as id", [
              org,
              JSON.stringify({ channel: "sms", lead_id: keep, message_type: "requested_document", sent_by_user_id: member.id }),
            ])
          ).id;
          await q(
            `update app.jobs set status = $2, finished_at = now(),
                    last_error = case when $2 = 'refused' then 'refused:' || $3 else 'refused ' || $3 end,
                    provider_error_code = case when $2 = 'dead' then $3 end
              where id = $1`,
            [id, status, code],
          );
          await q("insert into app.merge_held_messages (organization_id, job_id, lead_id, sender_id) values ($1, $2, $3, $4)", [org, id, keep, member.id]);
          return id;
        });
      await job("record_gone", "refused");
      await job("consent_blocked", "refused");
      await job("sender_gone", "dead");
      await asAdmin((q) => q("select app.merge_held_message_notices(500)"));
      const notices = await asAdmin(async (q) =>
        (
          await q<{ user_id: string; title: string; body: string }>(
            "select user_id, title, body from public.notifications where organization_id = $1 and entity_id = $2 and title like '%נשלח%' order by title",
            [org, keep],
          )
        ).rows,
      );
      expect(notices).toEqual([
        { user_id: member.id, title: "2 הודעות לא נשלחו", body: "אפשר לבדוק ולשלוח שוב מהרשומה." },
        { user_id: member.id, title: "ההודעה לא נשלחה: הרשומה מוזגה", body: "אפשר לשלוח שוב מהרשומה שנשארת." },
      ]);
    });

    it("(b) a server touch after an old person's change does not block the snapshot's assignee; a person's change since does", async () => {
      const keep = await insertLead(owner.id, org, { full_name: "נשמר שיחה", owner_id: member.id });
      const cleared = await insertLead(owner.id, org, { full_name: "נשמר שיחה ב", owner_id: member.id });
      for (const l of [keep, cleared]) {
        await asAdmin((q) =>
          q("insert into public.conversation_states (organization_id, lead_id, status, last_message_at, channels) values ($1, $2, 'open', now() - interval '1 hour', '{sms}')", [org, l]),
        );
        // a person's change long before the snapshot: assigned and then cleared
        await asUser(owner.id, (q) => q("update public.conversation_states set assigned_to = $2 where lead_id = $1", [l, other.id]));
        await asUser(owner.id, (q) => q("update public.conversation_states set assigned_to = null where lead_id = $1", [l]));
      }
      const snapshot = (l: string) =>
        asAdmin(async (q) =>
          (
            await one<{ id: string }>(
              q,
              "insert into app.conversation_fold_retries (organization_id, to_lead_id, assigned_to, status, last_message_at, last_direction, channels) values ($1, $2, $3, 'open', now(), 'inbound', '{email}') returning id",
              [org, l, member.id],
            )
          ).id,
        );
      const a = await snapshot(keep);
      const b = await snapshot(cleared);
      // a server touch of the first (a new message) moves updated_at only
      await asAdmin((q) => q("update public.conversation_states set last_message_at = now() where lead_id = $1", [keep]));
      // a person changes the second's assignee after the snapshot (sets it and clears it again)
      await asUser(owner.id, (q) => q("update public.conversation_states set assigned_to = $2 where lead_id = $1", [cleared, other.id]));
      await asUser(owner.id, (q) => q("update public.conversation_states set assigned_to = null where lead_id = $1", [cleared]));
      await asAdmin((q) => q("select app.conversation_fold_repair($1)", [a]));
      await asAdmin((q) => q("select app.conversation_fold_repair($1)", [b]));
      const state = (l: string) =>
        asAdmin(async (q) => (await one<{ assigned_to: string | null }>(q, "select assigned_to from public.conversation_states where lead_id = $1", [l])).assigned_to);
      expect(await state(keep)).toBe(member.id);
      expect(await state(cleared)).toBeNull();
    });
  });
});
