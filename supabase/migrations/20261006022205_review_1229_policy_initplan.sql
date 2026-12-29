-- =============================================================================
-- Weekly review of 29 December 2026: RVW-264 (ד), the two auth_rls_initplan advisor findings left from RVW-255 (ד)
-- =============================================================================
-- nps_responses_delete (021667) and referral_links_update (021668) called auth.uid() per row. The same rules, with the uid
-- read once per statement through (select auth.uid()), as every other policy since 021280. Nothing else changes.
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

alter policy nps_responses_delete on public.nps_responses
  using (app.can_write(organization_id) and app.org_writable(organization_id)
         and (recorded_by = (select auth.uid()) or app.is_admin(organization_id))
         and exists (select 1 from public.contacts c where c.organization_id = nps_responses.organization_id and c.id = nps_responses.contact_id));

alter policy referral_links_update on public.referral_links
  using (app.can_write(organization_id) and (created_by = (select auth.uid()) or app.is_admin(organization_id))
         and exists (select 1 from public.contacts c where c.organization_id = referral_links.organization_id and c.id = referral_links.contact_id))
  with check (app.can_write(organization_id) and (created_by = (select auth.uid()) or app.is_admin(organization_id)));
