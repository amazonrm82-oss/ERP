import { asAdmin, asUser } from "./helpers";

/**
 * RVW-191 ז: test 449's setup has failed a few times in full runs only (never alone): the owner's record_shares insert was
 * refused by RLS (app.record_share_target_ok false), and once the share recipient read none of its shared records. Neither
 * was reproduced here (10 runs alone, 6 under CPU and database load, 2 full runs). Until it is, a failure carries the facts
 * every part of that rule reads, so the next red run says which part was false instead of only "RLS".
 */
export async function shareFacts(org: string, userId: string, record: { lead?: string; company?: string; deal?: string } = {}): Promise<string> {
  const lead = record.lead ?? null;
  const company = record.company ?? null;
  const deal = record.deal ?? null;
  try {
    const server = await asAdmin(async (q) => (await q(
      `select o.status, o.deleted_at is not null as org_deleted, o.require_mfa, o.record_visibility,
              app.org_deletion_pending(o.id) as deletion_pending, s.plan_key, s.status as sub_status, s.feature_overrides,
              (select row_to_json(m) from (select role, status, custom_role_id from public.memberships
                 where organization_id = o.id and user_id = $2) m) as membership,
              (select count(*) from auth.mfa_factors f where f.user_id = $2) as factors,
              (select row_to_json(l) from (select owner_id, team_id, deleted_at from public.leads where id = $3) l) as lead_row,
              (select count(*) from public.record_shares r where r.organization_id = o.id and r.user_id = $2) as shares_to_user
         from public.organizations o join public.subscriptions s on s.organization_id = o.id where o.id = $1`,
      [org, userId, lead])).rows[0]);
    const session = await asUser(userId, async (q) => (await q(
      `select auth.uid() as uid, current_user as role, app.membership_role($1) as membership_role, app.org_writable($1) as writable,
              app.org_has_feature($1, 'record_sharing') as record_sharing,
              app.record_share_target_ok($1, $2, null, $3, $4) as target_ok,
              (select count(*) from app.my_shares('company', 'view')) as my_company_shares,
              (select count(*) from app.my_shares('lead', 'view')) as my_lead_shares,
              (select count(*) from public.leads where id = $2) as lead_visible`,
      [org, lead, company, deal])).rows[0]);
    return JSON.stringify({ server, session });
  } catch (error) {
    return `facts not read: ${String(error)}`;
  }
}
