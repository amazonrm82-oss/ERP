import { afterAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser } from "./helpers";

afterAll(closePool);

type R = Record<string, unknown>;

const ALL_WEEK = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [{ start: "00:00", end: "23:59" }]]));
const dayAhead = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const at = (d: string, t: string) => `${d}T${t}:00Z`;

/**
 * Review of 26 December 2026, item 1: a customer's MOVE through the personal link (booking_manage_change) is not a cancel.
 * Whatever the cancellation policy says, the old meeting gets no policy event, no task and no punch card entry, its deposit
 * link moves to the new meeting only, and the waitlist's "time freed" notice is not sent.
 */
describe("a booking moved with a paid deposit (CAL-16 x PKG-04)", () => {
  type Mode = { name: string; policy: null | { late_hours: number; late_cancel_action: string } };
  const MODES: Mode[] = [
    { name: "no policy", policy: null },
    { name: "a move in time", policy: { late_hours: 1, late_cancel_action: "fee" } },
    { name: "a late move, fee", policy: { late_hours: 168, late_cancel_action: "fee" } },
    { name: "a late move, use_entry", policy: { late_hours: 168, late_cancel_action: "use_entry" } },
  ];

  for (const mode of MODES) {
    it(`${mode.name}: nothing of the policy fires and the deposit moves`, async () => {
      const owner = await createUser("mv-owner");
      const org = await createOrg(owner.id, "עסק התורים");
      const rep = await addMember(org, owner.id, "member", "mv-rep");
      await asAdmin(async (q) => {
        await q("insert into app.settings (key, value) values ('payment_links_fake', 'on') on conflict (key) do update set value = excluded.value");
        await q("update public.organizations set timezone = 'UTC' where id = $1", [org]);
        await q(
          "insert into public.org_calendar_settings (organization_id, rest_weekdays, holidays_rest, holiday_eves_rest, rest_occasions) values ($1, '{}', false, false, '{}') on conflict (organization_id) do update set rest_weekdays = '{}', holidays_rest = false, holiday_eves_rest = false, rest_occasions = '{}'",
          [org],
        );
        await q("update public.profiles set working_hours = $2, timezone = null where id = $1", [rep.id, JSON.stringify(ALL_WEEK)]);
        await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [
          org,
          JSON.stringify({ booking_page: true, booking_waitlist: true, booking_deposits: true, payments: true, payment_links: true, cancellation_policy: true, punch_cards: true, products: true }),
        ]);
      });
      const type = await asUser(owner.id, async (q) =>
        (await q<{ id: string }>("insert into public.meeting_types (organization_id, name, duration_minutes) values ($1, 'שיעור', 60) returning id", [org])).rows[0].id,
      );
      const page = await asUser(rep.id, async (q) =>
        (
          await q<{ id: string; token: string }>(
            "insert into public.booking_pages (organization_id, user_id, title, meeting_type_id, min_notice_minutes, max_days_ahead, slot_step_minutes, deposit_agorot, waitlist_enabled) values ($1, $2, 'דף', $3, 0, 14, 60, 5000, true) returning id, token",
            [org, rep.id, type],
          )
        ).rows[0],
      );
      await asUser(rep.id, (q) => q("update public.booking_pages set is_active = true where id = $1", [page.id]));
      if (mode.policy) {
        await asUser(owner.id, (q) =>
          q("insert into public.cancellation_policies (organization_id, enabled, late_hours, late_cancel_action, no_show_action, fee_agorot) values ($1, true, $2, $3, 'none', 3000)", [
            org,
            mode.policy!.late_hours,
            mode.policy!.late_cancel_action,
          ]),
        );
      }
      const target = dayAhead(3);
      const reply = await asService(
        async (q) =>
          (await q<{ r: R }>("select public.booking_submit($1, $2, $3, null, null, false) r", [page.token, at(target, "10:00"), JSON.stringify({ full_name: "דנה כהן", phone: "050-1234567" })])).rows[0].r,
      );
      expect(reply.status).toBe("booked");
      // the deposit paid (as the webhook would leave it); a punch card for use_entry; someone waits for that day
      const contact = await asAdmin(async (q) => {
        await q("set local session_replication_role = replica");
        await q("update public.payment_links set status = 'paid', status_at = now() where organization_id = $1", [org]);
        return (await q<{ contact_id: string }>("select contact_id from public.meetings where organization_id = $1", [org])).rows[0].contact_id;
      });
      await asAdmin(async (q) => {
        const product = (
          await q<{ id: string }>(
            "insert into public.products (organization_id, name, kind, price_agorot, punch_entries, punch_meeting_type_ids) values ($1, 'כרטיסייה', 'punch_card', 50000, 5, array[$2::uuid]) returning id",
            [org, type],
          )
        ).rows[0].id;
        await q(
          "insert into public.punch_cards (organization_id, contact_id, product_id, name, entries_total, status, activated_at) values ($1, $2, $3, 'כרטיסייה', 5, 'active', now() - interval '1 day')",
          [org, contact, product],
        );
        const lead = (
          await q<{ id: string }>(
            "insert into public.leads (organization_id, status_id, full_name) select $1, s.id, 'ממתין' from public.lead_statuses s where s.organization_id = $1 order by s.is_default desc, s.position limit 1 returning id",
            [org],
          )
        ).rows[0].id;
        await q("insert into public.booking_waitlist_entries (organization_id, page_id, wanted_on, lead_id) values ($1, $2, $3, $4)", [org, page.id, target, lead]);
      });

      const moved = await asService(
        async (q) => (await q<{ r: R }>("select public.booking_manage_change($1, $2, null) r", [reply.manage_token, at(target, "12:00")])).rows[0].r,
      );
      expect(moved.status).toBe("booked");

      const state = await asAdmin(async (q) => ({
        events: (await q("select kind from public.meeting_policy_events where organization_id = $1", [org])).rows,
        tasks: (await q("select title from public.tasks where organization_id = $1", [org])).rows,
        uses: (await q("select id from public.punch_card_uses where organization_id = $1", [org])).rows,
        meetings: (await q<{ status: string; deposit: boolean }>("select status, deposit_link_id is not null as deposit from public.meetings where organization_id = $1 order by starts_at", [org])).rows,
        link: (await q<{ status: string }>("select status from public.payment_links where organization_id = $1", [org])).rows,
        freed: (await q("select id from public.notifications where organization_id = $1 and title = 'התפנה זמן ויש ממתינים'", [org])).rows,
      }));
      expect(state.events).toEqual([]);
      expect(state.tasks).toEqual([]);
      expect(state.uses).toEqual([]);
      expect(state.meetings).toEqual([
        { status: "cancelled", deposit: false },
        { status: "planned", deposit: true },
      ]);
      expect(state.link).toEqual([{ status: "paid" }]);
      expect(state.freed).toEqual([]);

      // the mark is the server's: a signed-in person who sets it gets the staff rule (a refund task for the paid deposit)
      const newMeeting = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.meetings where organization_id = $1 and status = 'planned'", [org])).rows[0].id);
      await asUser(rep.id, async (q) => {
        await q("select set_config('app.booking_move_from', $1, true)", [newMeeting]);
        await q("update public.meetings set status = 'cancelled' where id = $1", [newMeeting]);
      });
      const after = await asAdmin(async (q) => (await q<{ kind: string; action: string }>("select kind, action from public.meeting_policy_events where organization_id = $1", [org])).rows);
      expect(after).toEqual([{ kind: "staff_cancel", action: "refund_deposit" }]);
    });
  }
});
