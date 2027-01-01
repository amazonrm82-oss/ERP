import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  asAdmin,
  asService,
  asUser,
  closePool,
  count,
  createOrg,
  createUser,
  defaultLeadStatus,
  defaultPipeline,
  insertLead,
  pgError,
} from "./helpers";

afterAll(closePool);

/**
 * The most important test file in the project: organization B must never
 * see, change or attach to anything that belongs to organization A.
 */
describe("tenant isolation", () => {
  let a: { id: string; email: string };
  let b: { id: string; email: string };
  let orgA: string;
  let orgB: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    a = await createUser("alice");
    b = await createUser("bob");
    orgA = await createOrg(a.id, "ארגון א");
    orgB = await createOrg(b.id, "ארגון ב");
    // LNK-02: the fake payment provider is on only where app.settings says so (the local test database)
    await asAdmin((q) => q("insert into app.settings (key, value) values ('payment_links_fake', 'on') on conflict (key) do update set value = excluded.value"));
    // EXP-01: A holds the expenses key (off in every plan), so its expense and receipt below can be written
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"expenses\": true}'::jsonb where organization_id = $1", [orgA]),
    );
    // CMP-06: A and B hold the landing pages key and quota (off / 0 in every plan), so A's landing page below can be written
    await asAdmin((q) =>
      q(
        "update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"landing_pages\": true}'::jsonb, limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || '{\"max_landing_pages\": 5}'::jsonb where organization_id = any($1::uuid[])",
        [[orgA, orgB]],
      ),
    );

    const pipe = await defaultPipeline(orgA);
    ids.pipelineA = pipe.pipelineId;
    ids.stageA = pipe.stages[0].id;
    ids.statusA = await defaultLeadStatus(orgA);
    ids.leadA = await insertLead(a.id, orgA, { phone: "050-1234567", company_name: "חברה א" });

    await asUser(a.id, async (q) => {
      ids.companyA = (
        await q<{ id: string }>("insert into public.companies (organization_id, name) values ($1, 'חברת סוד') returning id", [orgA])
      ).rows[0].id;
      ids.contactA = (
        await q<{ id: string }>(
          "insert into public.contacts (organization_id, first_name, company_id) values ($1, 'דנה', $2) returning id",
          [orgA, ids.companyA],
        )
      ).rows[0].id;
      ids.dealA = (
        await q<{ id: string }>(
          "insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot) values ($1, 'עסקה סודית', $2, $3, 500000) returning id",
          [orgA, ids.pipelineA, ids.stageA],
        )
      ).rows[0].id;
      ids.taskA = (
        await q<{ id: string }>(
          "insert into public.tasks (organization_id, title, lead_id) values ($1, 'לחזור ללקוח', $2) returning id",
          [orgA, ids.leadA],
        )
      ).rows[0].id;
      ids.activityA = (
        await q<{ id: string }>(
          "insert into public.activities (organization_id, type, body, lead_id) values ($1, 'note', 'הערה פנימית', $2) returning id",
          [orgA, ids.leadA],
        )
      ).rows[0].id;
      await q(
        "insert into public.files (organization_id, lead_id, name, mime_type, size_bytes) values ($1, $2, 'הצעה.pdf', 'application/pdf', 1000)",
        [orgA, ids.leadA],
      );
      ids.tagA = (
        await q<{ id: string }>("insert into public.tags (organization_id, name) values ($1, 'VIP') returning id", [orgA])
      ).rows[0].id;
      ids.leadFieldA = (
        await q<{ id: string }>(
          "insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'lead', 'budget_range', 'טווח תקציב', 'text') returning id",
          [orgA],
        )
      ).rows[0].id;
      ids.contactFieldA = (
        await q<{ id: string }>(
          "insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'contact', 'budget_note', 'הערת תקציב', 'text') returning id",
          [orgA],
        )
      ).rows[0].id;
      // LEAD-06
      await q(
        "insert into public.conversion_field_maps (organization_id, lead_field_id, target_type, target_field_id) values ($1, $2, 'contact', $3)",
        [orgA, ids.leadFieldA, ids.contactFieldA],
      );
      await q("insert into public.teams (organization_id, name) values ($1, 'מכירות')", [orgA]);
      await q("select public.create_invitation($1, 'someone@example.test')", [orgA]);
      const form = (
        await q<{ id: string; token: string }>("insert into public.forms (organization_id, name) values ($1, 'טופס אתר') returning id, token", [orgA])
      ).rows[0];
      ids.formA = form.id;
      ids.formTokenA = form.token;
      ids.automationA = (
        await q<{ id: string }>(
          "insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, 'כלל', 'lead', 'created', '[{\"type\":\"notify\"}]') returning id",
          [orgA],
        )
      ).rows[0].id;
      await q("insert into public.import_jobs (organization_id, entity_type, file_name, duplicate_mode) values ($1, 'lead', 'leads.csv', 'skip')", [orgA]);
      await q("insert into public.support_access_grants (organization_id, expires_at) values ($1, now() + interval '1 hour')", [orgA]);
      await q("insert into public.list_preferences (organization_id, object_type, columns) values ($1, 'lead', '[{\"key\": \"phone\"}]')", [orgA]);
      // USR-11 / WAB-03 (off, so the daily summary cron never queues for it)
      await q("insert into public.digest_settings (organization_id, send_at) values ($1, '08:00')", [orgA]);
      await q("insert into public.record_followers (organization_id, lead_id) values ($1, $2)", [orgA, ids.leadA]);
      await q("insert into public.org_calendar_settings (organization_id, rest_weekdays) values ($1, '{6}')", [orgA]);
      await q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed')", [orgA]);
      // QUO-05
      await q("insert into public.quote_designs (organization_id, header_text) values ($1, 'כותרת של א')", [orgA]);
      // FLD-10
      await q("insert into public.org_terms (organization_id, contact_term) values ($1, 'patient')", [orgA]);
      // LEAD-08
      await q("insert into public.org_modules (organization_id, leads_enabled) values ($1, false)", [orgA]);
      // CON-11
      await q("insert into public.customer_status_settings (organization_id, dormant_months, former_months) values ($1, 4, 10)", [orgA]);
      // PKG-03
      await q("insert into public.punch_card_alert_settings (organization_id, low_entries, expiry_days) values ($1, 3, 10)", [orgA]);
      // MNY-04
      await q("insert into public.anomaly_alert_settings (organization_id, idle_rep_days) values ($1, 5)", [orgA]);
      // DOC-05 (the provider and its status are the server's; only the defaults are a person's)
      await q("insert into public.invoice_provider_settings (organization_id, locale) values ($1, 'en')", [orgA]);
      // RET-02 (off: switching on needs the plan key)
      await q("insert into public.review_request_settings (organization_id, review_url, delay_days) values ($1, 'https://g.page/r/abc/review', 2)", [orgA]);
      // HEB-09
      await q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'יום אבל')", [orgA]);
      // USR-15 (no hours: setting hours needs the plan key)
      await q("insert into public.org_sign_in_hours (organization_id, hours) values ($1, null)", [orgA]);
      // MSG-06
      await q("insert into public.org_message_settings (organization_id, window_from) values ($1, '09:00')", [orgA]);
      // PRK-06
      await q("insert into public.org_privacy_settings (organization_id, privacy_officer_id) values ($1, $2)", [orgA, a.id]);
      // AI-01
      await q("insert into public.ai_settings (organization_id, enabled) values ($1, false)", [orgA]);
      await q("insert into public.lead_response_settings (organization_id, target_minutes) values ($1, 30)", [orgA]);
      await q("insert into public.number_sequences (organization_id, kind, prefix) values ($1, 'quote', 'Q-')", [orgA]);
      await q("insert into public.org_bank_details (organization_id, bank_name, bank_branch, bank_account) values ($1, 'בנק', '800', '1234567')", [orgA]);
      // USR-12
      await q("insert into public.support_requests (organization_id, category, subject, message) values ($1, 'question', 'שאלה', 'איך מייבאים?')", [orgA]);
      // IMP-04
      await q("insert into public.background_requests (organization_id, kind) values ($1, 'export')", [orgA]);
      ids.meetingA = (
        await q<{ id: string }>(
          "insert into public.meetings (organization_id, title, starts_at, ends_at, lead_id) values ($1, 'פגישת היכרות', now() + interval '1 day', now() + interval '1 day 1 hour', $2) returning id",
          [orgA, ids.leadA],
        )
      ).rows[0].id;
      await q("insert into public.meeting_participants (organization_id, meeting_id, user_id) values ($1, $2, $3)", [orgA, ids.meetingA, a.id]);
      // a second meeting with nobody on it yet: the target of the forged participant insert below
      ids.meetingA2 = (
        await q<{ id: string }>(
          "insert into public.meetings (organization_id, title, starts_at, ends_at) values ($1, 'ישיבת צוות', now() + interval '2 days', now() + interval '2 days 1 hour') returning id",
          [orgA],
        )
      ).rows[0].id;
      await q("insert into public.disqualify_reasons (organization_id, name) values ($1, 'סיבה של א')", [orgA]);
      await q("insert into public.deal_loss_reasons (organization_id, name) values ($1, 'סיבת הפסד של א')", [orgA]);
      await q("insert into public.deal_contact_roles (organization_id, name) values ($1, 'תפקיד של א')", [orgA]);
      await q("insert into public.goals (organization_id, scope, period, period_start, metric, target) values ($1, 'org', 'month', '2026-10-01', 'won_amount', 100000)", [orgA]);
      await q("insert into public.record_type_options (organization_id, object_type, name) values ($1, 'contact', 'סוג של א')", [orgA]);
      await q("insert into public.contact_channels (organization_id, contact_id, kind, label, value) values ($1, $2, 'phone', 'other', '052-7000001')", [orgA, ids.contactA]);
      // CON-05: contactA's company is its primary link (by trigger); a second company as a further one
      ids.company2A = (await q<{ id: string }>("insert into public.companies (organization_id, name) values ($1, 'חברה שנייה של א') returning id", [orgA])).rows[0].id;
      await q("insert into public.contact_companies (organization_id, contact_id, company_id, title) values ($1, $2, $3, 'יועצת')", [orgA, ids.contactA, ids.company2A]);
      // CON-06: a relation between two of A's contacts (a seeded type)
      ids.contact2A = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'בת זוג של א') returning id", [orgA])).rows[0].id;
      ids.parentTypeA = (await q<{ id: string }>("select id from public.contact_relation_types where organization_id = $1 and key = 'parent'", [orgA])).rows[0].id;
      await q(
        "insert into public.contact_relations (organization_id, contact_id, related_contact_id, type_id) select $1, $2, $3, t.id from public.contact_relation_types t where t.organization_id = $1 and t.key = 'spouse'",
        [orgA, ids.contactA, ids.contact2A],
      );
      // CON-06: a lead of A referred A's second contact
      ids.referralTypeA = (await q<{ id: string }>("select id from public.contact_relation_types where organization_id = $1 and key = 'referral'", [orgA])).rows[0].id;
      await q("insert into public.contact_relations (organization_id, lead_id, related_contact_id, type_id) values ($1, $2, $3, $4)", [
        orgA,
        ids.leadA,
        ids.contact2A,
        ids.referralTypeA,
      ]);
      await q("insert into public.plan_waitlist (organization_id, plan_key) values ($1, 'business')", [orgA]);
      // TASK-06: a step in A's task (the templates are seeded for every new organization)
      await q("insert into public.task_checklist_items (organization_id, task_id, title) values ($1, $2, 'שלב של א')", [orgA, ids.taskA]);
      // CAL-10: a booking page of a's own (off: a has no working hours, and a page without hours cannot be on)
      await q(
        "insert into public.booking_pages (organization_id, user_id, title, meeting_type_id, is_active) select $1, $2, 'דף של א', t.id, false from public.meeting_types t where t.organization_id = $1 order by t.position limit 1",
        [orgA, a.id],
      );
      // SEG-01: a static segment of A with A's lead in it
      ids.segmentA = (
        await q<{ id: string }>("insert into public.segments (organization_id, object_type, kind, name) values ($1, 'lead', 'static', 'סגמנט של א') returning id", [orgA])
      ).rows[0].id;
      await q("insert into public.segment_members (organization_id, segment_id, lead_id) values ($1, $2, $3)", [orgA, ids.segmentA, ids.leadA]);
      // RPT-03: a scheduled report of A with A's owner as its recipient (switched off, so the cron never queues it)
      ids.reportScheduleA = (
        await q<{ id: string }>("insert into public.report_schedules (organization_id, report_key, period, frequency, weekday, enabled) values ($1, 'revenue', 'last_7', 'weekly', 1, false) returning id", [orgA])
      ).rows[0].id;
      await q("insert into public.report_schedule_recipients (organization_id, schedule_id, user_id) values ($1, $2, $3)", [orgA, ids.reportScheduleA, a.id]);
      // RPT-04/RPT-05: a saved report of A on a dashboard of A
      ids.customReportA = (
        await q<{ id: string }>(`insert into public.custom_reports (organization_id, name, spec) values ($1, 'דוח של א', '{"object": "lead", "view": "table"}') returning id`, [orgA])
      ).rows[0].id;
      ids.dashboardA = (await q<{ id: string }>("insert into public.dashboards (organization_id, name) values ($1, 'לוח של א') returning id", [orgA])).rows[0].id;
      await q("insert into public.dashboard_widgets (organization_id, dashboard_id, report_id) values ($1, $2, $3)", [orgA, ids.dashboardA, ids.customReportA]);
      // LIB-01: a link item and a file item of A, with the file item's file (the categories are seeded)
      ids.libraryCategoryA = (await q<{ id: string }>("select id from public.library_categories where organization_id = $1 order by position limit 1", [orgA])).rows[0].id;
      await q("insert into public.library_items (organization_id, category_id, kind, title, url) values ($1, $2, 'link', 'קטלוג של א', 'https://a.example.com/catalog')", [
        orgA,
        ids.libraryCategoryA,
      ]);
      ids.libraryFileA = (await q<{ id: string }>("insert into public.library_items (organization_id, kind, title) values ($1, 'file', 'מצגת של א') returning id", [orgA])).rows[0].id;
      // EXP-01: an expense of A on A's deal, supplied by A's company, with its receipt (the categories are seeded)
      ids.expenseCategoryA = (await q<{ id: string }>("select id from public.expense_categories where organization_id = $1 order by position limit 1", [orgA])).rows[0].id;
      ids.expenseA = (
        await q<{ id: string }>(
          "insert into public.expenses (organization_id, spent_on, category_id, supplier_company_id, amount_agorot, vat_agorot, deal_id) values ($1, '2026-12-01', $2, $3, 11800, 1800, $4) returning id",
          [orgA, ids.expenseCategoryA, ids.companyA, ids.dealA],
        )
      ).rows[0].id;
      await q("insert into public.files (organization_id, expense_id, name, mime_type, size_bytes) values ($1, $2, 'קבלה.pdf', 'application/pdf', 10)", [orgA, ids.expenseA]);
      await q("insert into public.files (organization_id, library_item_id, name, mime_type, size_bytes) values ($1, $2, 'מצגת.pdf', 'application/pdf', 1000)", [
        orgA,
        ids.libraryFileA,
      ]);
      // SEG-03: a campaign cost of A
      await q("insert into public.campaign_costs (organization_id, campaign, month, amount_agorot) values ($1, 'קמפיין של א', '2026-10-01', 50000)", [orgA]);
      // ADS-02 .. ADS-04: A's switches (off) and a mapping
      await q("insert into public.ad_platform_settings (organization_id) values ($1)", [orgA]);
      await q("insert into public.ad_event_mappings (organization_id, platform, trigger_kind, event_name) values ($1, 'meta', 'deal_won', 'Converted')", [orgA]);
      // BIZ-02: a's business card (its form is made by the card's trigger)
      await q("insert into public.business_cards (organization_id, user_id, job_title) values ($1, $2, 'יועץ')", [orgA, a.id]);
      // BIZ-01: A's business page (its form is made by the page's trigger)
      await q("insert into public.business_pages (organization_id, is_active, about) values ($1, true, 'דף של א')", [orgA]);
      // BIZ-03: a QR code of A that opens A's form
      await q("insert into public.qr_codes (organization_id, name, target_kind, form_id) values ($1, 'שלט בחנות', 'form', $2)", [orgA, ids.formA]);
      // BIZ-03: a QR code of A that opens a link
      await q("insert into public.qr_codes (organization_id, name, target_kind, target_url) values ($1, 'ביקורות', 'url', 'https://a.example.com/')", [orgA]);
      // SPD-07: a site widget of A (its form is made by the widget's trigger)
      await q("insert into public.site_widgets (organization_id, name) values ($1, 'האתר של א')", [orgA]);
      // CMP-06: a landing page of A (key and quota by override, set above; its form is made by the page's trigger)
      await q("insert into public.landing_pages (organization_id, name, headline) values ($1, 'קמפיין של א', 'כותרת של א')", [orgA]);
      // INT-02: a provider connection of A (no secret yet)
      ids.integrationA = (
        await q<{ id: string }>("insert into public.integrations (organization_id, provider, external_id, name) values ($1, 'meta_lead_ads', '777000111', 'הדף של א') returning id", [orgA])
      ).rows[0].id;
      // CAP-11: a mapped Meta form on A's page (the default row is made with the connection)
      await q("insert into public.meta_lead_forms (organization_id, integration_id, meta_form_id, name) values ($1, $2, '555000111', 'טופס של א')", [orgA, ids.integrationA]);
      ids.productA = (
        await q<{ id: string }>("insert into public.products (organization_id, name, sku, price_agorot) values ($1, 'מוצר של א', 'A-1', 10000) returning id", [orgA])
      ).rows[0].id;
      // PRD-06: the product's cost, in its own table
      await q("insert into public.product_costs (organization_id, product_id, cost_agorot) values ($1, $2, 6000)", [orgA, ids.productA]);
      // PRD-01 follow-up: A's product image (a files row with product_id)
      await q("insert into public.files (organization_id, product_id, name, mime_type, size_bytes) values ($1, $2, 'תמונה.png', 'image/png', 10)", [orgA, ids.productA]);
      // PRD-09: a bundle of A made of A's product
      ids.bundleA = (
        await q<{ id: string }>("insert into public.products (organization_id, name, kind, price_agorot) values ($1, 'חבילה של א', 'bundle', 15000) returning id", [orgA])
      ).rows[0].id;
      await q("insert into public.product_bundle_items (organization_id, bundle_id, component_id, quantity) values ($1, $2, $3, 2)", [orgA, ids.bundleA, ids.productA]);
      ids.priceListA = (
        await q<{ id: string }>("insert into public.price_lists (organization_id, name, valid_from) values ($1, 'מחירון של א', '2026-01-01') returning id", [orgA])
      ).rows[0].id;
      await q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 9000)", [
        orgA,
        ids.priceListA,
        ids.productA,
      ]);
      // DLI-01: a product line on the deal (PRD-06: it gets a copy of the product's cost, deal_line_costs)
      ids.dealLineA = (
        await q<{ id: string }>(
          "insert into public.deal_lines (organization_id, deal_id, product_id, description, quantity, unit_price_agorot, price_source) values ($1, $2, $3, 'מוצר של א', 2, 10000, 'product') returning id",
          [orgA, ids.dealA, ids.productA],
        )
      ).rows[0].id;
      // and a free line, which has no cost yet
      ids.freeLineA = (
        await q<{ id: string }>("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot) values ($1, $2, 'שורה חופשית של א', 500) returning id", [
          orgA,
          ids.dealA,
        ])
      ).rows[0].id;
      await q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'sms', 'granted', 'manual', 'בשיחה')", [orgA, ids.leadA]);
      // QUO-01: a draft quote on the deal, with a line
      ids.quoteA = (await q<{ id: string }>("insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה של א', $2) returning id", [orgA, ids.dealA])).rows[0].id;
      await q("insert into public.quote_lines (organization_id, quote_id, name, unit_price_agorot) values ($1, $2, 'שורה של א', 1000)", [orgA, ids.quoteA]);
      // GAP-09
      await q("insert into public.quote_payment_steps (organization_id, quote_id, name, percent_bp, milestone) values ($1, $2, 'מקדמה', 3000, 'בחתימה')", [orgA, ids.quoteA]);
      // QUO-04: a template with a product line
      ids.templateA = (await q<{ id: string }>("insert into public.quote_templates (organization_id, name) values ($1, 'תבנית של א') returning id", [orgA])).rows[0].id;
      await q("insert into public.quote_template_lines (organization_id, template_id, product_id, name) values ($1, $2, $3, 'מוצר של א')", [orgA, ids.templateA, ids.productA]);
      await q("insert into public.member_leaves (organization_id, user_id, starts_on, ends_on) values ($1, $2, current_date + 40, current_date + 41)", [orgA, a.id]);
      await q(`insert into public.card_layouts (organization_id, object_type, groups) values ($1, 'lead', '[{"title": "קשר", "columns": 2, "fields": ["phone", "email"]}]')`, [orgA]);
      // LEAD-05
      await q("insert into public.lead_score_rules (organization_id, field, op, points) values ($1, 'email', 'filled', 5)", [orgA]);
      // CAP-08: weights need no plan key, nor does a rule that is switched off
      await q("insert into public.lead_distribution_settings (organization_id, weights) values ($1, $2)", [orgA, JSON.stringify({ [a.id]: 2 })]);
      await q(
        "insert into public.lead_routing_rules (organization_id, is_active, product_id, team_id) values ($1, false, $2, (select id from public.teams where organization_id = $1 limit 1))",
        [orgA, ids.productA],
      );
    });
    // ADS-04: a pulled spend row of A (server-written)
    await asAdmin((q) =>
      q("insert into public.ad_spend_days (organization_id, platform, day, campaign_ref, campaign_name, cost_agorot) values ($1, 'meta', current_date, 'fbc-1', 'קמפיין של א', 5000)", [orgA]),
    );
    // PRM-01: a member of org A with an extra permission
    const helper = await createUser("alice-helper");
    await asAdmin(async (q) => {
      await q("insert into public.memberships (organization_id, user_id, role) values ($1, $2, 'member')", [orgA, helper.id]);
    });
    await asUser(a.id, (q) => q("select public.set_member_permissions($1, $2, '{export}')", [orgA, helper.id]));
    // FLD-11: a validation rule of A, switched off so it judges no save in these tests
    await asAdmin((q) =>
      q("insert into public.validation_rules (organization_id, object_type, conditions, message, is_active) values ($1, 'lead', '[{\"field\": \"builtin:phone\", \"op\": \"empty\"}]', 'כלל של א', false)", [orgA]),
    );
    // BRN-01: a branch of A and A's owner's default branch (the superuser writes, no plan key asked)
    await asAdmin(async (q) => {
      ids.branchA = (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'סניף של א') returning id", [orgA])).rows[0].id;
      await q("insert into public.member_default_branches (organization_id, user_id, branch_id) values ($1, $2, $3)", [orgA, a.id, ids.branchA]);
      // CAL-15 (owner (614) ב): a team-page opt-out row of A (the superuser writes; a person writes only their own as a manager)
      await q("insert into public.booking_team_optouts (organization_id, user_id) values ($1, $2)", [orgA, a.id]);
      // PRJ-01 / PRJ-04: a project of A (stages and templates are seeded; its "created" timeline line comes with it) and an
      // hour entry on it (the superuser writes, no plan key asked)
      ids.projectA = (await q<{ id: string }>("insert into public.projects (organization_id, name, deal_id, owner_id) values ($1, 'פרויקט של א', $2, $3) returning id", [orgA, ids.dealA, a.id])).rows[0].id;
      // FLD-13: a custom object type of A and a record of it on A's contact (the superuser writes, no plan key asked)
      ids.customTypeA = (await q<{ id: string }>("insert into public.custom_object_types (organization_id, name_singular, name_plural) values ($1, 'נכס', 'נכסים') returning id", [orgA])).rows[0].id;
      await q("insert into public.custom_object_records (organization_id, object_type_id, title, contact_id, owner_id) values ($1, $2, 'נכס של א', $3, $4)", [orgA, ids.customTypeA, ids.contactA, a.id]);
      await q("insert into public.time_entries (organization_id, user_id, project_id, minutes) values ($1, $2, $3, 30)", [orgA, a.id, ids.projectA]);
      // PRJ-05 (1019) ב: an hourly rate of A's owner (the superuser writes)
      await q("insert into public.member_hourly_rates (organization_id, user_id, rate_agorot, effective_from) values ($1, $2, 20000, '2026-01-01')", [orgA, a.id]);
      // CAL-17: a room of A booked by A's meeting (the superuser writes, no plan key asked)
      ids.resourceA = (await q<{ id: string }>("insert into public.calendar_resources (organization_id, name) values ($1, 'חדר של א') returning id", [orgA])).rows[0].id;
      await q("insert into public.meeting_resources (organization_id, meeting_id, resource_id) values ($1, $2, $3)", [orgA, ids.meetingA, ids.resourceA]);
      // PRM-04: a rule of A's pipeline
      await q("insert into public.pipeline_access (organization_id, pipeline_id, subject_kind, role, level) values ($1, $2, 'role', 'viewer', 'edit')", [orgA, ids.pipelineA]);
      // REC-12: A's lead shared with A's helper member (the superuser writes, no plan key asked)
      await q("insert into public.record_shares (organization_id, lead_id, user_id, level) values ($1, $2, $3, 'view')", [orgA, ids.leadA, helper.id]);
      // API-01: a key of A's owner (the superuser writes; people make keys only through api_key_create)
      await q("insert into public.api_keys (organization_id, user_id, name, key_prefix, objects) values ($1, $2, 'מפתח של א', 'mxz_live_AAAA', '{lead}')", [orgA, a.id]);
      // GAP-07: an external calendar of A's owner (the superuser writes; people only through external_calendar_add)
      await q("insert into public.external_calendars (organization_id, user_id, label, url_host) values ($1, $2, 'יומן של א', 'calendar.google.com')", [orgA, a.id]);
      // CHN-03: A's accountant invitation (the superuser writes; people only through accountant_access_*)
      await q("insert into public.accountant_access (organization_id, email, invited_by) values ($1, 'accountant-a@example.test', $2)", [orgA, a.id]);
      // RET-03: A's NPS settings and one score (the superuser writes, no plan key asked)
      await q("insert into public.nps_settings (organization_id, interval_months) values ($1, 3)", [orgA]);
      await q("insert into public.nps_responses (organization_id, contact_id, score) values ($1, $2, 9)", [orgA, ids.contactA]);
      // RET-03 follow-up (owner (976) ב): the customer's comment on that score (only the answer page writes it)
      await q("insert into public.nps_response_comments (organization_id, response_id, comment) select $1, r.id, 'הערה' from public.nps_responses r where r.organization_id = $1 limit 1", [orgA]);
      // RET-04: a referral link of A's contact on A's web form (the superuser writes, no plan key asked)
      await q("insert into public.referral_links (organization_id, contact_id, form_id) select $1, $2, f.id from public.forms f where f.organization_id = $1 limit 1", [orgA, ids.contactA]);
      // CMS-01 .. CMS-04: A's commission plan with a product rule, its member, a split of A's deal and an approved statement
      // (the superuser writes; people write plans without the plan key never, and statements only through the approval)
      ids.commissionPlanA = (await q<{ id: string }>("insert into public.commission_plans (organization_id, name, basis, kind, rate_bp) values ($1, 'עמלה של א', 'won_deal', 'percent_revenue', 1000) returning id", [orgA])).rows[0].id;
      await q("insert into public.commission_plan_rules (organization_id, plan_id, product_id, rate_bp) values ($1, $2, $3, 500)", [orgA, ids.commissionPlanA, ids.productA]);
      ids.categoryA = (await q<{ id: string }>("select id from public.product_categories where organization_id = $1 order by id limit 1", [orgA])).rows[0].id;
      await q("insert into public.commission_plan_members (organization_id, plan_id, user_id) values ($1, $2, $3)", [orgA, ids.commissionPlanA, a.id]);
      await q("insert into public.commission_splits (organization_id, deal_id, user_id, share_bp) values ($1, $2, $3, 1000)", [orgA, ids.dealA, a.id]);
      await q("insert into public.commission_statements (organization_id, user_id, month, plan_snapshot, items_agorot, adjustments_agorot, total_agorot) values ($1, $2, '2026-01-01', '{}', 0, 0, 0)", [orgA, a.id]);
      // API-04: a (switched-off) webhook of A and one delivery line (the superuser writes; people only through webhook_*)
      ids.webhookA = (await q<{ id: string }>("insert into public.webhooks (organization_id, name, url, events, is_active, disabled_at, disabled_reason, secret_hint) values ($1, 'יעד של א', 'https://hooks.example.co.il/a', '{lead.created}', false, now(), 'manual', 'whsec_AAAA') returning id", [orgA])).rows[0].id;
      await q("insert into public.webhook_deliveries (organization_id, webhook_id, event_type) values ($1, $2, 'webhook.test')", [orgA, ids.webhookA]);
      // TKT-01 .. TKT-04: A holds the tickets and knowledge base keys (off in every plan); a ticket, its category and target
      // are seeded or written here; an article of A
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"tickets\": true, \"knowledge_base\": true}' where organization_id = $1", [orgA]);
      ids.ticketCategoryA = (await q<{ id: string }>("select id from public.ticket_categories where organization_id = $1 order by position limit 1", [orgA])).rows[0].id;
      ids.ticketA = (await q<{ id: string }>("insert into public.tickets (organization_id, subject, owner_id, contact_id, category_id) values ($1, 'פנייה של א', $2, $3, $4) returning id", [orgA, a.id, ids.contactA, ids.ticketCategoryA])).rows[0].id;
      // owner (938) ב: a reply logged on A's ticket
      await q("insert into public.ticket_replies (organization_id, ticket_id, body) values ($1, $2, 'תשובה של א')", [orgA, ids.ticketA]);
      // TKT-05: the customer's score on A's ticket and its comment (only the answer page writes them)
      await q("insert into public.ticket_survey_responses (organization_id, ticket_id, score) values ($1, $2, 4)", [orgA, ids.ticketA]);
      await q("insert into public.ticket_survey_comments (organization_id, response_id, comment) select $1, r.id, 'הערה' from public.ticket_survey_responses r where r.organization_id = $1 limit 1", [orgA]);
      ids.kbCategoryA = (await q<{ id: string }>("select id from public.kb_categories where organization_id = $1 order by position limit 1", [orgA])).rows[0].id;
      await q("insert into public.kb_articles (organization_id, title, body, category_id, is_published) values ($1, 'מאמר של א', 'תוכן', $2, true)", [orgA, ids.kbCategoryA]);
      // FSM-01: an asset of A on A's contact (the superuser writes, no plan key asked)
      ids.assetA = (await q<{ id: string }>("insert into public.assets (organization_id, name, contact_id) values ($1, 'נכס של א', $2) returning id", [orgA, ids.contactA])).rows[0].id;
      // FSM-02: a service call of A on that asset (the types are seeded; the superuser writes, no plan key asked)
      ids.serviceCallTypeA = (await q<{ id: string }>("select id from public.service_call_types where organization_id = $1 order by position limit 1", [orgA])).rows[0].id;
      await q("insert into public.service_calls (organization_id, type_id, asset_id, contact_id, description) values ($1, $2, $3, $4, 'קריאה של א')", [orgA, ids.serviceCallTypeA, ids.assetA, ids.contactA]);
      // PRM-03: a custom role of A (the superuser writes, no plan key asked)
      ids.customRoleA = (await q<{ id: string }>("insert into public.custom_roles (organization_id, name, base_role, scopes) values ($1, 'תפקיד של א', 'member', '{\"lead\": {\"view\": \"own\"}}') returning id", [orgA])).rows[0].id;
    });
    // QUO-09: a customer's decision is written only by public.quote_public_decide (no client grant)
    await asAdmin((q) =>
      q("insert into public.quote_decisions (organization_id, quote_id, decision, content_sha256, ip) values ($1, $2, 'rejected', repeat('0', 64), '203.0.113.7')", [orgA, ids.quoteA]),
    );
    // DOC-16: a line of A's invoice provider sync log (written only by the server's triggers; no client write grant)
    await asAdmin((q) => q("insert into public.invoice_provider_events (organization_id, provider, kind, day) values ($1, 'fake', 'connected', current_date)", [orgA]));
    // AI-02: a usage line of A (written only by public.ai_credit_take; no client write grant)
    await asAdmin((q) => q("insert into public.ai_usage_log (organization_id, user_id, action, credits, month) values ($1, $2, 'record_summary', 1, current_date)", [orgA, a.id]));
    // DOC-11: a document of A's provider waiting to be assigned (written only by the pull's definers; no client write grant)
    await asAdmin((q) => q("insert into public.invoice_document_inbox (organization_id, provider, provider_document_id, doc_type, number, doc_date, amount_agorot) values ($1, 'fake', 'fake_doc_tenant', 'tax_invoice', '1', '2026-11-01', 100)", [orgA]));
    // QUO-10: the customer opened A's quote (written by the server only)
    await asAdmin((q) => q("insert into public.quote_views (organization_id, quote_id) values ($1, $2)", [orgA, ids.quoteA]));
    // APR-01 / APR-02: an approval rule of A (switched off, so it asks nothing in these tests) and a request for A's quote
    // (written only by the approval RPCs; no client write grant)
    await asAdmin(async (q) => {
      await q(
        "insert into public.approval_rules (organization_id, kind, threshold_bp, approver_kind, is_active) values ($1, 'quote_discount', 1000, 'team_manager', false)",
        [orgA],
      );
      await q(
        "insert into public.approval_requests (organization_id, quote_id, requested_by, fingerprint, steps) values ($1, $2, $3, repeat('0', 64), '[]')",
        [orgA, ids.quoteA, a.id],
      );
    });
    // PRV-05: the record view log (written by the server only)
    await asAdmin((q) => q("insert into public.record_views (organization_id, user_id, entity_type, entity_id, kind, hour) values ($1, $2, 'lead', $3, 'card', date_trunc('hour', now()))", [orgA, a.id, ids.leadA]));
    // FLD-12 (542) ב, (543) ב: A's stored computed values of its lead and their state (written by the server only)
    await asAdmin(async (q) => {
      await q("insert into public.computed_field_states (organization_id, object_type) values ($1, 'lead') on conflict do nothing", [orgA]);
      await q("insert into public.stored_formula_values (organization_id, object_type, lead_id) values ($1, 'lead', $2) on conflict do nothing", [orgA, ids.leadA]);
      await q("insert into public.stored_rollup_values (organization_id, object_type, lead_id) values ($1, 'lead', $2) on conflict do nothing", [orgA, ids.leadA]);
    });
    // LIB-02: a library link sent to A's lead (written only by public.library_link_create; no client write grant)
    await asAdmin((q) =>
      q("insert into public.library_links (organization_id, library_item_id, lead_id) values ($1, $2, $3)", [orgA, ids.libraryFileA, ids.leadA]),
    );
    // PRK-02: a privacy request to A (written only by public.privacy_request_submit; no client insert grant)
    await asAdmin((q) =>
      q("insert into public.privacy_requests (organization_id, request_type, requester_name, contact_kind, contact_value, target_date) values ($1, 'access', 'פונה', 'email', 'p@example.com', current_date + 30)", [orgA]),
    );
    // MSG-03: a message sent to A's contact (written by the server only)
    await asAdmin((q) =>
      q("insert into public.messages (organization_id, contact_id, channel, direction, status) values ($1, $2, 'sms', 'outbound', 'sent')", [orgA, ids.contactA]),
    );
    // CMP-01: a campaign of A to its static segment, with A's lead as a recipient (the plan key is off in every plan, so the
    // server writes them; recipients have no client write grant at all)
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"campaigns\": true}' where organization_id = any($1::uuid[])", [[orgA, orgB]]);
      ids.campaignA = (
        await q<{ id: string }>("insert into public.campaigns (organization_id, name, channel, segment_id) values ($1, 'קמפיין של א', 'email', $2) returning id", [orgA, ids.segmentA])
      ).rows[0].id;
      await q("insert into public.campaign_recipients (organization_id, campaign_id, lead_id) values ($1, $2, $3)", [orgA, ids.campaignA, ids.leadA]);
      // CMP-04: a sequence of A with A's lead enrolled (enrollments have no client write grant at all)
      ids.sequenceA = (
        await q<{ id: string }>("insert into public.sequences (organization_id, name, object_type) values ($1, 'רצף של א', 'lead') returning id", [orgA])
      ).rows[0].id;
      await q("insert into public.sequence_enrollments (organization_id, sequence_id, lead_id) values ($1, $2, $3)", [orgA, ids.sequenceA, ids.leadA]);
    });
    // WA-03: the text of a WhatsApp message from A's contact (written by the server only)
    await asAdmin(async (q) => {
      const message = (
        await q<{ id: string }>(
          "insert into public.messages (organization_id, contact_id, channel, direction, status, provider, provider_message_id) values ($1, $2, 'whatsapp', 'inbound', 'received', 'whatsapp_cloud', 'wamid.TENANT') returning id",
          [orgA, ids.contactA],
        )
      ).rows[0].id;
      await q("insert into public.whatsapp_messages (organization_id, message_id, contact_id, direction, message_type, body) values ($1, $2, $3, 'inbound', 'text', 'שלום')", [orgA, message, ids.contactA]);
    });
    // EML-04 / CAP-14: the text of an inbound email of A's contact (written by the server only)
    await asAdmin(async (q) => {
      const message = (
        await q<{ id: string }>(
          "insert into public.messages (organization_id, contact_id, channel, direction, status, provider, provider_message_id) values ($1, $2, 'email', 'inbound', 'received', 'fake_inbound', 'email.TENANT') returning id",
          [orgA, ids.contactA],
        )
      ).rows[0].id;
      await q("insert into public.email_messages (organization_id, message_id, contact_id, direction, subject, body) values ($1, $2, $3, 'inbound', 'נושא', 'שלום')", [orgA, message, ids.contactA]);
    });
    // ECM-03: the text of a site chat message of A's contact (written by the server only)
    await asAdmin(async (q) => {
      const message = (
        await q<{ id: string }>("insert into public.messages (organization_id, contact_id, channel, direction, status) values ($1, $2, 'site', 'inbound', 'received') returning id", [
          orgA,
          ids.contactA,
        ])
      ).rows[0].id;
      await q("insert into public.site_chat_messages (organization_id, message_id, contact_id, body) values ($1, $2, $3, 'שלום מהאתר')", [orgA, message, ids.contactA]);
    });
    // WA-04: a WhatsApp template of A (sent through Meta; owners/admins write, the server sets its status)
    await asAdmin((q) =>
      q("insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) values ($1, 'tenant_template', 'he', 'utility', 'שלום {{1}}')", [orgA]),
    );
    // PKG-01, PKG-02: a punch card of A's contact and one entry used on it (written only by the punch_card_* functions
    // and the meetings trigger; no client write grant)
    await asAdmin(async (q) => {
      const product = (
        await q<{ id: string }>("insert into public.products (organization_id, name, kind, punch_entries) values ($1, 'כרטיסייה של א', 'punch_card', 10) returning id", [orgA])
      ).rows[0].id;
      ids.punchCardA = (
        await q<{ id: string }>(
          "insert into public.punch_cards (organization_id, contact_id, product_id, name, entries_total, status, activated_at) values ($1, $2, $3, 'כרטיסייה של א', 10, 'active', now()) returning id",
          [orgA, ids.contactA, product],
        )
      ).rows[0].id;
      await q("insert into public.punch_card_uses (organization_id, card_id, used_on) values ($1, $2, current_date)", [orgA, ids.punchCardA]);
    });
    // CNS-06: a blocklist entry of A (written only by consent_blocklist_add; no client write grant)
    await asAdmin((q) =>
      q("insert into public.consent_blocklist (organization_id, kind, channel, address_hash, reason) values ($1, 'phone', 'sms', repeat('a', 64), 'other')", [orgA]),
    );
    // ORD-01: a draft order on A's deal, with a line (both businesses have the plan's orders key)
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"orders\": true}' where organization_id = any($1::uuid[])", [[orgA, orgB]]),
    );
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"order_delivery\": true}' where organization_id = any($1::uuid[])", [[orgA, orgB]]),
    );
    await asUser(a.id, async (q) => {
      ids.orderA = (await q<{ id: string }>("insert into public.orders (organization_id, deal_id, contact_id, notes) values ($1, $2, $3, 'הזמנה של א') returning id", [orgA, ids.dealA, ids.contactA])).rows[0].id;
      await q("insert into public.order_lines (organization_id, order_id, name, unit_price_agorot) values ($1, $2, 'שורה של א', 1000)", [orgA, ids.orderA]);
      // ORD-04
      await q("insert into public.order_payment_steps (organization_id, order_id, name, percent_bp, milestone) values ($1, $2, 'מקדמה', 3000, 'באישור')", [orgA, ids.orderA]);
      // ORD-07: a numbered order of A with a delivery and its line
      ids.shippedOrderA = (await q<{ id: string }>("insert into public.orders (organization_id, deal_id, contact_id) values ($1, $2, $3) returning id", [orgA, ids.dealA, ids.contactA])).rows[0].id;
      ids.shippedOrderLineA = (
        await q<{ id: string }>("insert into public.order_lines (organization_id, order_id, name, unit_price_agorot, quantity) values ($1, $2, 'שורה למשלוח', 1000, 5) returning id", [orgA, ids.shippedOrderA])
      ).rows[0].id;
      await q("select public.order_confirm($1, $2)", [orgA, ids.shippedOrderA]);
      ids.deliveryA = (
        await q<{ id: string }>("insert into public.order_deliveries (organization_id, order_id, carrier) values ($1, $2, 'שליחים א') returning id", [orgA, ids.shippedOrderA])
      ).rows[0].id;
      await q("insert into public.order_delivery_lines (organization_id, delivery_id, order_line_id, quantity) values ($1, $2, $3, 2)", [orgA, ids.deliveryA, ids.shippedOrderLineA]);
      // DOC-01
      ids.documentA = (
        await q<{ id: string }>("insert into public.accounting_documents (organization_id, deal_id, doc_type, number, amount_agorot) values ($1, $2, 'receipt', 'A-1', 1000) returning id", [
          orgA,
          ids.dealA,
        ])
      ).rows[0].id;
      // DOC-02: a line, written with its document (same transaction)
      await q("insert into public.accounting_document_lines (organization_id, document_id, description, unit_price_agorot) values ($1, $2, 'שורה של א', 1000)", [orgA, ids.documentA]);
      // DOC-01 follow-up: the document's file (its one subject is the document)
      await q("insert into public.files (organization_id, accounting_document_id, name, mime_type, size_bytes) values ($1, $2, 'קבלה.pdf', 'application/pdf', 1000)", [
        orgA,
        ids.documentA,
      ]);
      // PAY-01
      ids.paymentA = (
        await q<{ id: string }>("insert into public.payments (organization_id, deal_id, amount_agorot, method, reference) values ($1, $2, 1000, 'cash', 'A-1') returning id", [
          orgA,
          ids.dealA,
        ])
      ).rows[0].id;
      // PAY-01 follow-up: the payment's file (its one subject is the payment)
      await q("insert into public.files (organization_id, payment_id, name, mime_type, size_bytes) values ($1, $2, 'אישור.pdf', 'application/pdf', 1000)", [orgA, ids.paymentA]);
      // PAY-02: a tax invoice on the same deal, and part of the payment allocated to it
      ids.invoiceA = (
        await q<{ id: string }>("insert into public.accounting_documents (organization_id, deal_id, doc_type, number, amount_agorot) values ($1, $2, 'tax_invoice', 'A-INV', 1000) returning id", [
          orgA,
          ids.dealA,
        ])
      ).rows[0].id;
      await q("insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, 500)", [orgA, ids.paymentA, ids.invoiceA]);
      // PAY-08: part of the payment refunded
      await q("insert into public.payment_refunds (organization_id, payment_id, amount_agorot, method) values ($1, $2, 100, 'cash')", [orgA, ids.paymentA]);
      // LNK-02: a payment link for a free amount on A's contact
      ids.paymentLinkA = (
        await q<{ id: string }>(
          "insert into public.payment_links (organization_id, contact_id, amount_agorot, expires_on, provider) values ($1, $2, 1000, current_date + 1, 'fake') returning id",
          [orgA, ids.contactA],
        )
      ).rows[0].id;
      // GAP-12: a negative opening balance of A's contact, offset against a tax invoice of the contact
      ids.openingCreditA = (
        await q<{ id: string }>("select public.opening_balance_set($1, $2, null, -800, '2026-01-01') as id", [orgA, ids.contactA])
      ).rows[0].id;
      ids.contactInvoiceA = (
        await q<{ id: string }>("insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'tax_invoice', 'A-INV-C', 1000) returning id", [
          orgA,
          ids.contactA,
        ])
      ).rows[0].id;
      await q("insert into public.opening_credit_allocations (organization_id, credit_document_id, document_id, amount_agorot) values ($1, $2, $3, 300)", [
        orgA,
        ids.openingCreditA,
        ids.contactInvoiceA,
      ]);
      // COL-05
      await q("insert into public.customer_holds (organization_id, contact_id, reason) values ($1, $2, 'חוב פתוח')", [orgA, ids.contactA]);
      // COL-03
      await q("insert into public.payment_promises (organization_id, document_id, promised_date, note) values ($1, $2, current_date + 5, 'יעביר בשבוע הבא')", [orgA, ids.invoiceA]);
      // COL-03 (1) ג: a promise on the whole company, covering its open documents (the server writes the covered set)
      await q("insert into public.payment_promises (organization_id, company_id, promised_date) values ($1, $2, current_date + 9)", [orgA, ids.companyA]);
    });
    // PL-04: a special price of A's contact on A's product (the plan key is off in every plan; turned on here)
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"customer_prices\": true, \"coupons\": true}' where organization_id = any($1::uuid[])", [[orgA, orgB]]),
    );
    await asUser(a.id, async (q) => {
      await q("insert into public.customer_prices (organization_id, product_id, contact_id, price_agorot) values ($1, $2, $3, 900)", [orgA, ids.productA, ids.contactA]);
      // DSC-03: a coupon of A
      await q("insert into public.coupons (organization_id, code, name, discount_bp) values ($1, 'SALE10', 'מבצע', 1000)", [orgA]);
    });
    // SUB-01..05: a recurring billing of A's contact with a line, a cycle (server written) and its history (written by triggers)
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"recurring_billing\": true}' where organization_id = any($1::uuid[])", [[orgA, orgB]]),
    );
    await asUser(a.id, async (q) => {
      ids.billingA = (
        await q<{ id: string }>("insert into public.recurring_billings (organization_id, contact_id, name, cycle, start_date, billing_day) values ($1, $2, 'ריטיינר של א', 'monthly', current_date, 1) returning id", [orgA, ids.contactA])
      ).rows[0].id;
      await q("insert into public.recurring_billing_lines (organization_id, billing_id, description, unit_price_agorot) values ($1, $2, 'שורה של א', 1000)", [orgA, ids.billingA]);
    });
    await asAdmin((q) =>
      q("insert into public.recurring_billing_cycles (organization_id, billing_id, cycle_on, period_end, net_agorot, vat_agorot, total_agorot) values ($1, $2, current_date - 31, current_date - 1, 1000, 0, 1000)", [orgA, ids.billingA]),
    );
    // PLB-01: two checklist items on A's deal's stage (one ticked on the deal); the plan key is opened for both businesses
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"stage_checklists\": true}' where organization_id = any($1::uuid[])", [[orgA, orgB]]),
    );
    await asUser(a.id, async (q) => {
      ids.dealStageA = (await q<{ stage_id: string }>("select stage_id from public.deals where id = $1", [ids.dealA])).rows[0].stage_id;
      ids.checklistItemA = (
        await q<{ id: string }>("insert into public.stage_checklist_items (organization_id, stage_id, label) select $1, d.stage_id, 'פריט של א' from public.deals d where d.id = $2 returning id", [orgA, ids.dealA])
      ).rows[0].id;
      ids.checklistItem2A = (
        await q<{ id: string }>("insert into public.stage_checklist_items (organization_id, stage_id, label, position) select $1, d.stage_id, 'פריט שני של א', 1 from public.deals d where d.id = $2 returning id", [orgA, ids.dealA])
      ).rows[0].id;
      await q("insert into public.deal_stage_checks (organization_id, deal_id, item_id) values ($1, $2, $3)", [orgA, ids.dealA, ids.checklistItemA]);
    });
    // SUB-06..08: A's billing's automatic charge (server-written): its method and one charge of the cycle
    await asAdmin(async (q) => {
      await q("insert into public.recurring_charge_methods (organization_id, billing_id, provider) values ($1, $2, 'fake') on conflict do nothing", [orgA, ids.billingA]);
      await q(
        "insert into public.recurring_charges (organization_id, billing_id, cycle_id, attempt, amount_agorot, provider, run_on) select $1, $2, c.id, 1, 1000, 'fake', current_date from public.recurring_billing_cycles c where c.billing_id = $2 limit 1 on conflict do nothing",
        [orgA, ids.billingA],
      );
    });
    // PAY-03: the server's row of A's payment on A's company (kept by triggers; no client grant)
    await asAdmin((q) =>
      q(
        "insert into public.payment_credit_companies (organization_id, payment_id, company_id, credit_agorot) values ($1, $2, $3, 500) on conflict (organization_id, payment_id, company_id) do nothing",
        [orgA, ids.paymentA, ids.companyA],
      ),
    );
    await asAdmin((q) =>
      q(
        "insert into public.customer_credit_totals (organization_id, company_id, credit_agorot) values ($1, $2, 500) on conflict (organization_id, company_id) do nothing",
        [orgA, ids.companyA],
      ),
    );
    // BAL-02: the server's debt rows of A's invoice and A's company total (kept by triggers; no client grant)
    await asAdmin((q) =>
      q(
        "insert into public.debt_document_customers (organization_id, document_id, company_id, balance_agorot) values ($1, $2, $3, 500) on conflict (organization_id, document_id, company_id) do nothing",
        [orgA, ids.contactInvoiceA, ids.companyA],
      ),
    );
    await asAdmin((q) =>
      q(
        "insert into public.customer_debt_totals (organization_id, company_id, open_agorot) values ($1, $2, 500) on conflict (organization_id, company_id) do nothing",
        [orgA, ids.companyA],
      ),
    );
    // ORD-05: a customer's answer on an order is written only by public.order_public_decide (no client grant)
    await asAdmin((q) =>
      q("insert into public.order_decisions (organization_id, order_id, decision, content_sha256, ip) values ($1, $2, 'rejected', repeat('0', 64), '203.0.113.7')", [orgA, ids.orderA]),
    );
    // APR (owner (572) ב): approval requests of A's order and deal (written only by the approval RPCs)
    await asAdmin(async (q) => {
      await q("insert into public.approval_requests (organization_id, subject_type, order_id, requested_by, fingerprint, steps) values ($1, 'order', $2, $3, repeat('0', 64), '[]')", [
        orgA,
        ids.orderA,
        a.id,
      ]);
      await q("insert into public.approval_requests (organization_id, subject_type, deal_id, requested_by, fingerprint, steps) values ($1, 'deal', $2, $3, repeat('0', 64), '[]')", [
        orgA,
        ids.dealA,
        a.id,
      ]);
    });
    // SGN-02: a document sent for signature and its signature are written only by the definer functions (no client grant)
    ids.signatureDocA = await asAdmin(async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.signature_documents (organization_id, contact_id, title, body, content_sha256) values ($1, $2, 'מסמך', 'טקסט', repeat('0', 64)) returning id",
          [orgA, ids.contactA],
        )
      ).rows[0].id,
    );
    await asAdmin((q) =>
      q(
        "insert into public.signature_signatures (organization_id, document_id, signer_name, signature_kind, wording_version, content_sha256) values ($1, $2, 'חותם', 'typed', 'v1', repeat('0', 64))",
        [orgA, ids.signatureDocA],
      ),
    );
    await asService((q) =>
      q("select public.intake_submit($1, 'form', $2)", [ids.formTokenA, JSON.stringify({ full_name: "פונה מהאתר", phone: "050-7654321" })]),
    );
    await asAdmin((q) => q("select app.process_outbox(5000)"));
    // PKG-05: a class of A with A's contact on it (made as the server, triggers off: the plan key is not A's)
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      const klass = (ids.classA = (
        await q<{ id: string }>(
          "insert into public.meetings (organization_id, title, starts_at, ends_at, capacity, buffer_before_minutes, buffer_after_minutes) values ($1, 'שיעור של א', now() + interval '2 days', now() + interval '2 days 1 hour', 5, 0, 0) returning id",
          [orgA],
        )
      ).rows[0].id);
      await q("insert into public.class_enrollments (organization_id, meeting_id, contact_id) values ($1, $2, $3)", [orgA, klass, ids.contactA]);
    });
    // PKG-04: A's cancellation policy and an event on A's meeting (server written)
    await asAdmin(async (q) => {
      await q("insert into public.cancellation_policies (organization_id, late_hours) values ($1, 12)", [orgA]);
      await q("insert into public.meeting_policy_events (organization_id, meeting_id, kind, action) values ($1, $2, 'late_cancel', 'fee')", [orgA, ids.meetingA]);
    });
    // CAL-16: a waitlist entry of A's lead on A's booking page (made by the server only)
    await asAdmin((q) =>
      q("insert into public.booking_waitlist_entries (organization_id, page_id, wanted_on, lead_id) select $1, b.id, current_date, $2 from public.booking_pages b where b.organization_id = $1 limit 1", [orgA, ids.leadA]),
    );
  });

  const tenantTables = [
    "memberships",
    "teams",
    "invitations",
    "subscriptions",
    "org_usage",
    "pipelines",
    "stages",
    "lead_statuses",
    "lead_sources",
    "tags",
    "companies",
    "contacts",
    "leads",
    "deals",
    "activities",
    "tasks",
    "field_definitions",
    "audit_log",
    "forms",
    "form_submissions",
    "automations",
    "automation_runs",
    "import_jobs",
    "support_access_grants",
    "files",
    "list_preferences",
    // USR-11 / WAB-03
    "digest_settings",
    "record_followers",
    "meetings",
    "meeting_participants",
    "disqualify_reasons",
    "org_calendar_settings",
    "org_document_settings",
    // QUO-05
    "quote_designs",
    // FLD-10
    "org_terms",
    // LEAD-08
    "org_modules",
    // CON-11
    "customer_status_settings",
    // PKG-03
    "punch_card_alert_settings",
    // MNY-04
    "anomaly_alert_settings",
    // DOC-05
    "invoice_provider_settings",
    // DOC-16: the connection's sync log
    "invoice_provider_events",
    // DOC-11: documents to assign
    "invoice_document_inbox",
    // RET-02
    "review_request_settings",
    // HEB-09
    "org_sending_pauses",
    // USR-15
    "org_sign_in_hours",
    // MSG-06
    "org_message_settings",
    // PRK-06
    "org_privacy_settings",
    // AI-01 / AI-02
    "ai_settings",
    "ai_usage_log",
    "org_bank_details",
    // CAP-10
    "lead_response_settings",
    // QUO-03
    "number_sequences",
    "record_type_options",
    "contact_channels",
    // CON-05
    "contact_companies",
    // CON-06 (the types are seeded for every new organization)
    "contact_relation_types",
    "contact_relations",
    "plan_waitlist",
    "consents",
    // seeded for every new organization (WA-01)
    "whatsapp_templates",
    // MSG-02, also seeded
    "message_templates",
    // SGN-01, also seeded
    "document_templates",
    // FLD-11
    "validation_rules",
    // BRN-01
    "branches",
    "member_default_branches",
    // PRJ-01..PRJ-04 (stages and templates are seeded)
    "project_stages",
    "project_templates",
    "projects",
    // FLD-13
    "custom_object_types",
    "custom_object_records",
    "project_events",
    "time_entries",
    // PRJ-05 (1019) ב
    "member_hourly_rates",
    // CAL-17
    "calendar_resources",
    "meeting_resources",
    // FSM-01
    "assets",
    // FSM-02 (the types are seeded for every new organization)
    "service_call_types",
    "service_calls",
    // CAL-15
    "booking_team_optouts",
    // PRM-03
    "custom_roles",
    // PRM-04
    "pipeline_access",
    // REC-12
    "record_shares",
    // API-01
    "api_keys",
    // CHN-03
    "accountant_access",
    // RET-03
    "nps_settings",
    "nps_responses",
    "nps_response_comments",
    // RET-04
    "referral_links",
    // CMS-01 .. CMS-04
    "commission_plans",
    "commission_plan_rules",
    "commission_plan_members",
    "commission_splits",
    "commission_statements",
    // TKT-01 .. TKT-04 (the lists and targets are seeded for every new organization)
    "ticket_categories",
    "tickets",
    "ticket_targets",
    "ticket_canned_replies",
    // owner (938) ב: the reply log
    "ticket_replies",
    // TKT-05
    "ticket_survey_responses",
    "ticket_survey_comments",
    "kb_categories",
    "kb_articles",
    // API-04
    "webhooks",
    "webhook_deliveries",
    // APR-01 / APR-02
    "approval_rules",
    "approval_requests",
    // BIZ-05, also seeded
    "prefill_forms",
    // DEAL-03, also seeded
    "deal_loss_reasons",
    // CON-03 follow-up, also seeded
    "deal_contact_roles",
    // TASK-08, also seeded
    "activity_types",
    // CAL-08, also seeded
    "meeting_types",
    // CAL-10
    "booking_pages",
    // CAL-16
    "booking_waitlist_entries",
    // PKG-04
    "cancellation_policies",
    "meeting_policy_events",
    // PKG-05
    "class_enrollments",
    // SEG-01
    "segments",
    "segment_members",
    // CMP-01
    "campaigns",
    "campaign_recipients",
    // CMP-04
    "sequences",
    "sequence_enrollments",
    // RPT-03
    "report_schedules",
    "report_schedule_recipients",
    // RPT-04/RPT-05
    "custom_reports",
    "dashboards",
    "dashboard_widgets",
    // SEG-03
    "campaign_costs",
    // LIB-01, the categories seeded
    "library_categories",
    // EXP-01, the categories seeded
    "expense_categories",
    "expenses",
    "library_items",
    // BIZ-02
    "business_cards",
    // BIZ-01
    "business_pages",
    // BIZ-03
    "qr_codes",
    // SPD-07
    "site_widgets",
    // CMP-06
    "landing_pages",
    // INT-02
    "integrations",
    // INT-03: the connection's sync log (its "created" line is written by the trigger when A's connection is made)
    "integration_events",
    // ADS-02 .. ADS-04
    "ad_platform_settings",
    "ad_event_mappings",
    "ad_spend_days",
    // PRV-05: the record view log
    "record_views",
    // GAP-07: a person's external calendar (only its person reads it)
    "external_calendars",
    // CAP-11
    "meta_lead_forms",
    // TASK-06
    "task_checklist_items",
    "checklist_templates",
    // PLB-01
    "stage_checklist_items",
    "deal_stage_checks",
    // PLB-02, seeded for every new organization
    "call_scripts",
    // GOL-01
    "goals",
    // PRD-04, seeded for every new organization
    "product_categories",
    "product_units",
    // PRD-01
    "products",
    // PRD-06
    "product_costs",
    // PL-01
    "price_lists",
    // PL-02
    "price_list_lines",
    // PRD-09
    "product_bundle_items",
    // DLI-01
    "deal_lines",
    // PRD-06 follow-up: a line's cost
    "deal_line_costs",
    // QUO-01
    "quotes",
    "quote_lines",
    "quote_payment_steps",
    // ORD-01
    "orders",
    "order_lines",
    // ORD-04
    "order_payment_steps",
    // ORD-07
    "order_deliveries",
    "order_delivery_lines",
    // PAY-01
    "payments",
    // COL-05
    "customer_holds",
    // PL-04
    "customer_prices",
    // DSC-03
    "coupons",
    // COL-03
    "payment_promises",
    "payment_promise_documents",
    // SUB-01..05
    "recurring_billings",
    "recurring_billing_lines",
    "recurring_billing_cycles",
    "recurring_billing_events",
    // SUB-06..08
    "recurring_charge_methods",
    "recurring_charges",
    // ORD-05
    "order_decisions",
    // SGN-02
    "signature_documents",
    "signature_signatures",
    // DOC-01
    "accounting_documents",
    // DOC-02
    "accounting_document_lines",
    // PAY-02
    "payment_allocations",
    // PAY-08
    "payment_refunds",
    // LNK-02
    "payment_links",
    // GAP-12
    "opening_credit_allocations",
    // PAY-03
    "payment_credit_companies",
    "customer_credit_totals",
    // BAL-02
    "debt_document_customers",
    "customer_debt_totals",
    // QUO-09
    "quote_decisions",
    // QUO-10
    "quote_views",
    // FLD-12
    "computed_field_states",
    "stored_formula_values",
    "stored_rollup_values",
    // LIB-02
    "library_links",
    // PRK-02
    "privacy_requests",
    // MSG-03
    "messages",
    // WA-03
    "whatsapp_messages",
    // EML-04 / CAP-14
    "email_messages",
    // ECM-03
    "site_chat_messages",
    // MSG-07 (the server makes the state of A's contact's conversation from its messages)
    "conversation_states",
    // WA-04
    "whatsapp_cloud_templates",
    // PKG-01, PKG-02
    "punch_cards",
    "punch_card_uses",
    // CNS-06
    "consent_blocklist",
    // QUO-04
    "quote_templates",
    "quote_template_lines",
    // DQL-01, seeded for every new organization
    "completeness_settings",
    // CAP-09
    "member_leaves",
    // LEAD-06
    "conversion_field_maps",
    // FLD-08
    "card_layouts",
    // LEAD-05
    "lead_score_rules",
    // CAP-08
    "lead_distribution_settings",
    "lead_routing_rules",
    // PRM-01
    "member_permissions",
    // USR-12
    "support_requests",
    // IMP-04
    "background_requests",
  ];
  // filled in by the "every table, every verb" test and re-checked for reads there
  const lateTables = ["team_members", "deal_contacts", "saved_views"];

  it("the owner sees their own rows (so a zero below means isolation, not a broken query)", async () => {
    await asUser(a.id, async (q) => {
      for (const table of tenantTables) {
        const n = await count(q, `select 1 from public.${table} where organization_id = $1`, [orgA]);
        expect(n, `alice should see rows in ${table}`).toBeGreaterThan(0);
      }
      expect(await count(q, "select 1 from public.organizations where id = $1", [orgA])).toBe(1);
    });
  });

  it("another organization sees none of them", async () => {
    await asUser(b.id, async (q) => {
      for (const table of tenantTables) {
        const n = await count(q, `select 1 from public.${table} where organization_id = $1`, [orgA]);
        expect(n, `bob must not see ${table} of org A`).toBe(0);
      }
      expect(await count(q, "select 1 from public.organizations where id = $1", [orgA])).toBe(0);
      expect(await count(q, "select 1 from public.profiles where id = $1", [a.id])).toBe(0);
      expect(await count(q, "select 1 from public.notifications")).toBe(0);
      // unfiltered: bob's whole view of the business tables is his own (empty) org
      for (const table of ["leads", "contacts", "companies", "deals", "tasks", "activities", "meetings", "meeting_participants"]) {
        expect(await count(q, `select 1 from public.${table}`), table).toBe(0);
      }
      expect(await count(q, "select 1 from public.organizations")).toBe(1);
    });
  });

  it("cannot insert rows into another organization", async () => {
    const lead = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'פולש')", [orgA, ids.statusA]),
      ),
    );
    expect(lead.code).toBe("42501");

    const contact = await pgError(
      asUser(b.id, (q) => q("insert into public.contacts (organization_id, first_name) values ($1, 'פולש')", [orgA])),
    );
    expect(contact.code).toBe("42501");

    const note = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.activities (organization_id, type, body, lead_id) values ($1, 'note', 'x', $2)", [orgA, ids.leadA]),
      ),
    );
    expect(note.code).toBe("42501");

    const pipeline = await pgError(
      asUser(b.id, (q) => q("insert into public.pipelines (organization_id, name) values ($1, 'x')", [orgA])),
    );
    expect(pipeline.code).toBe("42501");
  });

  it("cannot update or delete another organization's rows", async () => {
    await asUser(b.id, async (q) => {
      expect((await q("update public.leads set full_name = 'נפרץ' where id = $1", [ids.leadA])).rowCount).toBe(0);
      expect((await q("update public.deals set amount_agorot = 1 where id = $1", [ids.dealA])).rowCount).toBe(0);
      expect((await q("update public.organizations set name = 'נפרץ' where id = $1", [orgA])).rowCount).toBe(0);
      expect((await q("update public.memberships set role = 'admin' where organization_id = $1", [orgA])).rowCount).toBe(0);
      expect((await q("update public.leads set deleted_at = now() where id = $1", [ids.leadA])).rowCount).toBe(0);
      expect((await q("delete from public.leads where id = $1", [ids.leadA])).rowCount).toBe(0);
      expect((await q("delete from public.tags where id = $1", [ids.tagA])).rowCount).toBe(0);
      expect((await q("delete from public.memberships where organization_id = $1", [orgA])).rowCount).toBe(0);
    });
    const name = await asAdmin(async (q) =>
      (await q<{ full_name: string }>("select full_name from public.leads where id = $1", [ids.leadA])).rows[0].full_name,
    );
    expect(name).toBe("ישראל ישראלי");
  });

  it("cannot write to ANY table of another organization (every table, every verb)", async () => {
    // A no-op UPDATE and a DELETE aimed at org A's rows, per table. Zero rows
    // affected (or a permission error) is the only acceptable outcome.
    const noop: Record<string, string> = {
      organizations: "name = name",
      memberships: "is_available = is_available",
      teams: "name = name",
      team_members: "is_manager = is_manager",
      invitations: "revoked_at = revoked_at",
      pipelines: "name = name",
      stages: "name = name",
      lead_statuses: "name = name",
      lead_sources: "name = name",
      tags: "name = name",
      companies: "name = name",
      contacts: "first_name = first_name",
      leads: "full_name = full_name",
      deals: "name = name",
      deal_contacts: "role = role",
      activities: "body = body",
      tasks: "title = title",
      field_definitions: "label = label",
      saved_views: "name = name",
      forms: "name = name",
      form_submissions: "status = status",
      automations: "name = name",
      automation_runs: "status = status",
      import_jobs: "status = status",
      support_access_grants: "revoked_at = revoked_at",
      files: "name = name",
      list_preferences: "columns = columns",
      digest_settings: "send_at = send_at",
      // no update grant at all: a permission error is the expected outcome
      record_followers: "user_id = user_id",
      meetings: "title = title",
      // no update grant at all: a permission error is the expected outcome
      meeting_participants: "user_id = user_id",
      disqualify_reasons: "name = name",
      org_calendar_settings: "holidays_rest = holidays_rest",
      org_document_settings: "vat_status = vat_status",
      quote_designs: "show_logo = show_logo",
      // no delete grant at all: a permission error is the expected outcome for the delete
      org_terms: "contact_term = contact_term",
      // no delete grant at all: a permission error is the expected outcome for the delete
      org_modules: "leads_enabled = leads_enabled",
      // no delete grant at all: a permission error is the expected outcome for the delete
      customer_status_settings: "dormant_months = dormant_months",
      // no delete grant at all: a permission error is the expected outcome for the delete
      punch_card_alert_settings: "low_entries = low_entries",
      // no delete grant at all: a permission error is the expected outcome for the delete
      anomaly_alert_settings: "idle_rep_days = idle_rep_days",
      // no delete grant at all: a permission error is the expected outcome for the delete
      invoice_provider_settings: "locale = locale",
      // no client write grant at all (definer triggers write): a permission error is the expected outcome
      invoice_provider_events: "hits = hits",
      // no client write grant at all (definers write): a permission error is the expected outcome
      invoice_document_inbox: "number = number",
      review_request_settings: "delay_days = delay_days",
      // no delete grant at all: a permission error is the expected outcome for the delete
      org_sending_pauses: "reason = reason",
      // no delete grant at all: a permission error is the expected outcome for the delete
      org_sign_in_hours: "hours = hours",
      // no delete grant at all: a permission error is the expected outcome for the delete
      org_message_settings: "skip_rest_days = skip_rest_days",
      // no delete grant at all: a permission error is the expected outcome for the delete
      org_privacy_settings: "privacy_officer_id = privacy_officer_id",
      // no delete grant at all: a permission error is the expected outcome for the delete
      ai_settings: "enabled = enabled",
      // no client write grant at all (the ai_* functions write): a permission error is the expected outcome
      ai_usage_log: "credits = credits",
      // no client write grant at all (public.nps_public_submit writes): a permission error is the expected outcome
      nps_response_comments: "comment = comment",
      lead_response_settings: "target_minutes = target_minutes",
      // no delete grant at all: a permission error is the expected outcome for the delete
      number_sequences: "prefix = prefix",
      org_bank_details: "bank_name = bank_name",
      record_type_options: "name = name",
      contact_channels: "label = label",
      contact_companies: "title = title",
      contact_relation_types: "name = name",
      task_checklist_items: "title = title",
      checklist_templates: "name = name",
      stage_checklist_items: "label = label",
      call_scripts: "title = title",
      // PLB-01: no update grant at all (untick = delete): a permission error is the expected outcome
      deal_stage_checks: "created_at = created_at",
      ticket_categories: "name = name",
      tickets: "subject = subject",
      // no delete grant: a permission error is the expected outcome for the delete
      ticket_targets: "response_minutes = response_minutes",
      ticket_canned_replies: "name = name",
      // no update or delete grant at all (a log): a permission error is the expected outcome
      ticket_replies: "body = body",
      // no client write grant at all (public.ticket_survey_public_submit writes): a permission error is the expected outcome
      ticket_survey_responses: "score = score",
      ticket_survey_comments: "comment = comment",
      kb_categories: "name = name",
      kb_articles: "title = title",
      // no update grant at all: a permission error is the expected outcome
      contact_relations: "type_id = type_id",
      // no update or delete grant at all: a permission error is the expected outcome
      plan_waitlist: "plan_key = plan_key",
      // append-only (CNS-02): no update or delete grant, a permission error is the expected outcome
      consents: "state = state",
      whatsapp_templates: "name = name",
      message_templates: "name = name",
      document_templates: "name = name",
      validation_rules: "message = message",
      branches: "name = name",
      project_stages: "name = name",
      project_templates: "name = name",
      projects: "name = name",
      custom_object_types: "name_plural = name_plural",
      custom_object_records: "title = title",
      assets: "name = name",
      service_call_types: "name = name",
      service_calls: "status = status",
      // no update or delete grant at all (the server writes): a permission error is the expected outcome
      project_events: "kind = kind",
      time_entries: "minutes = minutes",
      member_hourly_rates: "rate_agorot = rate_agorot",
      calendar_resources: "name = name",
      // no update grant at all: a permission error is the expected outcome
      meeting_resources: "resource_id = resource_id",
      member_default_branches: "branch_id = branch_id",
      custom_roles: "name = name",
      pipeline_access: "level = level",
      record_shares: "level = level",
      api_keys: "name = name",
      external_calendars: "label = label",
      // CHN-03: no client write grant at all (the definers write): a permission error is the expected outcome
      accountant_access: "email = email",
      commission_plans: "name = name",
      commission_plan_rules: "rate_bp = rate_bp",
      commission_plan_members: "plan_id = plan_id",
      commission_splits: "share_bp = share_bp",
      // CMS-04: no client write grant at all: a permission error is the expected outcome
      commission_statements: "total_agorot = total_agorot",
      // API-04: no client update grant at all (webhook_* write): a permission error is the expected outcome
      webhooks: "name = name",
      webhook_deliveries: "status = status",
      // no update grant at all: a permission error is the expected outcome
      booking_team_optouts: "created_at = created_at",
      approval_rules: "is_active = is_active",
      // no client write grant at all (the approval RPCs write): a permission error is the expected outcome
      approval_requests: "status = status",
      prefill_forms: "name = name",
      deal_loss_reasons: "name = name",
      deal_contact_roles: "name = name",
      activity_types: "name = name",
      meeting_types: "name = name",
      booking_pages: "title = title",
      booking_waitlist_entries: "status = status",
      cancellation_policies: "late_hours = late_hours",
      // PKG-04: no client update grant at all: a permission error is the expected outcome
      meeting_policy_events: "note = note",
      class_enrollments: "status = status",
      segments: "name = name",
      // no update grant at all: a permission error is the expected outcome
      segment_members: "lead_id = lead_id",
      campaigns: "name = name",
      // no client update grant at all: a permission error is the expected outcome
      campaign_recipients: "status = status",
      sequences: "name = name",
      // no client update grant at all: a permission error is the expected outcome
      sequence_enrollments: "status = status",
      report_schedules: "send_at = send_at",
      // no update grant at all: a permission error is the expected outcome
      report_schedule_recipients: "user_id = user_id",
      custom_reports: "name = name",
      dashboards: "name = name",
      dashboard_widgets: "position = position",
      campaign_costs: "note = note",
      library_categories: "name = name",
      expense_categories: "name = name",
      expenses: "description = description",
      library_items: "title = title",
      business_cards: "job_title = job_title",
      // BIZ-01: no delete grant at all (switching off takes the page down): a permission error is the expected outcome
      business_pages: "about = about",
      qr_codes: "name = name",
      site_widgets: "name = name",
      landing_pages: "name = name",
      integrations: "name = name",
      // no client write grant at all (definer triggers write): a permission error is the expected outcome
      integration_events: "hits = hits",
      ad_platform_settings: "spend_on = spend_on",
      ad_event_mappings: "event_name = event_name",
      ad_spend_days: "cost_agorot = cost_agorot",
      record_views: "views = views",
      meta_lead_forms: "name = name",
      goals: "target = target",
      product_categories: "name = name",
      product_units: "name = name",
      products: "name = name",
      product_costs: "cost_agorot = cost_agorot",
      // PAY-03: no client write grant at all: a permission error is the expected outcome
      payment_credit_companies: "credit_agorot = credit_agorot",
      customer_credit_totals: "credit_agorot = credit_agorot",
      // BAL-02: no client write grant at all
      debt_document_customers: "balance_agorot = balance_agorot",
      customer_debt_totals: "open_agorot = open_agorot",
      price_lists: "name = name",
      price_list_lines: "min_quantity = min_quantity",
      product_bundle_items: "quantity = quantity",
      deal_lines: "quantity = quantity",
      deal_line_costs: "cost_agorot = cost_agorot",
      quotes: "title = title",
      quote_lines: "name = name",
      quote_payment_steps: "name = name",
      orders: "notes = notes",
      order_lines: "name = name",
      order_payment_steps: "name = name",
      order_deliveries: "carrier = carrier",
      order_delivery_lines: "quantity = quantity",
      // no delete grant at all (cancelled, never deleted): a permission error is the expected outcome for the delete
      payments: "note = note",
      // no delete grant at all (lifted, never deleted): a permission error is the expected outcome for the delete
      customer_holds: "cleared_at = cleared_at",
      customer_prices: "note = note",
      coupons: "name = name",
      payment_promises: "note = note",
      // SUB-01: no delete grant on billings or cycles, no write grant on events: a permission error is the expected outcome
      recurring_billings: "name = name",
      recurring_billing_lines: "description = description",
      recurring_billing_cycles: "status = status",
      recurring_billing_events: "kind = kind",
      // SUB-06..08: server written, no client write grant at all
      recurring_charge_methods: "enabled = enabled",
      recurring_charges: "status = status",
      // no client write grant at all (the server writes the covered set)
      payment_promise_documents: "created_at = created_at",
      // no write grant at all (order_public_decide() writes): a permission error is the expected outcome
      order_decisions: "ip = ip",
      // SGN-02: no write grant at all (the definer functions write): a permission error is the expected outcome
      signature_documents: "title = title",
      signature_signatures: "ip = ip",
      // no delete grant at all (never deleted): a permission error is the expected outcome for the delete
      accounting_documents: "cancel_reason = cancel_reason",
      // no update or delete grant at all (written with the document, never changed): a permission error is expected
      accounting_document_lines: "description = description",
      // no delete grant at all (undone, never deleted): a permission error is the expected outcome for the delete
      payment_allocations: "amount_agorot = amount_agorot",
      // no delete grant at all (cancelled, never deleted): a permission error is the expected outcome for the delete
      payment_refunds: "status = status",
      // no delete grant at all (cancelled, never deleted): a permission error is the expected outcome for the delete
      payment_links: "status = status",
      // no delete grant at all (undone, never deleted): a permission error is the expected outcome for the delete
      opening_credit_allocations: "amount_agorot = amount_agorot",
      // no write grant at all (quote_public_decide() writes): a permission error is the expected outcome
      quote_decisions: "ip = ip",
      // no client write grant at all: a permission error is the expected outcome
      quote_views: "view_count = view_count",
      // FLD-12: no write grant at all (the server keeps them)
      computed_field_states: "generation = generation",
      stored_formula_values: "generation = generation",
      stored_rollup_values: "generation = generation",
      // LIB-02: no client write grant at all
      library_links: "view_count = view_count",
      // no delete grant at all: a permission error is the expected outcome for the delete
      privacy_requests: "status = status",
      // no client write grant at all (the job queue writes): a permission error is the expected outcome
      messages: "status = status",
      // WA-03: no client write grant at all (public.whatsapp_inbound writes): a permission error is the expected outcome
      whatsapp_messages: "body = body",
      // EML-04 / CAP-14: no client write grant at all (public.email_inbound writes): a permission error is the expected outcome
      email_messages: "body = body",
      // ECM-03: no client write grant at all (public.site_widget_submit writes): a permission error is the expected outcome
      site_chat_messages: "body = body",
      // MSG-07: update of assignee and status only, no delete grant: a permission error is the expected outcome for the delete
      conversation_states: "status = status",
      // WA-04: owners/admins of the business write the content columns only
      whatsapp_cloud_templates: "body = body",
      // no client write grant at all (the punch_card_* functions and the meetings trigger write): a permission error is expected
      punch_cards: "name = name",
      punch_card_uses: "used_on = used_on",
      // no client write grant at all (consent_blocklist_add/remove write): a permission error is the expected outcome
      consent_blocklist: "reason = reason",
      quote_templates: "name = name",
      quote_template_lines: "name = name",
      completeness_settings: "fields = fields",
      member_leaves: "ends_on = ends_on",
      conversion_field_maps: "target_field_id = target_field_id",
      card_layouts: "groups = groups",
      lead_score_rules: "points = points",
      lead_distribution_settings: "method = method",
      lead_routing_rules: "position = position",
      // no write grant at all (set_member_permissions() writes): a permission error is the expected outcome
      member_permissions: "permissions = permissions",
      // USR-12: no update or delete grant at all (staff change the status through platform_*)
      support_requests: "status = status",
      // IMP-04: no update or delete grant at all (the person submits and cancels through RPCs, the worker ends it)
      background_requests: "status = status",
    };
    await asUser(a.id, async (q) => {
      const team = (await q<{ id: string }>("select id from public.teams where organization_id = $1 limit 1", [orgA])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [orgA, team, a.id]);
      await q("insert into public.deal_contacts (organization_id, deal_id, contact_id) values ($1, $2, $3)", [orgA, ids.dealA, ids.contactA]);
      await q(
        "insert into public.saved_views (organization_id, object_type, name, scope, owner_id) values ($1, 'lead', 'תצוגה', 'org', $2)",
        [orgA, a.id],
      );
    });

    for (const [table, assignment] of Object.entries(noop)) {
      const key = table === "organizations" ? "id" : "organization_id";
      for (const sql of [
        `update public.${table} set ${assignment} where ${key} = $1`,
        `delete from public.${table} where ${key} = $1`,
      ]) {
        const outcome = await asUser(b.id, (q) => q(sql, [orgA])).then(
          (res) => ({ rows: res.rowCount ?? 0, code: undefined as string | undefined }),
          (err: { code?: string }) => ({ rows: 0, code: err.code }),
        );
        expect(outcome.rows, sql).toBe(0);
        if (outcome.code) expect(outcome.code, sql).toBe("42501");
      }
      // and the rows are still there
      const left = await asAdmin((q) => count(q, `select 1 from public.${table} where ${key} = $1`, [orgA]));
      expect(left, `${table} rows of org A survived`).toBeGreaterThan(0);
    }

    await asUser(b.id, async (q) => {
      for (const table of lateTables) {
        expect(await count(q, `select 1 from public.${table} where organization_id = $1`, [orgA]), table).toBe(0);
      }
    });

    // INSERT into org A, per table, with ids that are valid inside org A
    const team = await asAdmin(async (q) =>
      (await q<{ id: string }>("select id from public.teams where organization_id = $1 limit 1", [orgA])).rows[0].id,
    );
    const inserts: [string, unknown[]][] = [
      ["insert into public.companies (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'x', $2, $3)", [orgA, ids.pipelineA, ids.stageA]],
      ["insert into public.tasks (organization_id, title) values ($1, 'x')", [orgA]],
      ["insert into public.tags (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.teams (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [orgA, team, a.id]],
      ["insert into public.stages (organization_id, pipeline_id, name) values ($1, $2, 'x')", [orgA, ids.pipelineA]],
      ["insert into public.lead_statuses (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.lead_sources (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'deal', 'x', 'x', 'text')", [orgA]],
      ["insert into public.saved_views (organization_id, object_type, name, owner_id) values ($1, 'lead', 'x', $2)", [orgA, a.id]],
      ["insert into public.deal_contacts (organization_id, deal_id, contact_id, role) values ($1, $2, $3, 'finance')", [orgA, ids.dealA, ids.contactA]],
      ["insert into public.memberships (organization_id, user_id, role) values ($1, $2, 'admin')", [orgA, b.id]],
      ["insert into public.organizations (name, slug) values ('x', 'forged-org')", []],
      ["insert into public.subscriptions (organization_id, plan_key) values ($1, 'business')", [orgA]],
      ["insert into public.notifications (organization_id, user_id, type, title) values ($1, $2, 'x', 'x')", [orgA, a.id]],
      ["insert into public.audit_log (organization_id, action, entity_type) values ($1, 'x', 'x')", [orgA]],
      ["insert into public.forms (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.form_submissions (organization_id, form_id, status) values ($1, $2, 'accepted')", [orgA, ids.formA]],
      ["insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, 'x', 'lead', 'created', '[{\"type\":\"notify\"}]')", [orgA]],
      ["insert into public.automation_runs (organization_id, automation_id, entity_type, entity_id, run_key, status) values ($1, $2, 'lead', $3, 'x', 'success')", [orgA, ids.automationA, ids.leadA]],
      ["insert into public.import_jobs (organization_id, entity_type, file_name, duplicate_mode) values ($1, 'lead', 'x.csv', 'skip')", [orgA]],
      ["insert into public.support_access_grants (organization_id, expires_at) values ($1, now() + interval '1 hour')", [orgA]],
      ["insert into public.files (organization_id, lead_id, name, mime_type, size_bytes) values ($1, $2, 'x', 'text/plain', 1)", [orgA, ids.leadA]],
      ["insert into public.files (organization_id, accounting_document_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [orgA, ids.documentA]],
      ["insert into public.files (organization_id, payment_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [orgA, ids.paymentA]],
      // QUO-06: a quote's PDF
      ["insert into public.files (organization_id, quote_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [orgA, ids.quoteA]],
      ["insert into public.list_preferences (organization_id, object_type) values ($1, 'contact')", [orgA]],
      ["insert into public.digest_settings (organization_id) values ($1)", [orgA]],
      ["insert into public.record_followers (organization_id, deal_id) values ($1, $2)", [orgA, ids.dealA]],
      // no organizer: the policy, not the organizer trigger, has to refuse it
      ["insert into public.meetings (organization_id, title, starts_at, ends_at) values ($1, 'x', now(), now() + interval '1 hour')", [orgA]],
      ["insert into public.meeting_participants (organization_id, meeting_id, user_id) values ($1, $2, $3)", [orgA, ids.meetingA2, a.id]],
      ["insert into public.disqualify_reasons (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.org_calendar_settings (organization_id, rest_weekdays) values ($1, '{0}')", [orgA]],
      ["insert into public.org_document_settings (organization_id, vat_status) values ($1, 'exempt')", [orgA]],
      ["insert into public.quote_designs (organization_id, header_text) values ($1, 'x')", [orgA]],
      ["insert into public.org_terms (organization_id, deal_term) values ($1, 'case')", [orgA]],
      ["insert into public.org_modules (organization_id, companies_enabled) values ($1, false)", [orgA]],
      ["insert into public.customer_status_settings (organization_id, dormant_months) values ($1, 2)", [orgA]],
      ["insert into public.punch_card_alert_settings (organization_id, low_entries) values ($1, 4)", [orgA]],
      ["insert into public.anomaly_alert_settings (organization_id, idle_rep_days) values ($1, 4)", [orgA]],
      ["insert into public.invoice_provider_settings (organization_id) values ($1)", [orgA]],
      ["insert into public.invoice_provider_events (organization_id, provider, kind, day) values ($1, 'fake', 'connected', current_date)", [orgA]],
      ["insert into public.invoice_document_inbox (organization_id, provider, provider_document_id, doc_type, number, doc_date, amount_agorot) values ($1, 'fake', 'fake_doc_tenant', 'tax_invoice', '1', '2026-11-01', 100)", [orgA]],
      ["insert into public.review_request_settings (organization_id, delay_days) values ($1, 3)", [orgA]],
      ["insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'x')", [orgA]],
      ["insert into public.org_sign_in_hours (organization_id) values ($1)", [orgA]],
      ["insert into public.org_message_settings (organization_id) values ($1)", [orgA]],
      ["insert into public.org_privacy_settings (organization_id) values ($1)", [orgA]],
      ["insert into public.ai_settings (organization_id) values ($1)", [orgA]],
      ["insert into public.ai_usage_log (organization_id, action, credits, month) values ($1, 'record_summary', 1, current_date)", [orgA]],
      ["insert into public.nps_response_comments (organization_id, response_id, comment) select $1, r.id, 'x' from public.nps_responses r where r.organization_id = $1 limit 1", [orgA]],
      ["insert into public.lead_response_settings (organization_id, target_minutes) values ($1, 90)", [orgA]],
      ["insert into public.number_sequences (organization_id, kind) values ($1, 'order')", [orgA]],
      ["insert into public.org_bank_details (organization_id, bank_name) values ($1, 'x')", [orgA]],
      ["insert into public.record_type_options (organization_id, object_type, name) values ($1, 'company', 'x')", [orgA]],
      ["insert into public.contact_channels (organization_id, contact_id, kind, value) values ($1, $2, 'email', 'x@example.test')", [orgA, ids.contactA]],
      ["insert into public.contact_companies (organization_id, contact_id, company_id) values ($1, $2, $3)", [orgA, ids.contactA, ids.companyA]],
      ["insert into public.contact_relation_types (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.task_checklist_items (organization_id, task_id, title) values ($1, $2, 'x')", [orgA, ids.taskA]],
      ["insert into public.checklist_templates (organization_id, name, steps) values ($1, 'x', '{x}')", [orgA]],
      ["insert into public.stage_checklist_items (organization_id, stage_id, label) values ($1, $2, 'x')", [orgA, ids.dealStageA]],
      ["insert into public.deal_stage_checks (organization_id, deal_id, item_id) values ($1, $2, $3)", [orgA, ids.dealA, ids.checklistItem2A]],
      ["insert into public.call_scripts (organization_id, title, body) values ($1, 'x', 'x')", [orgA]],
      ["insert into public.ticket_categories (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.tickets (organization_id, subject) values ($1, 'x')", [orgA]],
      ["insert into public.ticket_targets (organization_id, priority, response_minutes) values ($1, 'low', 60)", [orgA]],
      ["insert into public.ticket_canned_replies (organization_id, name, body) values ($1, 'x', 'x')", [orgA]],
      ["insert into public.ticket_replies (organization_id, ticket_id) values ($1, $2)", [orgA, ids.ticketA]],
      ["insert into public.ticket_survey_responses (organization_id, ticket_id, score) values ($1, $2, 3)", [orgA, ids.ticketA]],
      ["insert into public.ticket_survey_comments (organization_id, response_id, comment) select $1, r.id, 'x' from public.ticket_survey_responses r where r.organization_id = $1 limit 1", [orgA]],
      ["insert into public.kb_categories (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.kb_articles (organization_id, title, body) values ($1, 'x', 'x')", [orgA]],
      ["insert into public.contact_relations (organization_id, contact_id, related_contact_id, type_id) values ($1, $3, $2, $4)", [orgA, ids.contactA, ids.contact2A, ids.parentTypeA]],
      ["insert into public.contact_relations (organization_id, lead_id, related_contact_id, type_id) values ($1, $2, $3, $4)", [orgA, ids.leadA, ids.contactA, ids.referralTypeA]],
      ["insert into public.plan_waitlist (organization_id, plan_key) values ($1, 'business')", [orgA]],
      ["insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'sms', 'denied', 'manual', 'x')", [orgA, ids.leadA]],
      ["insert into public.whatsapp_templates (organization_id, name, body) values ($1, 'x', 'x')", [orgA]],
      ["insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, 'x', 'sms', 'marketing', 'x')", [orgA]],
      ["insert into public.document_templates (organization_id, name, record_type, body) values ($1, 'x', 'contact', 'x')", [orgA]],
      ["insert into public.validation_rules (organization_id, object_type, conditions, message) values ($1, 'lead', '[{\"field\": \"builtin:phone\", \"op\": \"empty\"}]', 'x')", [orgA]],
      ["insert into public.branches (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.project_stages (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.project_templates (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.projects (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.custom_object_types (organization_id, name_singular, name_plural) values ($1, 'x', 'y')", [orgA]],
      ["insert into public.custom_object_records (organization_id, object_type_id, title) values ($1, $2, 'x')", [orgA, ids.customTypeA]],
      ["insert into public.assets (organization_id, name, contact_id) values ($1, 'x', $2)", [orgA, ids.contactA]],
      ["insert into public.service_call_types (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.service_calls (organization_id, contact_id) values ($1, $2)", [orgA, ids.contactA]],
      ["insert into public.project_events (organization_id, project_id, kind) values ($1, $2, 'stage')", [orgA, ids.projectA]],
      ["insert into public.time_entries (organization_id, user_id, project_id, minutes) values ($1, $2, $3, 5)", [orgA, b.id, ids.projectA]],
      ["insert into public.member_hourly_rates (organization_id, user_id, rate_agorot, effective_from) values ($1, $2, 100, '2026-02-01')", [orgA, b.id]],
      ["insert into public.calendar_resources (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.meeting_resources (organization_id, meeting_id, resource_id) values ($1, $2, $3)", [orgA, ids.meetingA2, ids.resourceA]],
      ["insert into public.member_default_branches (organization_id, user_id, branch_id) values ($1, $2, $3)", [orgA, b.id, ids.branchA]],
      ["insert into public.booking_team_optouts (organization_id, user_id) values ($1, $2)", [orgA, b.id]],
      ["insert into public.custom_roles (organization_id, name, base_role) values ($1, 'x', 'member')", [orgA]],
      ["insert into public.pipeline_access (organization_id, pipeline_id, subject_kind, role, level) values ($1, $2, 'role', 'member', 'view')", [orgA, ids.pipelineA]],
      ["insert into public.record_shares (organization_id, lead_id, user_id, level) values ($1, $2, $3, 'view')", [orgA, ids.leadA, b.id]],
      ["insert into public.api_keys (organization_id, user_id, name, key_prefix, objects) values ($1, $2, 'x', 'mxz_live_BBBB', '{lead}')", [orgA, b.id]],
      ["insert into public.accountant_access (organization_id, email) values ($1, 'x@example.test')", [orgA]],
      ["insert into public.commission_plans (organization_id, name, basis, kind, rate_bp) values ($1, 'x', 'won_deal', 'percent_revenue', 1)", [orgA]],
      // a category A's plan has no rate for yet, so only RLS can refuse it (not the unique index)
      ["insert into public.commission_plan_rules (organization_id, plan_id, category_id, rate_bp) values ($1, $2, $3, 1)", [orgA, ids.commissionPlanA, ids.categoryA]],
      ["insert into public.commission_plan_members (organization_id, plan_id, user_id) values ($1, $2, $3)", [orgA, ids.commissionPlanA, b.id]],
      ["insert into public.commission_splits (organization_id, deal_id, user_id, share_bp) values ($1, $2, $3, 1)", [orgA, ids.dealA, b.id]],
      ["insert into public.commission_statements (organization_id, user_id, month, plan_snapshot, items_agorot, adjustments_agorot, total_agorot) values ($1, $2, '2026-02-01', '{}', 0, 0, 0)", [orgA, b.id]],
      ["insert into public.external_calendars (organization_id, user_id, label, url_host) values ($1, $2, 'x', 'a.example.com')", [orgA, b.id]],
      ["insert into public.webhooks (organization_id, name, url, events, secret_hint) values ($1, 'x', 'https://hooks.example.co.il/x', '{lead.created}', 'whsec_BBBB')", [orgA]],
      ["insert into public.webhook_deliveries (organization_id, webhook_id, event_type) values ($1, $2, 'webhook.test')", [orgA, ids.webhookA]],
      ["insert into public.approval_rules (organization_id, kind, threshold_bp, approver_kind) values ($1, 'quote_discount', 10, 'team_manager')", [orgA]],
      ["insert into public.approval_requests (organization_id, quote_id, fingerprint, steps) values ($1, $2, repeat('1', 64), '[]')", [orgA, ids.quoteA]],
      ["insert into public.approval_requests (organization_id, subject_type, order_id, fingerprint, steps) values ($1, 'order', $2, repeat('1', 64), '[]')", [orgA, ids.orderA]],
      ["insert into public.approval_requests (organization_id, subject_type, deal_id, fingerprint, steps) values ($1, 'deal', $2, repeat('1', 64), '[]')", [orgA, ids.dealA]],
      ["insert into public.prefill_forms (organization_id, name, record_type, title, fields) values ($1, 'x', 'contact', 'x', '{email}')", [orgA]],
      ["insert into public.deal_loss_reasons (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.deal_contact_roles (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.activity_types (organization_id, base_type, name) values ($1, 'meeting', 'x')", [orgA]],
      ["insert into public.meeting_types (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.booking_pages (organization_id, user_id, title) values ($1, $2, 'x')", [orgA, a.id]],
      // PKG-04: the business already has its one row (unique), so only RLS can refuse a second one from B
      ["insert into public.cancellation_policies (organization_id, late_hours) values ($1, 5)", [orgA]],
      ["insert into public.meeting_policy_events (organization_id, meeting_id, kind, action) values ($1, $2, 'no_show', 'fee')", [orgA, ids.meetingA]],
      // PKG-05: B enrolling its own contact on A's class
      ["insert into public.class_enrollments (organization_id, meeting_id, contact_id) values ($1, $2, $3)", [orgA, ids.classA, ids.contactA]],
      // CAL-16: no client insert grant at all
      ["insert into public.booking_waitlist_entries (organization_id, page_id, wanted_on, lead_id) select $1, b.id, current_date, $2 from public.booking_pages b where b.organization_id = $1 limit 1", [orgA, ids.leadA]],
      ["insert into public.segments (organization_id, object_type, kind, name) values ($1, 'lead', 'static', 'x')", [orgA]],
      ["insert into public.segment_members (organization_id, segment_id, contact_id) values ($1, $2, $3)", [orgA, ids.segmentA, ids.contactA]],
      ["insert into public.campaigns (organization_id, name, channel) values ($1, 'x', 'sms')", [orgA]],
      ["insert into public.campaign_recipients (organization_id, campaign_id, contact_id) values ($1, $2, $3)", [orgA, ids.campaignA, ids.contactA]],
      ["insert into public.sequences (organization_id, name, object_type) values ($1, 'x', 'lead')", [orgA]],
      ["insert into public.sequence_enrollments (organization_id, sequence_id, contact_id) values ($1, $2, $3)", [orgA, ids.sequenceA, ids.contactA]],
      ["insert into public.report_schedules (organization_id, report_key, period) values ($1, 'revenue', 'last_7')", [orgA]],
      ["insert into public.report_schedule_recipients (organization_id, schedule_id, user_id) values ($1, $2, $3)", [orgA, ids.reportScheduleA, a.id]],
      [`insert into public.custom_reports (organization_id, name, spec) values ($1, 'x', '{"object": "deal"}')`, [orgA]],
      ["insert into public.dashboards (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.dashboard_widgets (organization_id, dashboard_id, report_id) values ($1, $2, $3)", [orgA, ids.dashboardA, ids.customReportA]],
      ["insert into public.campaign_costs (organization_id, campaign, month, amount_agorot) values ($1, 'x', '2026-10-01', 100)", [orgA]],
      ["insert into public.library_categories (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.expense_categories (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.expenses (organization_id, spent_on, amount_agorot) values ($1, '2026-12-01', 100)", [orgA]],
      // EXP-01: a receipt on A's expense
      ["insert into public.files (organization_id, expense_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [orgA, ids.expenseA]],
      ["insert into public.library_items (organization_id, kind, title, url) values ($1, 'link', 'x', 'https://example.com/')", [orgA]],
      // PRD-01 follow-up: an image on A's product
      ["insert into public.files (organization_id, product_id, name, mime_type, size_bytes) values ($1, $2, 'x.png', 'image/png', 1)", [orgA, ids.productA]],
      // LIB-01: a file on A's library item
      ["insert into public.files (organization_id, library_item_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [orgA, ids.libraryFileA]],
      ["insert into public.business_cards (organization_id, user_id) values ($1, $2)", [orgA, a.id]],
      ["insert into public.business_pages (organization_id) values ($1)", [orgA]],
      ["insert into public.qr_codes (organization_id, name, target_kind, form_id) values ($1, 'x', 'form', $2)", [orgA, ids.formA]],
      ["insert into public.qr_codes (organization_id, name, target_kind, target_url) values ($1, 'x', 'url', 'https://a.example.com/')", [orgA]],
      ["insert into public.site_widgets (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.landing_pages (organization_id, name, headline) values ($1, 'x', 'x')", [orgA]],
      ["insert into public.integrations (organization_id, provider, external_id, name) values ($1, 'meta_lead_ads', '777000999', 'x')", [orgA]],
      ["insert into public.integration_events (organization_id, integration_id, connection_id, provider, kind, day) values ($1, $2, $2, 'meta_lead_ads', 'created', current_date)", [orgA, ids.integrationA]],
      ["insert into public.ad_platform_settings (organization_id) values ($1)", [orgA]],
      ["insert into public.ad_event_mappings (organization_id, platform, trigger_kind, event_name) values ($1, 'google', 'deal_won', 'Purchase')", [orgA]],
      ["insert into public.ad_spend_days (organization_id, platform, day, campaign_ref, campaign_name, cost_agorot) values ($1, 'meta', current_date, 'x1', 'x', 1)", [orgA]],
      ["insert into public.record_views (organization_id, user_id, entity_type, entity_id, kind, hour) values ($1, $2, 'lead', $3, 'card', now())", [orgA, a.id, ids.leadA]],
      ["insert into public.meta_lead_forms (organization_id, integration_id, meta_form_id, name) values ($1, $2, '555000999', 'x')", [orgA, ids.integrationA]],
      ["insert into public.goals (organization_id, scope, period, period_start, metric, target) values ($1, 'org', 'month', '2026-11-01', 'won_deals', 1)", [orgA]],
      ["insert into public.product_categories (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.product_units (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.products (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.product_costs (organization_id, product_id, cost_agorot) values ($1, $2, 1)", [orgA, ids.productA]],
      ["insert into public.price_lists (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.price_list_lines (organization_id, price_list_id, product_id, min_quantity, discount_bp) values ($1, $2, $3, 5, 100)", [orgA, ids.priceListA, ids.productA]],
      ["insert into public.product_bundle_items (organization_id, bundle_id, component_id, quantity) values ($1, $2, $3, 1)", [orgA, ids.bundleA, ids.productA]],
      ["insert into public.deal_lines (organization_id, deal_id, description) values ($1, $2, 'x')", [orgA, ids.dealA]],
      ["insert into public.deal_lines (organization_id, deal_id, product_id, description, price_source) values ($1, $2, $3, 'x', 'product')", [orgA, ids.dealA, ids.productA]],
      ["insert into public.deal_line_costs (organization_id, deal_line_id, cost_agorot) values ($1, $2, 1)", [orgA, ids.freeLineA]],
      ["insert into public.quotes (organization_id, title, deal_id) values ($1, 'x', $2)", [orgA, ids.dealA]],
      ["insert into public.quote_lines (organization_id, quote_id, name) values ($1, $2, 'x')", [orgA, ids.quoteA]],
      ["insert into public.quote_payment_steps (organization_id, quote_id, name, percent_bp, milestone) values ($1, $2, 'x', 1, 'x')", [orgA, ids.quoteA]],
      ["insert into public.orders (organization_id, deal_id) values ($1, $2)", [orgA, ids.dealA]],
      ["insert into public.order_lines (organization_id, order_id, name) values ($1, $2, 'x')", [orgA, ids.orderA]],
      ["insert into public.order_payment_steps (organization_id, order_id, name, percent_bp, milestone) values ($1, $2, 'x', 1, 'x')", [orgA, ids.orderA]],
      ["insert into public.order_deliveries (organization_id, order_id) values ($1, $2)", [orgA, ids.shippedOrderA]],
      ["insert into public.order_delivery_lines (organization_id, delivery_id, order_line_id, quantity) values ($1, $2, $3, 1)", [orgA, ids.deliveryA, ids.shippedOrderLineA]],
      ["insert into public.payments (organization_id, contact_id, amount_agorot, method) values ($1, $2, 1, 'cash')", [orgA, ids.contactA]],
      ["insert into public.customer_holds (organization_id, company_id, reason) values ($1, $2, 'x')", [orgA, ids.companyA]],
      ["insert into public.customer_prices (organization_id, product_id, company_id, price_agorot) values ($1, $2, $3, 1)", [orgA, ids.productA, ids.companyA]],
      ["insert into public.coupons (organization_id, code, name, discount_bp) values ($1, 'XX', 'x', 1)", [orgA]],
      ["insert into public.payment_promises (organization_id, document_id, promised_date) values ($1, $2, current_date + 1)", [orgA, ids.contactInvoiceA]],
      ["insert into public.payment_promises (organization_id, company_id, promised_date) values ($1, $2, current_date + 1)", [orgA, ids.company2A]],
      ["insert into public.recurring_billings (organization_id, contact_id, name, cycle, start_date, billing_day) values ($1, $2, 'x', 'monthly', current_date, 1)", [orgA, ids.contactA]],
      ["insert into public.recurring_billing_lines (organization_id, billing_id, description, unit_price_agorot) values ($1, $2, 'x', 1)", [orgA, ids.billingA]],
      ["insert into public.recurring_billing_cycles (organization_id, billing_id, cycle_on, period_end, net_agorot, vat_agorot, total_agorot) values ($1, $2, current_date, current_date, 1, 0, 1)", [orgA, ids.billingA]],
      ["insert into public.recurring_billing_events (organization_id, billing_id, kind) values ($1, $2, 'created')", [orgA, ids.billingA]],
      ["insert into public.recurring_charge_methods (organization_id, billing_id, provider) values ($1, $2, 'fake')", [orgA, ids.billingA]],
      ["insert into public.recurring_charges (organization_id, billing_id, cycle_id, attempt, amount_agorot, provider, run_on) select $1, $2, c.id, 2, 1, 'fake', current_date from public.recurring_billing_cycles c where c.billing_id = $2 limit 1", [orgA, ids.billingA]],
      ["insert into public.payment_promise_documents (organization_id, promise_id, document_id) values ($1, (select id from public.payment_promises where organization_id = $1 and company_id is not null limit 1), $2)", [orgA, ids.contactInvoiceA]],
      ["insert into public.order_decisions (organization_id, order_id, decision, content_sha256) values ($1, $2, 'rejected', repeat('1', 64))", [orgA, ids.orderA]],
      ["insert into public.signature_documents (organization_id, contact_id, title, body, content_sha256) values ($1, $2, 'x', 'x', repeat('1', 64))", [orgA, ids.contactA]],
      ["insert into public.signature_signatures (organization_id, document_id, signer_name, signature_kind, wording_version, content_sha256) values ($1, $2, 'xx', 'typed', 'v1', repeat('1', 64))", [orgA, ids.signatureDocA]],
      ["insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'receipt', 'X-9', 1)", [orgA, ids.contactA]],
      ["insert into public.accounting_document_lines (organization_id, document_id, description) values ($1, $2, 'x')", [orgA, ids.documentA]],
      ["insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, 1)", [orgA, ids.paymentA, ids.invoiceA]],
      ["insert into public.payment_refunds (organization_id, payment_id, amount_agorot, method) values ($1, $2, 1, 'cash')", [orgA, ids.paymentA]],
      ["insert into public.payment_links (organization_id, contact_id, amount_agorot, expires_on, provider) values ($1, $2, 1, current_date + 1, 'fake')", [orgA, ids.contactA]],
      ["insert into public.opening_credit_allocations (organization_id, credit_document_id, document_id, amount_agorot) values ($1, $2, $3, 1)", [orgA, ids.openingCreditA, ids.contactInvoiceA]],
      ["insert into public.quote_decisions (organization_id, quote_id, decision, content_sha256) values ($1, $2, 'rejected', repeat('1', 64))", [orgA, ids.quoteA]],
      ["insert into public.quote_views (organization_id, quote_id) values ($1, $2)", [orgA, ids.quoteA]],
      ["insert into public.library_links (organization_id, library_item_id, lead_id) values ($1, $2, $3)", [orgA, ids.libraryFileA, ids.leadA]],
      ["insert into public.privacy_requests (organization_id, request_type, requester_name, contact_kind, contact_value, target_date) values ($1, 'access', 'x', 'email', 'x@example.com', current_date)", [orgA]],
      ["insert into public.messages (organization_id, contact_id, channel, direction, status) values ($1, $2, 'sms', 'outbound', 'sent')", [orgA, ids.contactA]],
      ["insert into public.whatsapp_messages (organization_id, message_id, contact_id, direction, message_type) values ($1, gen_random_uuid(), $2, 'inbound', 'text')", [orgA, ids.contactA]],
      ["insert into public.email_messages (organization_id, message_id, contact_id, direction) values ($1, gen_random_uuid(), $2, 'inbound')", [orgA, ids.contactA]],
      ["insert into public.site_chat_messages (organization_id, message_id, contact_id, body) values ($1, gen_random_uuid(), $2, 'x')", [orgA, ids.contactA]],
      ["insert into public.conversation_states (organization_id, lead_id) values ($1, $2)", [orgA, ids.leadA]],
      ["insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) values ($1, 'x', 'he', 'utility', 'x')", [orgA]],
      ["insert into public.punch_cards (organization_id, contact_id, product_id, name, entries_total) values ($1, $2, (select id from public.products where organization_id = $1 and kind = 'punch_card' limit 1), 'x', 5)", [orgA, ids.contactA]],
      ["insert into public.punch_card_uses (organization_id, card_id, used_on) values ($1, $2, current_date)", [orgA, ids.punchCardA]],
      ["insert into public.consent_blocklist (organization_id, kind, channel, reason) values ($1, 'phone', 'sms', 'other')", [orgA]],
      ["insert into public.quote_templates (organization_id, name) values ($1, 'x')", [orgA]],
      ["insert into public.quote_template_lines (organization_id, template_id, name, unit_price_agorot) values ($1, $2, 'x', 1)", [orgA, ids.templateA]],
      ["insert into public.completeness_settings (organization_id, object_type, fields) values ($1, 'lead', '{phone}')", [orgA]],
      ["insert into public.member_leaves (organization_id, user_id, starts_on, ends_on) values ($1, $2, current_date + 44, current_date + 45)", [orgA, a.id]],
      ["insert into public.conversion_field_maps (organization_id, lead_field_id, target_type, mode) values ($1, $2, 'deal', 'none')", [orgA, ids.leadFieldA]],
      ["insert into public.card_layouts (organization_id, object_type, groups) values ($1, 'deal', '[]')", [orgA]],
      ["insert into public.support_requests (organization_id, category, subject, message) values ($1, 'bug', 'x', 'x')", [orgA]],
      ["insert into public.background_requests (organization_id, kind, entity_type, file_name, total_rows, duplicate_mode) values ($1, 'import', 'lead', 'x', 1, 'skip')", [orgA]],
      ["insert into public.lead_score_rules (organization_id, field, op, points) values ($1, 'phone', 'filled', 1)", [orgA]],
      ["insert into public.lead_distribution_settings (organization_id) values ($1)", [orgA]],
      ["insert into public.lead_routing_rules (organization_id, is_active, product_id, team_id) values ($1, false, $2, $3)", [orgA, ids.productA, team]],
      ["insert into public.member_permissions (organization_id, user_id, permissions) values ($1, $2, '{import}')", [orgA, a.id]],
      ["insert into public.payment_credit_companies (organization_id, payment_id, company_id, credit_agorot) values ($1, $2, $3, 1)", [orgA, ids.paymentA, ids.companyA]],
      ["insert into public.customer_credit_totals (organization_id, contact_id, credit_agorot) values ($1, $2, 1)", [orgA, ids.contactA]],
      ["insert into public.debt_document_customers (organization_id, document_id, contact_id, balance_agorot) values ($1, $2, $3, 1)", [orgA, ids.contactInvoiceA, ids.contactA]],
      ["insert into public.customer_debt_totals (organization_id, contact_id, open_agorot) values ($1, $2, 1)", [orgA, ids.contactA]],
      ["insert into public.computed_field_states (organization_id, object_type) values ($1, 'deal')", [orgA]],
      ["insert into public.stored_formula_values (organization_id, object_type, deal_id) values ($1, 'deal', $2)", [orgA, ids.dealA]],
      ["insert into public.stored_rollup_values (organization_id, object_type, deal_id) values ($1, 'deal', $2)", [orgA, ids.dealA]],
    ];
    for (const [sql, params] of inserts) {
      const err = await pgError(asUser(b.id, (q) => q(sql, params)));
      expect(["42501", "23505"], sql).toContain(err.code);
    }
  });

  // Mallory's statements have no WHERE clause, so each one runs the table's policy on every row in the database. Run last it
  // once took 95-110 s (RVW-39), because every file left its organizations behind; since each file removes them in
  // closePool() it takes about 1.5 s wherever it runs. The 60-second budget leaves room for slow machines; the checks stay
  // the same.
  it("an UPDATE or DELETE with no WHERE clause never reaches another organization", async () => {
    // Postgres applies SELECT policies to UPDATE/DELETE only when the statement
    // reads the existing row (WHERE / RETURNING). A bare "delete from t" is
    // filtered by the DELETE policy alone -- so each write policy has to carry
    // the tenant check itself. This test is what proves that.
    const mallory = await createUser("mallory");
    await createOrg(mallory.id, "ארגון זדוני");

    await asAdmin((q) =>
      q("insert into public.notifications (organization_id, user_id, type, title) values ($1, $2, 'system', 'הודעה')", [orgA, a.id]),
    );

    // [table, SET clause that leaves a visible mark, SQL condition that detects the mark]
    const marks: [string, string, string][] = [
      ["organizations", "name = 'HACKED'", "name = 'HACKED'"],
      ["profiles", "full_name = 'HACKED'", "full_name = 'HACKED'"],
      ["memberships", "is_available = false", "not is_available"],
      ["teams", "name = 'HACKED'", "name = 'HACKED'"],
      ["team_members", "is_manager = true", "is_manager"],
      ["invitations", "revoked_at = '2001-01-01'", "revoked_at = '2001-01-01'"],
      ["pipelines", "name = 'HACKED'", "name = 'HACKED'"],
      ["stages", "name = 'HACKED'", "name = 'HACKED'"],
      ["lead_statuses", "name = 'HACKED'", "name = 'HACKED'"],
      ["lead_sources", "name = 'HACKED'", "name = 'HACKED'"],
      ["tags", "color = 'HACKED'", "color = 'HACKED'"],
      ["companies", "industry = 'HACKED'", "industry = 'HACKED'"],
      ["contacts", "job_title = 'HACKED'", "job_title = 'HACKED'"],
      ["leads", "campaign = 'HACKED'", "campaign = 'HACKED'"],
      ["deals", "lost_reason = 'HACKED'", "lost_reason = 'HACKED'"],
      ["deal_contacts", "role = 'finance'", "role = 'finance'"],
      ["activities", "body = 'HACKED'", "body = 'HACKED'"],
      ["tasks", "outcome = 'HACKED'", "outcome = 'HACKED'"],
      ["field_definitions", "help_text = 'HACKED'", "help_text = 'HACKED'"],
      ["saved_views", "name = 'HACKED'", "name = 'HACKED'"],
      ["forms", "title = 'HACKED'", "title = 'HACKED'"],
      ["form_submissions", "user_agent = 'HACKED'", "user_agent = 'HACKED'"],
      ["automations", "name = 'HACKED'", "name = 'HACKED'"],
      ["automation_runs", "status = 'skipped'", "status = 'skipped'"],
      ["import_jobs", "status = 'failed'", "status = 'failed'"],
      ["support_access_grants", "revoked_at = '2001-01-01'", "revoked_at = '2001-01-01'"],
      ["notifications", "read_at = '2001-01-01'", "read_at = '2001-01-01'"],
      ["files", "name = 'HACKED'", "name = 'HACKED'"],
      ["list_preferences", "columns = '[{\"key\": \"HACKED\"}]'", "columns::text like '%HACKED%'"],
      ["digest_settings", "send_at = '11:45'", "send_at = '11:45'"],
      ["record_followers", "created_at = '2001-01-01'", "created_at = '2001-01-01'"],
      ["meetings", "outcome = 'HACKED'", "outcome = 'HACKED'"],
      ["meeting_participants", "created_at = '2001-01-01'", "created_at = '2001-01-01'"],
      ["disqualify_reasons", "is_active = false", "not is_active"],
      ["org_calendar_settings", "holiday_eves_rest = true", "holiday_eves_rest"],
      ["org_document_settings", "vat_status = 'exempt'", "vat_status = 'exempt'"],
      ["quote_designs", "header_text = 'HACKED'", "header_text = 'HACKED'"],
      ["org_terms", "lead_term = 'prospect'", "lead_term = 'prospect'"],
      ["org_modules", "companies_enabled = false", "companies_enabled = false"],
      ["customer_status_settings", "dormant_months = 9", "dormant_months = 9"],
      ["punch_card_alert_settings", "low_entries = 9", "low_entries = 9"],
      ["anomaly_alert_settings", "idle_rep_days = 9", "idle_rep_days = 9"],
      ["invoice_provider_settings", "provider_sends_email = true", "provider_sends_email"],
      ["review_request_settings", "delay_days = 9", "delay_days = 9"],
      ["org_sending_pauses", "reason = 'HACKED'", "reason = 'HACKED'"],
      ["org_sign_in_hours", "hours = '{\"sun\": [{\"start\": \"08:00\", \"end\": \"09:00\"}]}'", "hours is not null"],
      ["org_message_settings", "skip_rest_days = false", "not skip_rest_days"],
      ["org_privacy_settings", "privacy_officer_id = null", "privacy_officer_id is null"],
      ["ai_settings", "enabled = true", "enabled"],
      ["lead_response_settings", "target_minutes = 777", "target_minutes = 777"],
      ["number_sequences", "prefix = 'HACKED'", "prefix = 'HACKED'"],
      ["org_bank_details", "bank_name = 'HACKED'", "bank_name = 'HACKED'"],
      ["record_type_options", "is_active = false", "not is_active"],
      ["contact_channels", "label = 'work'", "label = 'work'"],
      ["contact_companies", "title = 'HACKED'", "title = 'HACKED'"],
      ["contact_relation_types", "is_active = false", "not is_active"],
      ["contact_relations", "created_at = '2001-01-01'", "created_at = '2001-01-01'"],
      ["plan_waitlist", "created_at = '2001-01-01'", "created_at = '2001-01-01'"],
      ["consents", "state = 'denied'", "state = 'denied'"],
      ["whatsapp_templates", "body = 'HACKED'", "body = 'HACKED'"],
      ["whatsapp_cloud_templates", "body = 'HACKED'", "body = 'HACKED'"],
      ["message_templates", "body = 'HACKED'", "body = 'HACKED'"],
      ["document_templates", "body = 'HACKED'", "body = 'HACKED'"],
      ["validation_rules", "message = 'HACKED'", "message = 'HACKED'"],
      ["branches", "name = 'HACKED'", "name = 'HACKED'"],
      ["project_stages", "name = 'HACKED'", "name = 'HACKED'"],
      ["project_templates", "name = 'HACKED'", "name = 'HACKED'"],
      ["projects", "name = 'HACKED'", "name = 'HACKED'"],
      ["custom_object_types", "name_plural = 'HACKED'", "name_plural = 'HACKED'"],
      ["custom_object_records", "title = 'HACKED'", "title = 'HACKED'"],
      ["assets", "name = 'HACKED'", "name = 'HACKED'"],
      ["service_call_types", "name = 'HACKED'", "name = 'HACKED'"],
      ["service_calls", "description = 'HACKED'", "description = 'HACKED'"],
      ["project_events", "kind = 'stage'", "kind = 'stage'"],
      ["time_entries", "description = 'HACKED'", "description = 'HACKED'"],
      ["member_hourly_rates", "rate_agorot = 1", "rate_agorot = 1"],
      ["calendar_resources", "name = 'HACKED'", "name = 'HACKED'"],
      ["meeting_resources", "created_at = '2001-01-01'", "created_at = '2001-01-01'"],
      ["ticket_categories", "name = 'HACKED'", "name = 'HACKED'"],
      ["tickets", "subject = 'HACKED'", "subject = 'HACKED'"],
      ["ticket_targets", "response_minutes = 999", "response_minutes = 999"],
      ["ticket_canned_replies", "body = 'HACKED'", "body = 'HACKED'"],
      ["ticket_replies", "body = 'HACKED'", "body = 'HACKED'"],
      ["kb_categories", "name = 'HACKED'", "name = 'HACKED'"],
      ["kb_articles", "title = 'HACKED'", "title = 'HACKED'"],
      // touch_row stamps updated_at on any update the policy lets through; the SET reads no column, so the update policy
      // alone decides (a read like branch_id = branch_id would bring in the select policy and hide a weak update one)
      ["member_default_branches", `branch_id = '${ids.branchA}'`, "updated_at > created_at"],
      ["booking_team_optouts", "created_at = '2001-01-01'", "created_at = '2001-01-01'"],
      ["approval_rules", "threshold_bp = 7777", "threshold_bp = 7777"],
      ["approval_requests", "status = 'approved'", "status = 'approved'"],
      ["prefill_forms", "title = 'HACKED'", "title = 'HACKED'"],
      ["deal_loss_reasons", "is_active = false", "not is_active"],
      ["deal_contact_roles", "is_active = false", "not is_active"],
      ["activity_types", "is_active = false", "not is_active"],
      ["meeting_types", "is_active = false", "not is_active"],
      ["booking_pages", "title = 'HACKED'", "title = 'HACKED'"],
      ["booking_waitlist_entries", "status = 'removed'", "status = 'removed'"],
      ["cancellation_policies", "late_hours = 77", "late_hours = 77"],
      ["meeting_policy_events", "note = 'no_card'", "note = 'no_card'"],
      ["class_enrollments", "status = 'cancelled'", "status = 'cancelled'"],
      ["segments", "name = 'HACKED'", "name = 'HACKED'"],
      ["segment_members", "created_at = '2001-01-01'", "created_at = '2001-01-01'"],
      ["campaigns", "name = 'HACKED'", "name = 'HACKED'"],
      ["campaign_recipients", "status = 'removed'", "status = 'removed'"],
      ["sequences", "name = 'HACKED'", "name = 'HACKED'"],
      ["sequence_enrollments", "status = 'stopped'", "status = 'stopped'"],
      ["report_schedules", "send_at = '21:45'", "send_at = '21:45'"],
      ["report_schedule_recipients", "created_at = '2001-01-01'", "created_at = '2001-01-01'"],
      ["custom_reports", "name = 'HACKED'", "name = 'HACKED'"],
      ["dashboards", "name = 'HACKED'", "name = 'HACKED'"],
      ["dashboard_widgets", "position = 777", "position = 777"],
      ["campaign_costs", "amount_agorot = 777", "amount_agorot = 777"],
      ["library_categories", "position = 777", "position = 777"],
      ["expense_categories", "position = 777", "position = 777"],
      ["expenses", "amount_agorot = 777", "amount_agorot = 777"],
      ["library_items", "description = 'HACKED'", "description = 'HACKED'"],
      ["business_cards", "job_title = 'HACKED'", "job_title = 'HACKED'"],
      ["business_pages", "about = 'HACKED'", "about = 'HACKED'"],
      ["qr_codes", "name = 'HACKED'", "name = 'HACKED'"],
      ["site_widgets", "name = 'HACKED'", "name = 'HACKED'"],
      ["landing_pages", "name = 'HACKED'", "name = 'HACKED'"],
      ["integrations", "name = 'HACKED'", "name = 'HACKED'"],
      ["integration_events", "hits = 777", "hits = 777"],
      ["ad_platform_settings", "spend_on = true", "spend_on"],
      ["ad_event_mappings", "event_name = 'HACKED'", "event_name = 'HACKED'"],
      ["ad_spend_days", "cost_agorot = 777", "cost_agorot = 777"],
      ["record_views", "views = 777", "views = 777"],
      ["meta_lead_forms", "name = 'HACKED'", "name = 'HACKED'"],
      ["task_checklist_items", "done = true", "done"],
      ["checklist_templates", "name = 'HACKED'", "name = 'HACKED'"],
      ["stage_checklist_items", "label = 'HACKED'", "label = 'HACKED'"],
      ["call_scripts", "title = 'HACKED'", "title = 'HACKED'"],
      ["goals", "target = 777", "target = 777"],
      ["product_categories", "position = 777", "position = 777"],
      ["product_units", "position = 777", "position = 777"],
      ["products", "description = 'HACKED'", "description = 'HACKED'"],
      ["product_costs", "cost_agorot = 777", "cost_agorot = 777"],
      ["price_lists", "is_active = false", "not is_active"],
      ["price_list_lines", "min_quantity = 777", "min_quantity = 777"],
      ["product_bundle_items", "quantity = 777", "quantity = 777"],
      ["deal_lines", "description = 'HACKED'", "description = 'HACKED'"],
      ["deal_line_costs", "cost_agorot = 777", "cost_agorot = 777"],
      ["quotes", "title = 'HACKED'", "title = 'HACKED'"],
      ["quote_lines", "name = 'HACKED'", "name = 'HACKED'"],
      ["quote_payment_steps", "name = 'HACKED'", "name = 'HACKED'"],
      ["orders", "notes = 'HACKED'", "notes = 'HACKED'"],
      ["order_lines", "name = 'HACKED'", "name = 'HACKED'"],
      ["order_payment_steps", "name = 'HACKED'", "name = 'HACKED'"],
      ["order_deliveries", "carrier = 'HACKED'", "carrier = 'HACKED'"],
      ["order_delivery_lines", "quantity = 3", "quantity = 3"],
      ["payments", "note = 'HACKED'", "note = 'HACKED'"],
      ["customer_holds", "cleared_at = now()", "cleared_at = now()"],
      ["customer_prices", "price_agorot = 777", "price_agorot = 777"],
      ["coupons", "name = 'HACKED'", "name = 'HACKED'"],
      ["payment_promises", "note = 'HACKED'", "note = 'HACKED'"],
      ["recurring_billings", "name = 'HACKED'", "name = 'HACKED'"],
      ["recurring_billing_lines", "description = 'HACKED'", "description = 'HACKED'"],
      ["recurring_billing_cycles", "status = 'skipped'", "status = 'skipped'"],
      ["recurring_billing_events", "kind = 'failed'", "kind = 'failed'"],
      ["recurring_charge_methods", "enabled = true", "enabled"],
      ["recurring_charges", "status = 'paid'", "status = 'paid'"],
      ["payment_promise_documents", "created_at = now() - interval '1 year'", "created_at < now() - interval '300 days'"],
      ["order_decisions", "ip = 'HACKED'", "ip = 'HACKED'"],
      ["signature_documents", "title = 'HACKED'", "title = 'HACKED'"],
      ["signature_signatures", "ip = 'HACKED'", "ip = 'HACKED'"],
      ["accounting_documents", "status = 'cancelled', cancel_reason = 'HACKED'", "cancel_reason = 'HACKED'"],
      ["accounting_document_lines", "description = 'HACKED'", "description = 'HACKED'"],
      ["payment_allocations", "amount_agorot = 777", "amount_agorot = 777"],
      ["payment_refunds", "status = 'cancelled', cancel_reason = 'HACKED'", "cancel_reason = 'HACKED'"],
      ["payment_links", "status = 'cancelled'", "status = 'cancelled'"],
      ["opening_credit_allocations", "amount_agorot = 777", "amount_agorot = 777"],
      ["payment_credit_companies", "credit_agorot = 777", "credit_agorot = 777"],
      ["customer_credit_totals", "credit_agorot = 777", "credit_agorot = 777"],
      ["debt_document_customers", "balance_agorot = 777", "balance_agorot = 777"],
      ["customer_debt_totals", "open_agorot = 777", "open_agorot = 777"],
      ["quote_decisions", "ip = 'HACKED'", "ip = 'HACKED'"],
      ["quote_views", "view_count = 777", "view_count = 777"],
      ["computed_field_states", "generation = 777", "generation = 777"],
      ["stored_formula_values", "generation = 777", "generation = 777"],
      ["stored_rollup_values", "generation = 777", "generation = 777"],
      ["library_links", "view_count = 777", "view_count = 777"],
      ["privacy_requests", "status = 'refused'", "status = 'refused'"],
      ["messages", "status = 'failed'", "status = 'failed'"],
      ["whatsapp_messages", "body = 'HACKED'", "body = 'HACKED'"],
      ["email_messages", "body = 'HACKED'", "body = 'HACKED'"],
      ["site_chat_messages", "body = 'HACKED'", "body = 'HACKED'"],
      ["conversation_states", "status = 'closed'", "status = 'closed'"],
      ["punch_cards", "entries_total = 777", "entries_total = 777"],
      ["punch_card_uses", "returned_at = now(), return_kind = 'manual', return_reason = 'HACKED'", "return_reason = 'HACKED'"],
      ["consent_blocklist", "removed_at = now(), removed_reason = 'other'", "removed_at is not null"],
      ["quote_templates", "name = 'HACKED'", "name = 'HACKED'"],
      ["quote_template_lines", "name = 'HACKED'", "name = 'HACKED'"],
      ["completeness_settings", "fields = '{city}'", "fields = '{city}'"],
      // A mark no real leave holds (they end 41-45 days ahead), relative so it never turns into a natural date (RVW-39).
      ["member_leaves", "ends_on = current_date + 400", "ends_on = current_date + 400"],
      ["conversion_field_maps", "target_field_id = null", "target_field_id is null"],
      ["card_layouts", "groups = '[]'", "groups = '[]'"],
      ["lead_score_rules", "points = 77", "points = 77"],
      ["lead_distribution_settings", "weights = '{}'", "weights = '{}'"],
      ["lead_routing_rules", "position = 777", "position = 777"],
      ["member_permissions", "permissions = '{}'", "permissions = '{}'"],
      ["custom_roles", "name = 'HACKED'", "name = 'HACKED'"],
      ["pipeline_access", "level = 'view'", "level = 'view'"],
      ["record_shares", "ends_on = '2999-01-01'", "ends_on = '2999-01-01'"],
      ["api_keys", "name = 'HACKED'", "name = 'HACKED'"],
      ["accountant_access", "email = 'hacked@example.test'", "email = 'hacked@example.test'"],
      ["commission_plans", "name = 'HACKED'", "name = 'HACKED'"],
      ["commission_plan_rules", "rate_bp = 7777", "rate_bp = 7777"],
      // touch_row stamps updated_at; the SET reads no column, so the update policy alone decides
      ["commission_plan_members", `plan_id = '${ids.commissionPlanA}'`, "updated_at > created_at"],
      ["commission_splits", "share_bp = 7777", "share_bp = 7777"],
      ["commission_statements", "total_agorot = 7777", "total_agorot = 7777"],
      ["external_calendars", "label = 'HACKED'", "label = 'HACKED'"],
      ["webhooks", "url = 'https://evil.example.co.il/x'", "url = 'https://evil.example.co.il/x'"],
      ["webhook_deliveries", "status = 'failed'", "status = 'failed'"],
      ["support_requests", "status = 'closed'", "status = 'closed'"],
      ["background_requests", "status = 'failed'", "status = 'failed'"],
    ];
    // which rows of each table belong to alice's organization
    const scope = (table: string): [string, unknown[]] =>
      table === "organizations" ? ["id = $1", [orgA]] : table === "profiles" ? ["id = $1", [a.id]] : ["organization_id = $1", [orgA]];

    const before: Record<string, number> = {};
    await asAdmin(async (q) => {
      for (const [table] of marks) {
        const [where, params] = scope(table);
        before[table] = await count(q, `select 1 from public.${table} where ${where}`, params);
        expect(before[table], `${table} has rows to protect`).toBeGreaterThan(0);
      }
    });

    for (const [table, set] of marks) {
      await asUser(mallory.id, (q) => q(`update public.${table} set ${set}`)).catch((err: { code?: string }) => {
        expect(["42501", "23503", "23505", "23514", "P0001"], `${table}: ${String(err)}`).toContain(err.code);
      });
    }
    await asAdmin(async (q) => {
      for (const [table, , detect] of marks) {
        const [where, params] = scope(table);
        const touched = await count(q, `select 1 from public.${table} where ${where} and (${detect})`, params);
        expect(touched, `${table} was modified`).toBe(0);
      }
    });

    for (const [table] of [...marks].reverse()) {
      await asUser(mallory.id, (q) => q(`delete from public.${table}`)).catch((err: { code?: string }) => {
        expect(["42501", "23503"], `${table}: ${String(err)}`).toContain(err.code);
      });
    }
    await asAdmin(async (q) => {
      for (const [table] of marks) {
        const [where, params] = scope(table);
        const after = await count(q, `select 1 from public.${table} where ${where}`, params);
        expect(after, `${table} lost rows`).toBe(before[table]);
      }
    });
  }, 60_000);

  it("cannot point a row of its own at another organization's rows", async () => {
    const statusB = await defaultLeadStatus(orgB);
    const pipeB = await defaultPipeline(orgB);

    // a lead in org B using org A's status
    const viaStatus = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'x')", [orgB, ids.statusA]),
      ),
    );
    expect(viaStatus.code).toBe("23503");

    // a contact in org B attached to org A's company
    const viaCompany = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.contacts (organization_id, first_name, company_id) values ($1, 'x', $2)", [orgB, ids.companyA]),
      ),
    );
    expect(viaCompany.code).toBe("23503");

    // SUB-01: a recurring billing of org B on org A's contact, and a line of org B on org A's billing
    for (const [sql, params] of [
      ["insert into public.recurring_billings (organization_id, contact_id, name, cycle, start_date, billing_day) values ($1, $2, 'x', 'monthly', current_date, 1)", [orgB, ids.contactA]],
      ["insert into public.recurring_billing_lines (organization_id, billing_id, description, unit_price_agorot) values ($1, $2, 'x', 1)", [orgB, ids.billingA]],
      // LNK-02: a payment link of org B on org A's contact, quote, order or document
      ["insert into public.payment_links (organization_id, contact_id, amount_agorot, expires_on, provider) values ($1, $2, 1, current_date + 1, 'fake')", [orgB, ids.contactA]],
      ["insert into public.payment_links (organization_id, accounting_document_id, amount_agorot, expires_on, provider) values ($1, $2, 1, current_date + 1, 'fake')", [orgB, ids.invoiceA]],
      // CMP-01: a campaign of org B on org A's segment
      ["insert into public.campaigns (organization_id, name, channel, segment_id) values ($1, 'x', 'email', $2)", [orgB, ids.segmentA]],
    ] as [string, unknown[]][]) {
      expect(["23503", "42501"], sql).toContain((await pgError(asUser(b.id, (q) => q(sql, params)))).code);
    }

    // a deal in org B inside org A's pipeline
    const viaPipeline = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'x', $2, $3)", [
          orgB,
          ids.pipelineA,
          ids.stageA,
        ]),
      ),
    );
    expect(viaPipeline.code).toBe("23503");

    // a deal in org B, org B's pipeline, attached to org A's contact
    const viaContact = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id) values ($1, 'x', $2, $3, $4)", [
          orgB,
          pipeB.pipelineId,
          pipeB.stages[0].id,
          ids.contactA,
        ]),
      ),
    );
    expect(viaContact.code).toBe("23503");

    // a task in org B assigned to a user who is not a member of org B
    const viaOwner = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.tasks (organization_id, title, owner_id) values ($1, 'x', $2)", [orgB, a.id]),
      ),
    );
    expect(viaOwner.code).toBe("23503");

    // a note in org B hung on org A's lead
    const viaActivity = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.activities (organization_id, type, body, lead_id) values ($1, 'note', 'x', $2)", [orgB, ids.leadA]),
      ),
    );
    expect(["42501", "23503"]).toContain(viaActivity.code);

    // a file in org B hung on org A's lead
    const viaFile = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.files (organization_id, lead_id, name, mime_type, size_bytes) values ($1, $2, 'x', 'text/plain', 1)", [orgB, ids.leadA]),
      ),
    );
    expect(["42501", "23503"]).toContain(viaFile.code);

    // DOC-01 follow-up: a file in org B hung on org A's document (B has the documents key, so only the tenant rules answer)
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"documents\": true}'::jsonb where organization_id = $1", [orgB]),
    );
    const viaDocumentFile = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.files (organization_id, accounting_document_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [
          orgB,
          ids.documentA,
        ]),
      ),
    );
    expect(["42501", "23503"]).toContain(viaDocumentFile.code);

    // PAY-01 follow-up: a file in org B hung on org A's payment (B has the payments key too)
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"payments\": true}'::jsonb where organization_id = $1", [orgB]),
    );
    const viaPaymentFile = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.files (organization_id, payment_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [orgB, ids.paymentA]),
      ),
    );
    expect(["42501", "23503"]).toContain(viaPaymentFile.code);

    // QUO-06: a file in org B hung on org A's quote
    const viaQuoteFile = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.files (organization_id, quote_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [orgB, ids.quoteA]),
      ),
    );
    expect(["42501", "23503"]).toContain(viaQuoteFile.code);

    // LIB-01: a file in org B hung on org A's library item, and an item of B in A's category
    const viaLibraryFile = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.files (organization_id, library_item_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [orgB, ids.libraryFileA]),
      ),
    );
    expect(["42501", "23503", "P0001"]).toContain(viaLibraryFile.code);
    const viaLibraryCategory = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.library_items (organization_id, category_id, kind, title, url) values ($1, $2, 'link', 'x', 'https://example.com/')", [orgB, ids.libraryCategoryA]),
      ),
    );
    expect(["42501", "23503"]).toContain(viaLibraryCategory.code);

    // a consent in org B recorded on org A's lead (CNS-01)
    const viaConsent = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'sms', 'granted', 'manual', 'x')", [orgB, ids.leadA]),
      ),
    );
    expect(["42501", "23503"]).toContain(viaConsent.code);

    // a meeting in org B about org A's lead, and org A's colleague added to org B's meeting
    const viaMeeting = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.meetings (organization_id, title, starts_at, ends_at, lead_id) values ($1, 'x', now(), now() + interval '1 hour', $2)", [orgB, ids.leadA]),
      ),
    );
    expect(["42501", "23503"]).toContain(viaMeeting.code);
    const meetingB = await asUser(b.id, async (q) =>
      (await q<{ id: string }>("insert into public.meetings (organization_id, title, starts_at, ends_at) values ($1, 'x', now(), now() + interval '1 hour') returning id", [orgB])).rows[0].id,
    );
    const viaParticipant = await pgError(
      asUser(b.id, (q) => q("insert into public.meeting_participants (organization_id, meeting_id, user_id) values ($1, $2, $3)", [orgB, meetingB, a.id])),
    );
    expect(viaParticipant.code).toBe("23503");
    const viaForeignMeeting = await pgError(
      asUser(b.id, (q) => q("insert into public.meeting_participants (organization_id, meeting_id, user_id) values ($1, $2, $3)", [orgB, ids.meetingA, b.id])),
    );
    expect(["42501", "23503"]).toContain(viaForeignMeeting.code);

    // a conversion mapping in org B from and to org A's custom fields (LEAD-06)
    const leadFieldB = await asUser(b.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'lead', 'b_note', 'הערה', 'text') returning id",
          [orgB],
        )
      ).rows[0].id,
    );
    for (const [lead, target] of [
      [ids.leadFieldA, null],
      [leadFieldB, ids.contactFieldA],
    ]) {
      const viaFieldMap = await pgError(
        asUser(b.id, (q) =>
          q("insert into public.conversion_field_maps (organization_id, lead_field_id, target_type, mode, target_field_id) values ($1, $2, 'contact', $3, $4)", [
            orgB,
            lead,
            target ? "field" : "none",
            target,
          ]),
        ),
      );
      expect(["23514", "23503"]).toContain(viaFieldMap.code);
    }

    // a product line in org B on org A's deal, and on org B's own deal with org A's product or price list (DLI-01)
    const dealB = await asUser(b.id, async (q) =>
      (
        await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'x', $2, $3) returning id", [
          orgB,
          pipeB.pipelineId,
          pipeB.stages[0].id,
        ])
      ).rows[0].id,
    );
    const viaDealLine = await pgError(
      asUser(b.id, (q) => q("insert into public.deal_lines (organization_id, deal_id, description) values ($1, $2, 'x')", [orgB, ids.dealA])),
    );
    expect(["42501", "23503"]).toContain(viaDealLine.code);
    const viaLineProduct = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.deal_lines (organization_id, deal_id, product_id, description, price_source) values ($1, $2, $3, 'x', 'product')", [orgB, dealB, ids.productA]),
      ),
    );
    expect(viaLineProduct.code).toBe("23503");
    const productB = await asUser(b.id, async (q) =>
      (await q<{ id: string }>("insert into public.products (organization_id, name) values ($1, 'מוצר של ב') returning id", [orgB])).rows[0].id,
    );
    // PRD-09: a bundle part in B's organization cannot point at A's product or A's bundle
    const bundleB = await asUser(b.id, async (q) =>
      (await q<{ id: string }>("insert into public.products (organization_id, name, kind) values ($1, 'חבילה של ב', 'bundle') returning id", [orgB])).rows[0].id,
    );
    const viaBundlePart = await pgError(
      asUser(b.id, (q) => q("insert into public.product_bundle_items (organization_id, bundle_id, component_id) values ($1, $2, $3)", [orgB, bundleB, ids.productA])),
    );
    expect(viaBundlePart.code).toBe("23503");
    const viaBundleOf = await pgError(
      asUser(b.id, (q) => q("insert into public.product_bundle_items (organization_id, bundle_id, component_id) values ($1, $2, $3)", [orgB, ids.bundleA, productB])),
    );
    expect(viaBundleOf.code).toBe("23503");
    // EXP-01: an expense in B's organization cannot point at A's deal, company, contact or category (B holds the key, so the
    // refusal is the link's, not the plan's)
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"expenses\": true}'::jsonb where organization_id = $1", [orgB]),
    );
    for (const [col, id] of [["deal_id", ids.dealA], ["supplier_company_id", ids.companyA], ["supplier_contact_id", ids.contactA], ["category_id", ids.expenseCategoryA]] as const) {
      const viaExpense = await pgError(
        asUser(b.id, (q) => q(`insert into public.expenses (organization_id, spent_on, amount_agorot, ${col}) values ($1, '2026-12-01', 100, $2)`, [orgB, id])),
      );
      expect(["42501", "23503"], col).toContain(viaExpense.code);
    }
    // PRD-06: a cost in B's organization cannot point at A's product
    const viaCostProduct = await pgError(
      asUser(b.id, (q) => q("insert into public.product_costs (organization_id, product_id, cost_agorot) values ($1, $2, 1)", [orgB, ids.productA])),
    );
    expect(viaCostProduct.code).toBe("23503");
    // PRD-06 follow-up: nor a line cost in B's organization at A's line
    const viaLineCost = await pgError(
      asUser(b.id, (q) => q("insert into public.deal_line_costs (organization_id, deal_line_id, cost_agorot) values ($1, $2, 1)", [orgB, ids.dealLineA])),
    );
    expect(["42501", "23503"]).toContain(viaLineCost.code);
    const viaLineList = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.deal_lines (organization_id, deal_id, product_id, description, price_source, price_list_id) values ($1, $2, $3, 'x', 'price_list', $4)", [
          orgB,
          dealB,
          productB,
          ids.priceListA,
        ]),
      ),
    );
    expect(viaLineList.code).toBe("23503");
    // QUO-01: a quote in B's organization cannot point at A's deal, contact or company; a line not at A's quote or product
    for (const [col, id] of [["deal_id", ids.dealA], ["contact_id", ids.contactA], ["company_id", ids.companyA]] as const) {
      const viaQuote = await pgError(
        asUser(b.id, (q) => q(`insert into public.quotes (organization_id, title, deal_id, ${col === "deal_id" ? "contact_id" : col}) values ($1, 'x', $2, $3)`, [orgB, col === "deal_id" ? id : dealB, col === "deal_id" ? null : id])),
      );
      expect(["42501", "23503", "P0001"], col).toContain(viaQuote.code);
    }
    const quoteB = await asUser(b.id, async (q) =>
      (await q<{ id: string }>("insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה של ב', $2) returning id", [orgB, dealB])).rows[0].id,
    );
    const viaQuoteLine = await pgError(asUser(b.id, (q) => q("insert into public.quote_lines (organization_id, quote_id, name) values ($1, $2, 'x')", [orgB, ids.quoteA])));
    expect(["42501", "23503"]).toContain(viaQuoteLine.code);
    // GAP-09: B cannot add a payment step to A's quote
    const viaQuoteStep = await pgError(
      asUser(b.id, (q) => q("insert into public.quote_payment_steps (organization_id, quote_id, name, percent_bp, milestone) values ($1, $2, 'x', 1, 'x')", [orgB, ids.quoteA])),
    );
    expect(["42501", "23503"]).toContain(viaQuoteStep.code);
    // ORD-01: B cannot add a line to A's order, nor order A's deal or quote
    const viaOrderLine = await pgError(asUser(b.id, (q) => q("insert into public.order_lines (organization_id, order_id, name) values ($1, $2, 'x')", [orgB, ids.orderA])));
    expect(["42501", "23503"]).toContain(viaOrderLine.code);
    // ORD-04: nor a payment step to A's order
    const viaOrderStep = await pgError(
      asUser(b.id, (q) => q("insert into public.order_payment_steps (organization_id, order_id, name, percent_bp, milestone) values ($1, $2, 'x', 1, 'x')", [orgB, ids.orderA])),
    );
    expect(["42501", "23503"]).toContain(viaOrderStep.code);
    // ORD-07: nor a delivery to A's order, nor a line of A's order in B's own delivery
    const viaDelivery = await pgError(asUser(b.id, (q) => q("insert into public.order_deliveries (organization_id, order_id) values ($1, $2)", [orgB, ids.shippedOrderA])));
    expect(["42501", "23503"]).toContain(viaDelivery.code);
    const viaDeliveryLine = await pgError(
      asUser(b.id, (q) => q("insert into public.order_delivery_lines (organization_id, delivery_id, order_line_id, quantity) values ($1, $2, $3, 1)", [orgB, ids.deliveryA, ids.shippedOrderLineA])),
    );
    expect(["42501", "23503"]).toContain(viaDeliveryLine.code);
    expect((await pgError(asUser(b.id, (q) => q("select public.order_from_deal($1, $2)", [orgA, ids.dealA])))).code).toBe("42501");
    expect((await pgError(asUser(b.id, (q) => q("select public.order_from_quote($1, $2)", [orgA, ids.quoteA])))).code).toBe("42501");
    expect((await pgError(asUser(b.id, (q) => q("select public.order_confirm($1, $2)", [orgA, ids.orderA])))).code).toBe("42501");
    // ORD-06 part two: B's own document or payment cannot name A's order
    for (const sql of [
      "insert into public.accounting_documents (organization_id, deal_id, order_id, doc_type, number, amount_agorot) values ($1, $2, $3, 'receipt', 'B-ORD', 1)",
      "insert into public.payments (organization_id, deal_id, order_id, amount_agorot, method) values ($1, $2, $3, 1, 'cash')",
    ]) {
      const viaOrder = await pgError(asUser(b.id, (q) => q(sql, [orgB, dealB, ids.orderA])));
      expect(["42501", "23503", "P0001"], sql).toContain(viaOrder.code);
    }
    // PAY-02: B's allocation cannot name A's payment or A's document; B cannot bill A's proforma
    const viaAllocation = await pgError(
      asUser(b.id, (q) => q("insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, 1)", [orgB, ids.paymentA, ids.invoiceA])),
    );
    // RLS, the composite FK or the trigger's "same business" refusal (which answers the same whether the row exists or not)
    expect(["42501", "23503", "P0001"]).toContain(viaAllocation.code);
    // PAY-08: B's refund cannot name A's payment
    const viaRefund = await pgError(
      asUser(b.id, (q) => q("insert into public.payment_refunds (organization_id, payment_id, amount_agorot, method) values ($1, $2, 1, 'cash')", [orgB, ids.paymentA])),
    );
    expect(["42501", "23503", "P0001"]).toContain(viaRefund.code);
    // GAP-12: B's offset cannot name A's opening credit or A's invoice
    const viaOffset = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.opening_credit_allocations (organization_id, credit_document_id, document_id, amount_agorot) values ($1, $2, $3, 1)", [orgB, ids.openingCreditA, ids.contactInvoiceA]),
      ),
    );
    expect(["42501", "23503", "P0001"]).toContain(viaOffset.code);
    const viaProforma = await pgError(
      asUser(b.id, (q) =>
        q("insert into public.accounting_documents (organization_id, deal_id, proforma_id, doc_type, number, amount_agorot) values ($1, $2, $3, 'tax_invoice', 'B-PRO', 1)", [orgB, dealB, ids.invoiceA]),
      ),
    );
    expect(["42501", "23503", "P0001"]).toContain(viaProforma.code);
    // DOC-02: B's document cannot name A's quote or A's invoice as its source or original; B's line cannot hang on A's document
    for (const sql of [
      "insert into public.accounting_documents (organization_id, deal_id, quote_id, doc_type, number, amount_agorot) values ($1, $2, $3, 'tax_invoice', 'B-QUO', 1)",
      "insert into public.accounting_documents (organization_id, deal_id, original_document_id, doc_type, number, amount_agorot) values ($1, $2, $3, 'credit_invoice', 'B-ORIG', 1)",
    ]) {
      const viaSource = await pgError(asUser(b.id, (q) => q(sql, [orgB, dealB, sql.includes("quote_id") ? ids.quoteA : ids.invoiceA])));
      expect(["42501", "23503", "P0001"], sql).toContain(viaSource.code);
    }
    const viaLine = await pgError(
      asUser(b.id, (q) => q("insert into public.accounting_document_lines (organization_id, document_id, description) values ($1, $2, 'x')", [orgB, ids.documentA])),
    );
    expect(["42501", "23503", "P0001"]).toContain(viaLine.code);
    const viaQuoteProduct = await pgError(
      asUser(b.id, (q) => q("insert into public.quote_lines (organization_id, quote_id, product_id, name, price_source) values ($1, $2, $3, 'x', 'product')", [orgB, quoteB, ids.productA])),
    );
    expect(viaQuoteProduct.code).toBe("23503");
    // QUO-04: a template line of org B cannot point at A's template or A's product; B cannot save A's quote
    const templateB = await asUser(b.id, async (q) =>
      (await q<{ id: string }>("insert into public.quote_templates (organization_id, name) values ($1, 'תבנית של ב') returning id", [orgB])).rows[0].id,
    );
    const viaTemplateLine = await pgError(
      asUser(b.id, (q) => q("insert into public.quote_template_lines (organization_id, template_id, name, unit_price_agorot) values ($1, $2, 'x', 1)", [orgB, ids.templateA])),
    );
    expect(viaTemplateLine.code).toBe("23503");
    const viaTemplateProduct = await pgError(
      asUser(b.id, (q) => q("insert into public.quote_template_lines (organization_id, template_id, product_id, name) values ($1, $2, $3, 'x')", [orgB, templateB, ids.productA])),
    );
    expect(viaTemplateProduct.code).toBe("23503");
    const viaSave = await pgError(asUser(b.id, (q) => q("select public.quote_template_save($1, $2, 'x')", [orgB, ids.quoteA])));
    expect(viaSave.hint).toBe("quote_templates:quote");

    // sanity: the same inserts work with org B's own ids
    await asUser(b.id, (q) =>
      q("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'ליד של בוב')", [orgB, statusB]),
    );
  });

  it("cannot move a row to another organization", async () => {
    const leadB = await insertLead(b.id, orgB);
    const err = await pgError(
      asUser(b.id, (q) =>
        q("update public.leads set organization_id = $1, status_id = $2 where id = $3", [orgA, ids.statusA, leadB]),
      ),
    );
    expect(err.code).toBe("42501");
  });

  it("a team task stays inside its organization: unseen, not taken, not pointed at (TASK-07)", async () => {
    const [teamA, taskTeamA] = await asUser(a.id, async (q) => {
      const t = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'שירות א') returning id", [orgA])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [orgA, t, a.id]);
      const task = (await q<{ id: string; owner_id: string | null }>(
        "insert into public.tasks (organization_id, title, team_id) values ($1, 'משימת צוות של א', $2) returning id, owner_id",
        [orgA, t],
      )).rows[0];
      expect(task.owner_id).toBeNull();
      return [t, task.id];
    });
    await asUser(b.id, async (q) => {
      expect(await count(q, "select 1 from public.tasks where id = $1", [taskTeamA])).toBe(0);
      expect((await q("update public.tasks set owner_id = $2 where id = $1", [taskTeamA, b.id])).rowCount).toBe(0);
    });
    for (const org of [orgA, orgB]) {
      expect((await pgError(asUser(b.id, (q) => q("select public.take_task($1, $2)", [org, taskTeamA])))).code, org).toBe("42501");
    }
    // a task of org B given to org A's team, and org B's member put in org A's team
    const viaTeam = await pgError(
      asUser(b.id, (q) => q("insert into public.tasks (organization_id, title, team_id) values ($1, 'x', $2)", [orgB, teamA])),
    );
    expect(["42501", "23503"]).toContain(viaTeam.code);
    const intoTeam = await pgError(
      asUser(b.id, (q) => q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [orgB, teamA, b.id])),
    );
    expect(["42501", "23503"]).toContain(intoTeam.code);
    expect(await asAdmin(async (q) => (await q<{ owner_id: string | null }>("select owner_id from public.tasks where id = $1", [taskTeamA])).rows[0].owner_id)).toBeNull();
  });

  it("cannot reach another organization through the RPC functions", async () => {
    const convert = await pgError(asUser(b.id, (q) => q("select public.convert_lead($1)", [ids.leadA])));
    expect(convert.code).toBe("P0002");

    const invite = await pgError(
      asUser(b.id, (q) => q("select public.create_invitation($1, 'bob2@example.test')", [orgA])),
    );
    expect(invite.code).toBe("42501");

    const transfer = await pgError(asUser(b.id, (q) => q("select public.transfer_ownership($1, $2)", [orgA, b.id])));
    expect(transfer.code).toBe("42501");
  });

  it("a user who belongs to two organizations keeps them apart", async () => {
    // bob is invited into org A as a member, and still owns org B
    const token = await asUser(a.id, async (q) =>
      (await q<{ t: string }>("select public.create_invitation($1, $2) as t", [orgA, b.email])).rows[0].t,
    );
    await asUser(b.id, (q) => q("select public.accept_invitation($1)", [token]));

    await asUser(b.id, async (q) => {
      expect(await count(q, "select 1 from public.organizations")).toBe(2);
      // org A's default visibility is 'org', so bob now sees alice's lead...
      expect(await count(q, "select 1 from public.leads where id = $1", [ids.leadA])).toBe(1);
      // ...but as a plain member he cannot edit it or read the audit log
      expect((await q("update public.leads set full_name = 'x' where id = $1", [ids.leadA])).rowCount).toBe(0);
      expect(await count(q, "select 1 from public.audit_log where organization_id = $1", [orgA])).toBe(0);
    });

    // and alice still sees nothing of org B
    await asUser(a.id, async (q) => {
      expect(await count(q, "select 1 from public.leads where organization_id = $1", [orgB])).toBe(0);
      expect(await count(q, "select 1 from public.organizations where id = $1", [orgB])).toBe(0);
    });
  });
});
