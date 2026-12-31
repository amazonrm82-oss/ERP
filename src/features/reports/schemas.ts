// FXC-12: the shape of every public.report_* result, checked before the app shapes it.
// A renamed or missing key used to read as zero; now it stops the report with a clear
// message. Keys the SQL adds are allowed here (z.object strips them) but fail the
// database test 89-report-shapes, which compares every result with its saved sample in
// tests/unit/fixtures/reports/. Change the SQL, this file and the sample together.

import { z } from "zod";

import { GOAL_METRIC_KEYS, GOAL_PERIODS, GOAL_SCOPES, type GoalMetric } from "@/features/goals/metrics";
import { SUPPORT_LINE } from "@/lib/support-phone";
import { serverLog } from "@/lib/log-server";

const count = z.number().int().nonnegative();
const amount = z.number();
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const id = uuid.nullable();
const text = z.string().nullable();
const decimal = z.number().nullable();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}/);

const stage = z.object({ stage_id: id, name: text, position: z.number() });

const responseMeasures = {
  leads: count,
  contacted: count,
  within_target: count,
  avg_minutes: decimal,
  median_minutes: decimal,
};

const forecastLine = z.object({ deals: count, amount, weighted: amount });
const forecastSplit = { deals: count, amount, weighted: amount, month_weighted: amount, overdue_deals: count, overdue_weighted: amount };

// MNY-05 / MNY-01: the open deals that need a decision (report_pipeline_cleanup's rows)
const cleanupDeals = z.array(
  z.object({
    id: uuid,
    name: text,
    owner_id: id,
    pipeline_id: uuid,
    stage_id: uuid,
    stage_name: text,
    stage_position: z.number(),
    amount_agorot: amount,
    contact_id: id,
    expected_close_date: day.nullable(),
    days_in_stage: count,
    limit_days: count,
    last_activity_at: text,
    idle_days: count,
    stuck: z.boolean(),
    overdue: z.boolean(),
  }),
);

// MNY-01: one group of "כסף שמחכה": its count and amount over all rows, and at most 300 rows
const moneyGroup = <T extends z.ZodTypeAny>(row: T) => z.object({ count, amount, rows: z.array(row) });

// MNY-06: one type of customer message in a month
const monthlyMessages = z.object({ queued: count, sent: count }).strict();

export const REPORT_SCHEMAS = {
  report_leads_by_source: z.array(
    z.object({ source_id: id, source_name: text, campaign: text, leads: count, converted: count, won: count, revenue: amount }),
  ),
  report_funnel: z.object({
    leads: z.object({ created: count, contacted: count, converted: count, won: count }),
    pipeline_id: id,
    stages: z.array(stage.extend({ reached: count })),
    deals: z.object({ deals: count, won: count, lost: count }),
  }),
  report_response_time: z.array(z.object({ owner_id: id, within_hour: count, ...responseMeasures })),
  report_response_breakdown: z.object({
    target_minutes: z.number().positive(),
    by_source: z.array(z.object({ source_id: id, source_name: text, ...responseMeasures })),
    by_hour: z.array(z.object({ hour: z.number().int().min(0).max(23), ...responseMeasures })),
  }),
  report_rep_performance: z.array(
    z.object({ owner_id: id, won: count, lost: count, won_amount: amount, open_count: count, open_amount: amount }),
  ),
  report_activity: z.object({
    by_user: z.array(
      z.object({ user_id: id, note: count, call: count, meeting: count, messages: count, tasks_done: count }),
    ),
    by_day: z.array(z.object({ day, activities: count, tasks_done: count })),
  }),
  report_forecast: z.array(z.object({ month: day.nullable(), deals: count, amount, weighted: amount })),
  report_lost_reasons: z.object({
    by_reason: z.array(z.object({ reason: text, deals: count, amount })),
    // the stage a deal was lost from comes from its stage-change history; a deal with none
    // (created lost, or moved before history was kept) has no stage: id, name and position null
    by_stage: z.array(z.object({ stage_id: id, name: text, position: z.number().nullable(), deals: count })),
    by_owner: z.array(z.object({ owner_id: id, deals: count, amount })),
    by_competitor: z.array(z.object({ competitor: text, deals: count, amount })),
  }),
  // CAL-11: meetings that START in the period, per organizer; no_show_rate is null below no_show_min
  // meetings held or missed; "led" = a held meeting with one deal picked (its own, its lead's conversion
  // deal, else its contact's deal created after it) won within led_window_days of its start; each deal
  // once per organizer and once in totals
  report_meetings: z.object({
    led_window_days: count,
    no_show_min: count,
    totals: z.object({
      meetings: count,
      held: count,
      no_show: count,
      no_show_rate: decimal,
      cancelled: count,
      not_updated: count,
      upcoming: count,
      led_meetings: count,
      won_deals: count,
      won_amount: amount,
    }),
    by_owner: z.array(
      z.object({
        owner_id: id,
        meetings: count,
        held: count,
        no_show: count,
        no_show_rate: decimal,
        cancelled: count,
        not_updated: count,
        upcoming: count,
        led_meetings: count,
        won_deals: count,
        won_amount: amount,
      }),
    ),
    deals: z.array(z.object({ deal_id: uuid, name: text, amount, closed_at: z.string(), owner_id: id, meetings: count })),
  }),
  report_cycle_length: z.object({
    won: count,
    avg_days: decimal,
    median_days: decimal,
    from_lead: count,
    avg_days_from_lead: decimal,
    stages: z.array(stage.extend({ avg_days: decimal, moves: count })),
  }),
  // DEAL-01 (stuck by time in stage): stuck and postponed replace idle
  report_stuck_deals: z.array(
    z.object({
      id: uuid,
      name: text,
      owner_id: id,
      pipeline_id: id,
      stage_name: text,
      amount_agorot: amount,
      limit_days: count,
      stage_entered_at: text,
      days_in_stage: count,
      snoozed_until: text,
      last_activity_at: text,
      idle_days: count,
      next_task_at: text,
      next_meeting_at: text,
      stuck: z.boolean(),
      postponed: z.boolean(),
      no_next_step: z.boolean(),
    }),
  ),
  report_revenue: z.object({
    by_month: z.array(z.object({ month: day, deals: count, amount })),
    by_owner: z.array(z.object({ owner_id: id, deals: count, amount })),
    by_customer: z.array(z.object({ name: text, company_id: id, contact_id: id, deals: count, amount })),
  }),
  // RPT-01: the lines of the deals won in the period, by product and billing; stored line totals
  report_revenue_by_product: z.object({
    totals: z.object({
      deals: count,
      deals_with_lines: count,
      products: count,
      deals_without_lines: count,
      amount_without_lines: amount,
      deals_with_vat: count,
      deals_without_vat: count,
      // DSC-01: an accepted quote's document discount split between its deal's lines
      deals_with_document_discount: count,
      document_discount_agorot: amount,
    }),
    // one total per billing (null = a line saved before DLI-04, in its deal's period); never added together
    by_billing: z.array(z.object({ billing: z.enum(["one_time", "monthly", "quarterly", "yearly"]).nullable(), lines: count, deals: count, amount })),
    by_product: z.array(
      z.object({
        product_id: id,
        name: text,
        billing: z.enum(["one_time", "monthly", "quarterly", "yearly"]).nullable(),
        quantity: z.number(),
        deals: count,
        amount,
      }),
    ),
  }),
  // RPT-01: new recurring revenue (MRR) of the recurring deals won in the period, by close month and owner
  report_recurring_revenue: z.object({
    currency: z.literal("ILS"),
    totals: z.object({
      deals: count,
      new_mrr: amount,
      monthly_deals: count,
      monthly_mrr: amount,
      yearly_deals: count,
      yearly_mrr: amount,
      yearly_amount: amount,
      deals_without_amount: count,
      deals_with_vat: count,
      deals_without_vat: count,
    }),
    by_month: z.array(
      z.object({ month: day, deals: count, new_mrr: amount, monthly_deals: count, monthly_mrr: amount, yearly_deals: count, yearly_mrr: amount }),
    ),
    by_owner: z.array(z.object({ owner_id: id, deals: count, new_mrr: amount })),
  }),
  // DLI-06: the same won lines by the category their product is in today; free lines and uncategorized products apart
  report_revenue_by_category: z.object({
    totals: z.object({
      deals: count,
      deals_with_lines: count,
      categories: count,
      deals_without_lines: count,
      amount_without_lines: amount,
      deals_with_vat: count,
      deals_without_vat: count,
      deals_with_document_discount: count,
      document_discount_agorot: amount,
    }),
    by_billing: z.array(z.object({ billing: z.enum(["one_time", "monthly", "quarterly", "yearly"]).nullable(), lines: count, deals: count, amount })),
    by_category: z.array(
      z.object({
        kind: z.enum(["category", "uncategorized", "free"]),
        category_id: id,
        name: text,
        parent_id: id,
        parent_name: text,
        billing: z.enum(["one_time", "monthly", "quarterly", "yearly"]).nullable(),
        products: count,
        deals: count,
        amount,
      }),
    ),
    by_top: z.array(z.object({ category_id: uuid, name: z.string(), billing: z.enum(["one_time", "monthly", "quarterly", "yearly"]).nullable(), products: count, deals: count, amount })),
  }),
  // DLI-06: gross profit from the cost kept on each line; {allowed: false} and nothing else for those who may not see costs
  report_gross_profit: z.union([
    z.object({
      allowed: z.literal(true),
      totals: z.object({ deals: count, deals_with_costs: count, lines: count, costed_lines: count, uncosted_lines: count, deals_with_document_discount: count }),
      by_billing: z.array(
        z.object({ billing: z.enum(["one_time", "monthly", "quarterly", "yearly"]).nullable(), lines: count, deals: count, revenue: amount, cost: amount, profit: amount, margin_bp: decimal }),
      ),
      by_product: z.array(
        z.object({
          product_id: id,
          name: text,
          billing: z.enum(["one_time", "monthly", "quarterly", "yearly"]).nullable(),
          quantity: z.number(),
          deals: count,
          revenue: amount,
          cost: amount,
          profit: amount,
          margin_bp: decimal,
        }),
      ),
    }),
    z.object({ allowed: z.literal(false) }).strict(),
  ]),
  report_summary: z.object({
    leads: count,
    leads_prev: count,
    won: count,
    won_prev: count,
    won_amount: amount,
    won_amount_prev: amount,
    lost: count,
    lost_prev: count,
    open: count,
    open_amount: amount,
    weighted_amount: amount,
    overdue_tasks: count,
  }),
  // GOL-04: open deals weighted by expected close month against the month's won_amount goal
  report_goal_forecast: z.object({
    today: day,
    goal_scope: z.enum(["org", "user"]),
    // the caller sees every deal the goal is about; false (or a pipeline picked): goal is null
    complete: z.boolean(),
    months: z.array(z.object({ month: day, deals: count, amount, weighted: amount, won_amount: amount, goal: amount.nullable() })),
    overdue: forecastLine,
    undated: forecastLine,
    by_owner: z.array(z.object({ owner_id: id, ...forecastSplit })),
    by_stage: z.array(stage.extend({ pipeline_id: id, pipeline_name: text, ...forecastSplit })),
    overdue_deals: z.array(
      z.object({ id: uuid, name: text, owner_id: id, pipeline_id: uuid, stage_name: text, amount_agorot: amount, weighted: amount, expected_close_date: day }),
    ),
  }),
  // MNY-05: open deals that need a decision (stuck, or past the expected close date; postponed ones left out),
  // each once; the totals split them once each (overdue = overdue and not stuck)
  report_pipeline_cleanup: z.object({
    today: day,
    stuck: z.object({ deals: count, amount }),
    overdue: z.object({ deals: count, amount }),
    deals: cleanupDeals,
  }),
  // MNY-01: the main number (deals to close: the cleanup's stuck and overdue, each once) and, apart,
  // the estimate of unhandled leads by the average won deal (null with fewer than five in 90 days)
  report_money_waiting: z.object({
    today: day,
    to_close: z.object({ deals: count, amount }),
    stuck: z.object({ deals: count, amount }),
    overdue: z.object({ deals: count, amount }),
    deals: cleanupDeals,
    estimate: z.object({
      leads: count,
      won_deals: count,
      average: amount.nullable(),
      amount: amount.nullable(),
      days: count,
      min_deals: count,
    }),
    leads: z.array(
      z.object({
        id: uuid,
        full_name: text,
        company_name: text,
        phone: text,
        phone_e164: text,
        email: text,
        owner_id: id,
        created_at: z.string(),
      }),
    ),
    // the VAT mark of every amount (owner: all with VAT): included (rate > 0), none (no VAT), unknown (status not set)
    vat: z.object({ mode: z.enum(["included", "none", "unknown"]), rate_bp: z.number().int().nonnegative().nullable() }),
    // quotes sent and not answered (null without the `quotes` flag); a quote with alternatives not chosen yet counts its
    // base plus its cheapest alternative (review of (927)): cheapest_alternatives says how many
    quotes: moneyGroup(
      z.object({
        id: uuid,
        number: text,
        title: text,
        status: z.enum(["sent", "viewed"]),
        sent_at: z.string(),
        valid_until: day.nullable(),
        // the value counted: with VAT (before VAT while the business's VAT status is not set)
        amount_agorot: amount,
        net_agorot: amount,
        total_agorot: amount,
        deal_id: id,
        contact_id: id,
        owner_id: id,
        customer_name: text,
        cheapest_alternative: z.boolean(),
      }),
    )
      .extend({ cheapest_alternatives: count })
      .nullable(),
    // overdue debts (null without the `documents` and `payments` flags or the right to record payments); amount = the balances left
    debts: moneyGroup(
      z.object({
        id: uuid,
        doc_type: z.enum(["tax_invoice", "proforma", "opening_balance"]),
        number: text,
        doc_date: day,
        due_date: day,
        days_overdue: count,
        amount_agorot: amount,
        balance: amount,
        deal_id: id,
        contact_id: id,
        company_id: id,
        order_id: id,
        // the deal's contact, for a reminder when the document names no contact
        deal_contact_id: id,
        owner_id: id,
        customer_name: text,
      }),
    ).nullable(),
    // recurring deals renewing from today through 30 days ahead; amount = one period each, with VAT
    renewals: moneyGroup(
      z.object({
        id: uuid,
        name: text,
        owner_id: id,
        status: z.enum(["open", "won"]),
        billing_kind: z.enum(["monthly", "yearly"]),
        amount_agorot: amount.nullable(),
        renewal_date: day,
        contact_id: id,
      }),
    ),
    // RET-01 dormant customers (null for anyone but owners and admins): a company or a contact without a company; amount =
    // count x the average won deal (null below five), value = their cumulative value (CON-11) on the same VAT basis, never added
    dormant: z
      .object({
        count,
        amount: amount.nullable(),
        value: amount,
        rows: z.array(
          z.object({
            kind: z.enum(["contact", "company"]),
            id: uuid,
            name: text,
            owner_id: id,
            last_purchase_on: day,
            value_agorot: amount,
          }),
        ),
      })
      .nullable(),
  }),
  // GOL-03: one row per goal the caller reads, with what was done in its period
  report_goal_progress: z.array(
    z.object({
      goal_id: uuid,
      scope: z.enum(GOAL_SCOPES),
      user_id: id,
      team_id: id,
      period: z.enum(GOAL_PERIODS),
      period_start: day,
      metric: z.enum(GOAL_METRIC_KEYS as [GoalMetric, ...GoalMetric[]]),
      target: count,
      // a collection goal's actual nets the refunds made in its period (PAY-08 (81) ב), so it may be below 0
      actual: z.number().int(),
      // a collection goal's refunds counted in its actual (positive agorot, 0 when none; owner's answer (83) א); null for
      // every other metric
      refunds: count.nullable(),
      elapsed: z.number().min(0).max(1),
    }),
  ),
  // SEG-02: the deals won in the period by first source and campaign (the converted lead's, else the contact's, else the
  // deal's own source); `from_*` say through which record each deal was attributed
  report_revenue_by_source: z.object({
    totals: z.object({ deals: count, amount, from_lead: count, from_contact: count, from_deal: count, without_source: count }),
    by_source: z.array(z.object({ source_id: id, source_name: text, deals: count, amount })),
    by_campaign: z.array(z.object({ source_id: id, source_name: text, campaign: text, deals: count, amount })),
  }),
  // ADS-04 / ADS-06: the leads made in the period by campaign and ad, how many relevant and won, and the pulled ad spend
  // (cost per lead / relevant lead / deal and ROI null without a cost, and every cost null when costs are not shown)
  report_ad_performance: z.union([
    z.object({ allowed: z.literal(false) }),
    z.object({
      allowed: z.literal(true),
      costs_shown: z.boolean(),
      has_account: z.boolean(),
      totals: z.object({
        leads: count,
        relevant: count,
        deals: count,
        revenue: amount,
        cost: amount.nullable(),
        cost_entries: count.nullable(),
        cost_per_lead: decimal,
        cost_per_relevant: decimal,
        cost_per_deal: decimal,
        roi: decimal,
      }),
      by_campaign: z.array(
        z.object({
          campaign: text,
          leads: count,
          relevant: count,
          deals: count,
          revenue: amount,
          cost: amount.nullable(),
          cost_per_lead: decimal,
          cost_per_relevant: decimal,
          cost_per_deal: decimal,
          roi: decimal,
        }),
      ),
      by_ad: z.array(z.object({ campaign: text, ad: text, leads: count, relevant: count, deals: count, revenue: amount })),
      // owner (804) ב: the platform's pulled spend (meta, google; 'other' has none) and its ratios, as on the campaigns
      by_platform: z.array(
        z.object({
          platform: z.enum(["meta", "google", "other"]),
          leads: count,
          relevant: count,
          deals: count,
          revenue: amount,
          cost: amount.nullable(),
          cost_per_lead: decimal,
          cost_per_relevant: decimal,
          cost_per_deal: decimal,
          roi: decimal,
        }),
      ),
    }),
  ]),
  // CNS-11: consents recorded by channel, state and source, blocklist entries by channel and reason, the customers'
  // unsubscribes and complaints, messages that went out and the unsubscribe rate (null with nothing sent); owners and admins
  report_consents: z.union([
    z.object({ allowed: z.literal(false) }),
    z.object({
      allowed: z.literal(true),
      from: day,
      to: day,
      consents: z.array(z.object({ channel: z.string(), state: z.string(), source: z.string(), count })),
      blocklist: z.array(z.object({ channel: z.string(), reason: z.string(), count })),
      channels: z.array(z.object({ channel: z.string(), sent: count, unsubscribes: count, complaints: count, unsubscribe_rate: decimal })),
      totals: z.object({ sent: count, unsubscribes: count, complaints: count, unsubscribe_rate: decimal, complaint_rate: decimal }),
    }),
  ]),
  // SEG-03: leads created, deals won (SEG-02's first-source rule) and the costs entered by hand, per first source and per
  // source and campaign; cost per lead and ROI are null without a cost (and cost per lead without leads)
  report_campaign_roi: z.union([
    z.object({ allowed: z.literal(false) }),
    z.object({
      allowed: z.literal(true),
      // BAL/COL's partial rule: no cost, cost per lead or ROI when the caller does not read every counted lead and won deal,
      // or may not read the costs (owners and admins)
      partial: z.boolean(),
      totals: z.object({
        leads: count,
        deals: count,
        revenue: amount,
        cost: amount.nullable(),
        cost_entries: count.nullable(),
        cost_per_lead: decimal,
        roi: decimal,
      }),
      // kind 'unsourced_costs': the costs entered with no source, a row of their own
      by_source: z.array(
        z.object({
          kind: z.enum(["source", "unsourced_costs"]),
          source_id: id,
          source_name: text,
          leads: count,
          deals: count,
          revenue: amount,
          cost: amount.nullable(),
          cost_per_lead: decimal,
          roi: decimal,
        }),
      ),
      // kind 'all_sources': a cost with a campaign and no source, against that campaign's leads and revenue of every source
      by_campaign: z.array(
        z.object({
          kind: z.enum(["source", "all_sources"]),
          source_id: id,
          source_name: text,
          campaign: z.string(),
          leads: count,
          deals: count,
          revenue: amount,
          cost: amount.nullable(),
          cost_per_lead: decimal,
          roi: decimal,
        }),
      ),
    }),
  ]),
  // CON-06: referrals made in the period, by the contact who referred
  report_referrals: z.object({
    totals: z.object({ referrals: count, referrers: count, customers: count, won_amount: amount }),
    by_referrer: z.array(
      z.object({ referrer_id: uuid, referrer_kind: z.enum(["contact", "lead"]), name: text, referred: count, customers: count, won_amount: amount }),
    ),
  }),
  // QUO-17: quotes sent in the period (each version chain once, by its newest sent version), the acceptance rate (null
  // below rate_min decided), hours from sending to acceptance, and the quotes open now
  // BAL-03: debt aging for the business; {allowed: false} without the rights or keys, {allowed, partial} when a row is hidden
  report_debt_aging: z.union([
    z.object({
      allowed: z.literal(true),
      partial: z.literal(false),
      today: day,
      totals: z.object({
        current: amount,
        d1_30: amount,
        d31_60: amount,
        d61_90: amount,
        d91_plus: amount,
        total: amount,
        overdue: amount,
        customers: count,
        documents: count,
      }),
      customers: z.array(
        z.object({
          kind: z.enum(["company", "contact", "deal"]),
          id: uuid,
          name: text,
          current: amount,
          d1_30: amount,
          d31_60: amount,
          d61_90: amount,
          d91_plus: amount,
          total: amount,
          overdue: amount,
          documents: count,
          oldest_due_date: day.nullable(),
        }),
      ),
    }),
    z.object({ allowed: z.literal(true), partial: z.literal(true) }).strict(),
    z.object({ allowed: z.literal(false) }).strict(),
  ]),
  // COL-06: payments collected in the period (recorded/confirmed) by month, method and rep, and the collection days of the
  // debt documents fully paid in it; {allowed: false} without the rights or keys; a partial view has rows but no totals
  report_collection: z.union([
    z
      .object({
        allowed: z.literal(true),
        partial: z.boolean(),
        today: day,
        from: day,
        to: day,
        // PAY-08 (81) ב: amount = the payments in full by paid_on; refunds = active refunds by refunded_on (net = amount - refunds)
        totals: z.object({ amount, payments: count, refunds: amount, refund_count: count, net: z.number().int() }).strict().nullable(),
        by_month: z.array(z.object({ month: day, amount, payments: count, refunds: amount, refund_count: count, net: z.number().int() }).strict()),
        by_method: z.array(
          z
            .object({
              method: z.enum(["credit", "transfer", "cash", "cheque", "bit_paybox", "standing_order", "other"]),
              amount,
              payments: count,
              refunds: amount,
              refund_count: count,
              net: z.number().int(),
            })
            .strict(),
        ),
        by_rep: z.array(z.object({ owner_id: id, amount, payments: count, refunds: amount, refund_count: count, net: z.number().int() }).strict()),
        // a partial view: every figure but min_documents is null (an unreadable allocation could hold the real last date)
        collection_days: z
          .object({
            min_documents: count,
            documents: count.nullable(),
            average_days: decimal,
            median_days: decimal,
            with_due_date: count.nullable(),
            average_days_late: decimal,
            late_documents: count.nullable(),
          })
          .strict(),
      })
      .strict(),
    z.object({ allowed: z.literal(false) }).strict(),
  ]),
  // PKG-07: active punch cards by kind, utilisation by product, cards expiring within `days` with entries left, and the
  // money for entries not used yet (paid current cards only); a partial view has every amount null; {allowed: false}
  // without the plan key or for an outsider
  // SUB-05: MRR of the live recurring billings (before VAT), new and churned customers per month, next month's cycles;
  // {allowed: false} without the plan key or for someone who does not record payments
  report_recurring_billing: z.union([
    z
      .object({
        allowed: z.literal(true),
        // review M3: the caller does not read every billing: no totals and no amounts per month
        partial: z.boolean(),
        currency: z.literal("ILS"),
        next_month: day,
        totals: z.object({
          mrr: amount,
          mrr_with_vat: amount,
          active_billings: count,
          active_customers: count,
          paused_billings: count,
          failed_billings: count,
          next_month: amount,
          next_month_with_vat: amount,
          next_month_cycles: count,
        }).nullable(),
        by_month: z.array(
          z.object({
            month: day,
            new_customers: count,
            new_mrr: amount.nullable(),
            new_mrr_with_vat: amount.nullable(),
            churned_customers: count,
            churned_mrr: amount.nullable(),
            churned_mrr_with_vat: amount.nullable(),
          }),
        ),
      })
      .strict(),
    z.object({ allowed: z.literal(false) }).strict(),
  ]),
  report_punch_cards: z.union([
    z
      .object({
        allowed: z.literal(true),
        partial: z.boolean(),
        today: day,
        days: count,
        totals: z
          .object({
            active: count,
            active_paid: count,
            active_manual: count,
            active_unpaid: count,
            pending: count,
            expired: count,
            expired_with_entries: count,
            // review finding 2: the paid ones among them, the cards expired_value sums
            expired_paid_with_entries: count,
            entries_total: count,
            entries_used: count,
            entries_left: count,
            unearned: count.nullable(),
            expired_value: count.nullable(),
            expiring: count,
            expiring_entries: count,
          })
          .strict(),
        by_product: z.array(
          z
            .object({
              product_id: uuid,
              name: text,
              cards: count,
              current_cards: count,
              entries_total: count,
              entries_used: count,
              entries_left: count,
              utilisation: decimal,
              unearned: count.nullable(),
            })
            .strict(),
        ),
        expiring_cards: z.array(
          z
            .object({
              card_id: uuid,
              contact_id: uuid,
              contact_name: text,
              name: z.string(),
              expires_on: day,
              entries_left: count,
              entries_total: count,
              kind: z.enum(["paid", "manual", "unpaid"]),
              // the contact is in the recycle bin: counted, but the row links nowhere
              contact_binned: z.boolean(),
            })
            .strict(),
        ),
      })
      .strict(),
    z.object({ allowed: z.literal(false) }).strict(),
  ]),
  // MNY-06: what the system did for the business in one month (business zone), counts only; owners and admins, else
  // {allowed: false}. Customer messages are queued OPS-04 jobs by type (`sent` = the provider took it).
  report_monthly_summary: z.union([
    z
      .object({
        allowed: z.literal(true),
        month: day,
        leads_distributed: count,
        automation_tasks: count,
        reminder_tasks: z.object({ collection: count, signature: count, contract_renewal: count }).strict(),
        customer_messages: z
          .object({
            collection: monthlyMessages,
            meeting_reminder: monthlyMessages,
            instant_reply: monthlyMessages,
            review_request: monthlyMessages,
          })
          .strict(),
        collected_after_reminder: z.object({ window_days: count, documents: count, payments: count }).strict(),
      })
      .strict(),
    z.object({ allowed: z.literal(false) }).strict(),
  ]),
  // TKT-06: tickets made in the period (times in wall-clock minutes, compliance against the stored due times) and the open
  // tickets now; rows by owner and by category
  report_tickets: z.object({
    totals: z.object({
      created: count,
      responded: count,
      resolved: count,
      avg_response_minutes: decimal,
      median_response_minutes: decimal,
      avg_resolve_minutes: decimal,
      median_resolve_minutes: decimal,
      response_measured: count,
      response_met: count,
      resolve_measured: count,
      resolve_met: count,
      response_rate: decimal,
      resolve_rate: decimal,
    }),
    open: z.object({
      total: count,
      new: count,
      open: count,
      waiting: count,
      urgent: count,
      high: count,
      normal: count,
      low: count,
      response_overdue: count,
      resolve_overdue: count,
    }),
    by_owner: z.array(
      z.object({
        owner_id: id,
        created: count,
        open_now: count,
        avg_response_minutes: decimal,
        avg_resolve_minutes: decimal,
        response_rate: decimal,
        resolve_rate: decimal,
      }),
    ),
    by_category: z.array(
      z.object({
        category_id: id,
        category_name: text,
        created: count,
        open_now: count,
        avg_response_minutes: decimal,
        avg_resolve_minutes: decimal,
        response_rate: decimal,
        resolve_rate: decimal,
      }),
    ),
  }),
  report_quotes: z.object({
    rate_min: count,
    totals: z.object({
      sent: count,
      viewed: count,
      waiting: count,
      accepted: count,
      rejected: count,
      expired: count,
      cancelled: count,
      acceptance_rate: decimal,
      accepted_amount: amount,
      avg_hours_to_accept: decimal,
      accepted_measured: count,
      open_count: count,
      open_amount: amount,
      // review of (927): open quotes with alternatives not chosen yet, counted at their base plus the cheapest alternative
      open_cheapest_alternatives: count,
    }),
    by_owner: z.array(
      z.object({
        owner_id: id,
        sent: count,
        accepted: count,
        rejected: count,
        acceptance_rate: decimal,
        accepted_amount: amount,
        avg_hours_to_accept: decimal,
        open_count: count,
        open_amount: amount,
      }),
    ),
  }),
} as const;

export type ReportFunction = keyof typeof REPORT_SCHEMAS;
export type ReportData<N extends ReportFunction> = z.infer<(typeof REPORT_SCHEMAS)[N]>;

export const REPORT_FUNCTIONS = Object.keys(REPORT_SCHEMAS) as ReportFunction[];

/** What the person sees when a report result does not have the expected shape. */
export const REPORT_SHAPE_MESSAGE = `לא הצלחנו להציג את הדוח: הנתונים שהתקבלו לא במבנה שהמערכת מכירה. הנתונים שלכם לא נפגעו. נסו שוב מאוחר יותר, ואם זה חוזר, פנו אלינו (${SUPPORT_LINE}).`;

/** A report result that failed its schema. `details` (paths only, no values) is for the server log. */
export class ReportShapeError extends Error {
  readonly report: ReportFunction;
  readonly details: string;

  constructor(report: ReportFunction, error: z.ZodError) {
    super(REPORT_SHAPE_MESSAGE);
    this.name = "ReportShapeError";
    this.report = report;
    this.details = error.issues
      .slice(0, 10)
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.code}`)
      .join("; ");
  }
}

/** The result of one report function, checked; throws ReportShapeError when it does not match. */
export function parseReportData<N extends ReportFunction>(name: N, data: unknown): ReportData<N> {
  const result = REPORT_SCHEMAS[name].safeParse(data);
  if (!result.success) {
    throw new ReportShapeError(name, result.error);
  }
  return result.data as ReportData<N>;
}

/** Every key path of a JSON value (array items merged, "[]" for an item), sorted: the shape without the values. */
export function keyPaths(value: unknown, prefix = ""): string[] {
  const paths = new Set<string>();
  const walk = (v: unknown, at: string) => {
    if (Array.isArray(v)) {
      for (const item of v) walk(item, `${at}[]`);
    } else if (v && typeof v === "object") {
      for (const [key, child] of Object.entries(v)) {
        const path = at ? `${at}.${key}` : key;
        paths.add(path);
        walk(child, path);
      }
    }
  };
  walk(value, prefix);
  return [...paths].sort();
}

/** Runs a report; a shape mismatch is logged and comes back as the Hebrew message instead of a thrown error. Other errors still throw. */
export async function withReportShape<T>(run: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; message: string }> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    if (error instanceof ReportShapeError) {
      // paths and issue codes only: no customer values in the log
      await serverLog("error", "report.shape_mismatch", { report: error.report, details: error.details });
      return { ok: false, message: error.message };
    }
    throw error;
  }
}
