-- =============================================================================
-- RVW-153, weekly review of 1 December 2026: member_default_branches policies read auth.uid() once per statement
-- =============================================================================
-- 021405 wrote `user_id = auth.uid()` in the insert, update and delete policies, so the planner called auth.uid() for
-- every row (performance advisor: auth_rls_initplan). The same rules with `(select auth.uid())`, evaluated once as an
-- init plan. Logic unchanged; the select policy never called auth.uid(). Safe to run twice.
alter policy member_default_branches_insert on public.member_default_branches
  with check (app.org_writable(organization_id)
              and (app.is_admin(organization_id) or (user_id = (select auth.uid()) and app.is_member(organization_id))));

alter policy member_default_branches_update on public.member_default_branches
  using (app.org_writable(organization_id)
         and (app.is_admin(organization_id) or (user_id = (select auth.uid()) and app.is_member(organization_id))))
  with check (app.org_writable(organization_id)
              and (app.is_admin(organization_id) or (user_id = (select auth.uid()) and app.is_member(organization_id))));

alter policy member_default_branches_delete on public.member_default_branches
  using (app.org_writable(organization_id)
         and (app.is_admin(organization_id) or (user_id = (select auth.uid()) and app.is_member(organization_id))));
