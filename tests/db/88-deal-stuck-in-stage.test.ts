import { readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultPipeline, pgError } from "./helpers";
import { MIGRATIONS_DIR, migrationFile, staleConstraints, staleGrants, stalePolicies, staleRestores, staleTriggers } from "./rerun";

afterAll(closePool);

type U = { id: string };
type StuckRow = {
  id: string;
  name: string;
  stuck: boolean;
  no_next_step: boolean;
  days_in_stage: number;
  limit_days: number;
  idle_days: number;
  last_activity_at: string | null;
  snoozed_until: string | null;
  postponed: boolean;
};

// DEAL-02 gap: report_stuck_deals now reads the shared rule; re-running 0129 is followed by the file that redefines it
// GAP-12 redefines app.deal_attention_rows() of _deal_attention.sql last (import notes are not a deal's last activity)
// WAB-07 redefines app.import_record_worked() of _import_history.sql, and GAP-12 (opening balance) redefines it last
const RERUN = [
  "20261006012900_deal_stage_entered.sql",
  migrationFile("_deal_attention.sql"),
  migrationFile("_import_history.sql"),
  migrationFile("_whatsapp_chat_import.sql"),
  migrationFile("_opening_import_undo.sql"),
  // WAB-06 redefines app.deal_attention_rows() and the activity rules of _import_history.sql last (share notes)
  migrationFile("_share_note_rules.sql"),
  // COL-04 redefines app.import_record_worked() of _opening_import_undo.sql last (a reminder task is not work)
  migrationFile("_collection_reminder_import_undo.sql"),
  // RET-01 redefines app.automation_run_facts() / app.automation_event_still_holds() of _share_note_rules.sql last
  migrationFile("_dormant_customers.sql"),
  // RET-01 (64) ג redefines app.scheduled_customer_dormant() of _dormant_customers.sql last (the rule's start point)
  migrationFile("_dormant_activation.sql"),
  // RVW-64 redefines app.import_record_worked() of _collection_reminder_import_undo.sql last (a payment promise is work)
  migrationFile("_payment_promise_work.sql"),
  // MSG-03 redefines app.sample_untouched() of _payment_promise_work.sql last (a message keeps a sample lead or contact)
  migrationFile("_messages.sql"),
  // CNS-07 redefines public.job_message_may_send() of _messages.sql last
  migrationFile("_message_types.sql"),
  // MSG-02 (103) redefines app.job_payload_ok() of _message_types.sql and app.jobs_record_message() of _messages.sql last
  migrationFile("_service_message_send_rules.sql"),
  // MSG-02 (110)/(111) redefines the link rule of _service_message_send_rules.sql last (closed endings, business email)
  migrationFile("_message_link_tlds.sql"),
  // MSG-02 (113)/(114) redefines app.message_template_problem() of _message_link_tlds.sql last (glued addresses)
  migrationFile("_glued_address.sql"),
  // PKG-01 redefines app.sample_untouched() of _messages.sql and app.import_record_worked() of _payment_promise_work.sql last
  migrationFile("_punch_card_work.sql"),
  // MSG-06 redefines public.job_message_may_send() of _message_types.sql last (sending hours and the rate)
  migrationFile("_message_sending_hours.sql"),
  // MSG-05 redefines public.job_message_may_send() of _message_sending_hours.sql last (the caps and the counter)
  migrationFile("_message_usage_caps.sql"),
  // MSG-05/06 (133)-(136) redefines public.job_message_may_send() of _message_usage_caps.sql last
  migrationFile("_message_rate_holds.sql"),
  // the MSG-05/06 review redefines public.job_message_may_send() of _message_rate_holds.sql last
  migrationFile("_message_send_review_fixes.sql"),
  // PKG-03 redefines app.message_types() / app.service_message_types() of _message_types.sql and app.job_payload_ok() of
  // _service_message_send_rules.sql last (the punch_card_notice type)
  migrationFile("_punch_card_notice_messages.sql"),
  // PKG-03 (138)-(141) redefines app.seed_punch_card_message_templates() and app.send_punch_card_alerts() of
  // _punch_card_notice_messages.sql last
  migrationFile("_punch_card_alert_answers.sql"),
  // PKG-06 redefines app.sample_untouched(), app.import_record_worked(), app.send_punch_card_alerts() and the others of
  // the files above last (the service recipient)
  migrationFile("_punch_card_recipients.sql"),
  // IMP-04 redefines app.job_kinds() of _jobs_queue.sql and app.job_payload_ok() of _punch_card_notice_messages.sql last
  migrationFile("_background_jobs.sql"),
  // PKG-06 (156) redefines public.quote_public(), public.order_public() and app.punch_cards_erase() of the files above last
  // (the recipient's name as sent)
  migrationFile("_punch_recipient_names.sql"),
  // PKG-06 (167) ב redefines app.punch_cards_erase() of _punch_recipient_names.sql last (only the PDF as sent and the
  // order's PDF go); the pasted file gives app.recipient_pdf_drop() its body
  migrationFile("_recipient_erase_pdfs.sql"),
  migrationFile("_recipient_erase_pdfs_delete.sql"),
  // PKG-06 (168) ב redefines app.merge_punch_recipients() of _punch_recipient_names.sql last (the holding after a merge)
  migrationFile("_recipient_merge_holding.sql"),
  // CAL-12 redefines app.job_payload_ok() of _background_jobs.sql, app.message_merge_fields() /
  // app.message_type_fields() of _punch_card_notice_messages.sql and app.seed_punch_card_message_templates() of
  // _punch_card_alert_answers.sql last (the meeting's id and location; the punch card seed reads its own marks only)
  migrationFile("_meeting_customer_reminders.sql"),
  // EML-02 redefines app.job_payload_ok() of _meeting_customer_reminders.sql last (an email from the record card)
  migrationFile("_record_email.sql"),
  // SGN-01 redefines app.plan_key_defaults() of _meeting_customer_reminders.sql last (signatures and its monthly cap)
  migrationFile("_document_templates.sql"),
  // SMS-01 gives back org_message_settings.sms_sender_name's column grants, which _message_sending_hours.sql resets
  migrationFile("_sms_a_sender.sql"),
  // SMS-02 redefines app.job_payload_ok() of _record_email.sql and app.run_automation_actions() of _source_attribution.sql
  // last (an SMS from the record card or an automation)
  migrationFile("_sms_b_send.sql"),
  // SMS-01b redefines app.job_payload_ok() and public.job_message_may_send() of _sms_b_send.sql last (the sender check)
  migrationFile("_sms_d_sender_check.sql"),
  // SMS-01b review (8) replaces the table select grant of org_message_settings by column grants
  migrationFile("_sms_sender_approved_by_hidden.sql"),
  // EML-02 (198) ב redefines app.record_email_enqueue() of _record_email.sql last (library files with a service template)
  migrationFile("_record_email_library_service.sql"),
  // CNS-09/10 redefines app.consent_service_blocked() of _message_types.sql and app.consent_state_of() / app.consent_prepare()
  // of _import_consent_undo.sql last (an unsubscribe link's entry stops marketing only; a page re-subscribe of the person's own
  // unsubscribe)
  migrationFile("_consent_preference_links.sql"),
  // SGN-02 (224) ב redefines app.document_templates_check() of _document_templates.sql last (locked sections)
  migrationFile("_signature_documents.sql"),
  // the pasted erasure gives app.signature_pdf_drop() of _signature_documents.sql its body
  migrationFile("_signature_pdf_erase.sql"),
  // app.audit_erase_core() of _signature_documents.sql, defined again unchanged (a transport fix of the hosted copy)
  migrationFile("_audit_erase_core_again.sql"),
  // SGN-02 (234) ב redefines app.audit_erase_core() and app.signature_documents_erase() last
  migrationFile("_signature_erase_named.sql"),
  // SGN-03 redefines app.job_payload_ok() of _sms_d_sender_check.sql, app.message_merge_fields() / app.message_type_fields() of
  // _meeting_customer_reminders.sql and public.signature_document_send() of _signature_documents.sql last
  migrationFile("_signature_status_reminders.sql"),
  // RVW-77 redefines app.document_record_values() of _signature_documents.sql last
  migrationFile("_signature_fill_reader.sql"),
  // the weekly review of 11 November 2026 redefines app.jobs_record_message() of _service_message_send_rules.sql,
  // public.sms_sender_verify_start() of _sms_d_sender_check.sql and app.consent_preference_channels() /
  // public.consent_preferences_public() of _consent_preference_links.sql last (RVW-80, RVW-81, RVW-82)
  migrationFile("_review_1111_messaging.sql"),
  // CNS-10 (250) ב redefines app.consent_register_walk() / app.consent_prepare() of _consent_preference_links.sql and
  // app.consent_preference_channels() / public.consent_preferences_public() of _review_1111_messaging.sql last
  migrationFile("_staff_preference_link.sql"),
  // CNS-10 (254) ב redefines app.consent_register_walk_full() / app.consent_prepare() / app.consent_preference_channels() of
  // _staff_preference_link.sql last
  migrationFile("_staff_link_first_grant.sql"),
  // SGN-04 redefines app.document_templates_guard() of _document_templates.sql last
  migrationFile("_contract_renewals.sql"),
  // AUT-08 redefines app.job_payload_ok() and app.automation_send_sms() of _signature_status_reminders.sql and
  // app.run_automation_actions() of _sms_b_send.sql last
  migrationFile("_automation_send_email.sql"),
  // SPD-04 redefines app.job_payload_ok() of _automation_send_email.sql and the message type lists last
  migrationFile("_instant_reply.sql"),
  // COL-07 redefines app.job_payload_ok() of _instant_reply.sql and app.send_collection_reminders() last
  migrationFile("_collection_customer_reminders.sql"),
  // SGN-07 redefines public.signature_pdf_store, public.quote_signed_pdf_store, app.signature_pdf_source and
  // app.quote_signature_block last (the in-person rep)
  migrationFile("_in_person_signing.sql"),
  // LIB-02 redefines app.sample_untouched() of _punch_card_recipients.sql last
  migrationFile("_library_links.sql"),
  // LIB-02's answers (292)-(296) redefine app.scheduled_no_activity(), app.automation_run_facts() and
  // app.automation_event_still_holds() last (library_viewed is not activity)
  migrationFile("_library_link_answers.sql"),
  // the owner's answers of 12 November 2026 redefine app.send_contract_renewals() and the in-person functions last
  migrationFile("_signature_answers.sql"),
  // SPD-04 (282) ב redefines the template rule and app.message_templates_fixed_notice() of _instant_reply.sql last
  migrationFile("_instant_reply_editable.sql"),
  // MNY-04 (285) ג, (286) ב redefines the anomaly detectors of _anomaly_alerts.sql last
  migrationFile("_anomaly_alert_settings.sql"),
  // RET-02 redefines app.job_payload_ok(), the message type lists, app.message_merge_fields(),
  // app.message_notice_template_problem() and app.plan_key_defaults() last
  migrationFile("_review_requests.sql"),
  // BIZ-01 redefines app.plan_key_defaults() and app.guard_form() last
  migrationFile("_business_page.sql"),
  // SPD-04 (305) ב redefines the offer rule of _instant_reply_editable.sql last
  migrationFile("_instant_reply_offer_words.sql"),
  // RET-02 (307) ב redefines app.review_url_ok() last
  migrationFile("_review_url_any_https.sql"),
  // RET-02 (309) ב redefines app.job_payload_ok() and the review request job last
  migrationFile("_review_requests_leads.sql"),
  // LIB-02 (299) ב redefines app.library_link_mark_viewed() last
  migrationFile("_library_link_notice_owner.sql"),
  // BIZ-01 (314) ב redefines app.business_pages_check() and app.business_pages_make_form() last
  migrationFile("_business_page_routing.sql"),
  // BIZ-01 (316) ב sets the business_pages_audit trigger last
  migrationFile("_business_page_new_link.sql"),
  // owner (330) א, (331) א redefine app.plan_key_defaults() last
  migrationFile("_free_plan_quotes.sql"),
  // SUB-01..05 (eight parts, in name order) redefine app.plan_key_defaults(), public.log_export(), app.audit_erase_core(),
  // app.sample_untouched() and app.import_record_worked() last
  migrationFile("_recurring_billing.sql"),
  migrationFile("_recurring_billing_rules.sql"),
  migrationFile("_recurring_billing_lines.sql"),
  migrationFile("_recurring_billing_cycles.sql"),
  migrationFile("_recurring_billing_job.sql"),
  migrationFile("_recurring_billing_report.sql"),
  migrationFile("_recurring_billing_erase.sql"),
  migrationFile("_recurring_billing_links.sql"),
  // VRT-03 redefines app.sample_untouched() last (the sample punch card) and public.sample_data_add() of _setup_checklist.sql
  migrationFile("_sample_data_kits.sql"),
  migrationFile("_sample_data_kits_add.sql"),
  // BIZ-05 redefines app.plan_key_defaults() and public.plans_public() (the key), then the three not-activity rules
  migrationFile("_prefill_forms.sql"),
  migrationFile("_prefill_entry_rules.sql"),
  // RVW-89 redefines app.jobs_record_message(), app.message_send_refusal_text() and app.message_send_refused() last
  migrationFile("_composer_refusal_notices.sql"),
  // review 2026-11-13 (RVW-91..95) redefines app.import_record_worked() and app.lead_retention_candidates() last
  migrationFile("_review_1113_database.sql"),
  // EML-02 (15 November 2026) redefines the card send's enqueue and refusal functions last
  migrationFile("_card_email_fields.sql"),
  // USR-11 / WAB-03 redefines app.job_kinds(), app.job_payload_ok() and app.plan_key_defaults() last
  migrationFile("_daily_digest.sql"),
  // QUO-18 redefines app.job_payload_ok() and the two composers last
  migrationFile("_quote_message_send.sql"),
  // QUO-18 reminders redefine app.plan_key_defaults(), public.plans_public() and app.quote_message_refusal() last
  migrationFile("_quote_reminders.sql"),
  // owner (385) ב redefines the quote page and link functions last
  migrationFile("_quote_links_many.sql"),
  // RPT-03 redefines app.job_kinds() and app.job_payload_ok() last (report.send)
  migrationFile("_scheduled_reports.sql"),
  // USR-09 redefines app.job_kinds() and app.job_payload_ok() last (invite.send)
  migrationFile("_staff_invite_email.sql"),
  // LNK-02 redefines app.sample_untouched() and app.import_record_worked() last
  migrationFile("_payment_links_work.sql"),
  // DOC-07 redefines app.job_kinds() and app.job_payload_ok() last (invoice.issue)
  migrationFile("_invoice_issue.sql"),
  // RVW-110 redefines app.email_compose_core() of _quote_message_send.sql last (no file once the sender left)
  migrationFile("_email_sender_gone_files.sql"),
  // owner (399) א redefines public.job_message_may_send() and the two composers last (the deletion wait waits)
  migrationFile("_org_deletion_messages_wait.sql"),
  // owner (400) א redefines the quote link and reminder functions last (a revoke stops the reminders)
  migrationFile("_quote_revoke_stops_reminders.sql"),
  // owner (401) א redefines app.merge_prefill_links() last (a converted lead's links move)
  migrationFile("_prefill_links_convert.sql"),
  // DOC-10 redefines public.invoice_issue_record() of _invoice_issue.sql last (the allocation outcome)
  migrationFile("_allocation_failure.sql"),
  // DOC-13 redefines public.invoice_issue_claim() and public.invoice_issue_record() last (the provider's customer)
  migrationFile("_invoice_provider_customers.sql"),
  // DOC-14 redefines the claim, the record and app.invoice_issue_payload_erased() last (credit invoices)
  migrationFile("_invoice_credit.sql"),
  // LNK-02 redefines app.job_kinds(), app.job_payload_ok() and app.payment_links_check() last (payment_link.create)
  migrationFile("_payment_link_pages.sql"),
  // LNK-04 redefines app.payment_links_check() last (the provider's payment id)
  migrationFile("_payment_link_webhook.sql"),
  // LNK-07 redefines app.job_kinds() and app.job_payload_ok() last (payment_link.refund)
  migrationFile("_payment_link_refunds.sql"),
  // LNK-04b redefines public.payment_link_webhook() last (the closed-business owner notice)
  migrationFile("_payment_link_closed_notice.sql"),
  // SMS-05b redefines app.jobs_record_message() of _composer_refusal_notices.sql last (the 'unknown' message status)
  migrationFile("_sms_unknown_outcome.sql"),
  // WEB-05 redefines app.job_kinds() and app.job_payload_ok() last (signup.send)
  migrationFile("_signup_service_emails.sql"),
  // SMS-06 redefines public.job_message_may_send(), public.record_sms_send(), public.sms_sender_verify_start() and
  // app.collection_sms_room() last (the prepaid SMS balance)
  migrationFile("_sms_packs.sql"),
  // RVW-125 redefines public.sms_job_compose() last (the rate slots given back)
  migrationFile("_sms_balance_rate_give_back.sql"),
  // RVW-126 redefines app.queue_signup_emails() and public.signup_job_compose() last (the welcome's window)
  migrationFile("_signup_welcome_window.sql"),
  // RVW-128 redefines app.sample_untouched() and app.import_record_worked() last (a live invoice issue request is work)
  migrationFile("_invoice_requests_work.sql"),
  // RVW-123 redefines public.invoice_issue_claim() last (the late answer holds ids only)
  migrationFile("_invoice_claim_late_ids.sql"),
  // RVW-124 redefines app.invoice_issue_open() and app.invoice_credit_open() last (the caps on new requests)
  migrationFile("_invoice_issue_caps.sql"),
  // RVW-121 redefines app.payment_links_check() last (a paid link is detached, not purged)
  migrationFile("_payment_link_detach.sql"),
  // WEB-05 review redefines app.queue_signup_emails() and public.signup_job_compose() last (the name rules, the loop order)
  migrationFile("_signup_email_review.sql"),
  // LNK-05 redefines app.payment_links_check(), public.payment_link_webhook(), app.scheduled_no_activity(),
  // app.automation_run_facts() and app.automation_event_still_holds() last (the failed and abandoned links), and app.automation_send_email() /
  // app.automation_send_sms() of _card_email_fields.sql (the service-only check at send time)
  migrationFile("_payment_link_outcomes.sql"),
  // LNK-06 redefines public.quote_public() and public.order_public() last (the pay buttons)
  migrationFile("_payment_link_pay_buttons.sql"),
  // DOC-15 part 3: the merge fields, the notice fields, job_payload_ok, the email composer and the invoice openers, last
  migrationFile("_document_message_send.sql"),
  migrationFile("_document_message_payload.sql"),
  migrationFile("_document_message_compose.sql"),
  migrationFile("_document_delivery_provider.sql"),
  // DOC-15 part 3 (review): public.invoice_issue_record() of _invoice_credit.sql last
  migrationFile("_document_message_record.sql"),
  // DOC-15 (owner (453) ב): app.sms_compose_core() last
  migrationFile("_document_message_sms.sql"),
  // BIL-04 redefines app.job_kinds() and app.job_payload_ok() last (billing.charge)
  migrationFile("_billing_job_kind.sql"),
  // RVW-133 redefines app.sample_untouched() and app.import_record_worked() last (a closed or checked request is not work)
  migrationFile("_invoice_requests_work_closed.sql"),
  // RVW-134 redefines public.payment_link_refund_begin() last (the key's owner when the requester's account is gone)
  migrationFile("_refund_begin_key_owner.sql"),
  // DOC-18 redefines the automation trigger functions of _payment_link_outcomes.sql and app.run_automation_actions() last
  migrationFile("_document_automations.sql"),
  migrationFile("_document_automations_validate.sql"),
  // DOC-11 / DOC-12 redefine app.job_kinds() and app.job_payload_ok() of _billing_job_kind.sql last (documents.pull,
  // documents.import), and app.accounting_documents_due_date() (a pulled document's due date is the provider's)
  migrationFile("_invoice_documents_job_kinds.sql"),
  migrationFile("_invoice_document_pulls.sql"),
  // RVW-136: validates accounting_documents_company_shape, which the file before adds not valid
  migrationFile("_accounting_documents_company_shape_validate.sql"),
  // DOC-12 (owner (472) ג) redefines the debt, aging, collection, promise, money-waiting and digest functions last
  migrationFile("_invoice_imported_documents_out_of_debt.sql"),
  // DOC-12 (owner (472) ג, review item 1) redefines public.statement_public (and the staff statement, the ledger) last
  migrationFile("_invoice_imported_documents_statement.sql"),
  // DOC-06 redefines app.invoice_provider_usable and the two worker claims last (Morning's credentials)
  migrationFile("_invoice_provider_morning.sql"),
  // DOC-06 (owner (478) ב, (480) ג) redefines app.invoice_issue_open, the two claims and the record last
  migrationFile("_invoice_issue_payments.sql"),
  // RVW-136: validates accounting_documents_expected_total_range, which the file before adds not valid
  migrationFile("_accounting_documents_expected_total_validate.sql"),
  // OPS-05 (436) א redefines app.run_automation_actions() last (the error messages without values)
  migrationFile("_error_messages_without_values.sql"),
  // QUO-19 part two redefines public.quote_public_answer() last (the deposit link)
  migrationFile("_quote_accept_deposit_link.sql"),
  // QUO-19 answers redefine public.quote_public_answer() and public.quote_in_person_accept() last
  migrationFile("_quote_deposit_link_answers.sql"),
  // SMS-06 follow-ups redefine public.job_message_may_send(), app.sms_balance_charge(), app.sms_segments() and the SMS
  // channel choosers last
  migrationFile("_sms_packs_followups.sql"),
  // LND-13's sender (owner (491) א) redefines app.job_kinds() and app.job_payload_ok() last (waitlist.send)
  migrationFile("_landing_waitlist_sender.sql"),
  // DOC-06 (owner (502)) redefines app.payments_cheque(), public.quick_sale() and app.invoice_issue_payments_of() last
  migrationFile("_cheque_account.sql"),
  // DOC-06 / DOC-11 (owner (477)) redefines app.invoice_document_take() last (the short request ref)
  migrationFile("_invoice_pull_short_ref.sql"),
  // DOC-06 (owner (477) ג) redefines public.invoice_issue_claim(), app.invoice_document_take() and
  // app.queue_invoice_document_pulls() last (the lookup's match, the pull's 2-day overlap)
  migrationFile("_invoice_lookup_by_match.sql"),
  // RVW-138 redefines app.document_delivery_send_email() and public.invoice_issue_claim() last (blocks and the sending pause)
  migrationFile("_provider_email_consent.sql"),
  // RVW-139 redefines app.organizations_sms_balance_clear() last (BIL-10's closure keeps the balance)
  migrationFile("_sms_balance_billing_close.sql"),
  // RVW-140 adds accounting_documents_company_shape again (a company alone), not valid, and validates it in its own file
  migrationFile("_accounting_documents_company_only.sql"),
  migrationFile("_accounting_documents_company_only_validate.sql"),
  // BIL-09 (owner (511) א) redefines app.job_kinds() and app.job_payload_ok() last (billing.notice)
  migrationFile("_billing_notice_emails.sql"),
  // SUB-02 / LNK-04 server requests redefine app.invoice_issue_open(), app.invoice_customer(), the two notices, the claim and
  // the record last
  migrationFile("_invoice_issue_server_requests.sql"),
  // SUB-02 redefines app.recurring_billing_make_cycle() last (the cycle's issue request)
  migrationFile("_recurring_cycle_documents.sql"),
  // GAP-12 redefines app.import_record_worked(), public.undo_import() and undo_own_import() last (imported punch cards)
  migrationFile("_import_punch_cards.sql"),
  // RVW-142 redefines app.document_paid_now() last (an imported document is never paid now)
  migrationFile("_imported_documents_no_paid_no_link.sql"),
  // FLD-11 redefines app.plan_key_defaults() and public.plans_public() last
  migrationFile("_validation_rules.sql"),
  // SGN-05 redefines the signing functions, app.signature_pdf_source() and app.document_templates_guard() last, and gives
  // the column grants on signer_fields
  migrationFile("_signature_signer_fields.sql"),
  // FLD-12 redefines app.plan_key_defaults(), public.plans_public(), app.custom_value_ok() and app.check_custom_fields() last,
  // and widens the field type check (validated by _computed_fields_validate.sql)
  migrationFile("_computed_fields.sql"),
  migrationFile("_computed_fields_validate.sql"),
  // FLD-11 (534) ב redefines app.validation_rules_for_write() and app.validation_rules_enforce() last (imports are judged)
  migrationFile("_validation_rules_imports.sql"),
  // SGN-05 (536)-(539) redefines app.signer_fields_problem(), app.signature_fields_write() and the signature entry guard last
  migrationFile("_signer_fields_answers.sql"),
  // BRN-01 redefines app.plan_key_defaults(), public.plans_public() and app.card_layout_builtin_keys() last
  migrationFile("_branches.sql"),
  // BRN-02 redefines app.branch_default_fill() and the distribution rule functions last, and validates its widened check
  migrationFile("_branch_routing_booking.sql"),
  migrationFile("_branch_routing_validate.sql"),
  // FLD-12 (540) ב, (542) ב redefines app.job_kinds(), app.job_payload_ok() and app.custom_fields_computed() last
  migrationFile("_computed_stored_values.sql"),
  // RPT-04 / RPT-05 redefines public.plans_public() last
  migrationFile("_report_builder.sql"),
  // AUT-12 redefines app.plan_key_defaults() and the automation engine last
  migrationFile("_automation_chaining.sql"),
  // AUT-10 redefines public.plans_public(), app.automation_run_steps() and app.automations_flow_check() last
  migrationFile("_automation_waits_branches.sql"),
  // APR-01 redefines app.plan_key_defaults() and public.plans_public() last (the approvals key)
  migrationFile("_approvals.sql"),
  // APR (owner (572) ב) redefines the approval functions of _approvals.sql last
  migrationFile("_approvals_orders_deals.sql"),
  // owner (593) ב redefines app.merge_pick_check() of _approvals_orders_deals.sql last
  migrationFile("_contact_company_price_list.sql"),
  // owner (596) ב redefines app.automation_resume_wait() and app.automation_wait_end() last
  migrationFile("_automation_wait_rejudge.sql"),
  // owner (594) ג redefines app.merge_pick_check() of _contact_company_price_list.sql last
  migrationFile("_lead_company_price_list.sql"),
  // RVW-148 validates automation_runs_chain_shape, which _automation_chaining.sql adds not valid
  migrationFile("_automation_runs_chain_validate.sql"),
  // RVW-151 replaces the select grant of _computed_stored_values.sql on public.computed_field_states with column grants
  migrationFile("_computed_field_states_columns.sql"),
  // RVW-153 alters the three write policies of public.member_default_branches of _branches.sql last
  migrationFile("_member_default_branches_initplan.sql"),
  // owner (597) ב, (598) ב redefines app.automation_resume_wait() last
  migrationFile("_automation_wait_disqualified_untimed.sql"),
  // CAL-15 redefines public.plans_public(), public.booking_submit(), app.booking_slots() and the booking page checks last
  migrationFile("_team_booking_pages.sql"),
  // ADM-06 (619) ב redefines app.quote_accept_deposit() last (the rollout flag)
  migrationFile("_template_publish_hide_rollout.sql"),
  // PRM-03 redefines public.plans_public() and the PRM-01 key helpers last
  migrationFile("_custom_roles.sql"),
  // REC-12 redefines app.plan_key_defaults() and public.plans_public() last
  migrationFile("_record_shares.sql"),
  // API-01 redefines app.plan_key_defaults() last
  migrationFile("_api_keys.sql"),
  // API-02 redefines app.plan_key_defaults() and public.plans_public() last
  migrationFile("_public_api.sql"),
  // API-02 second slice redefines the API lists, the inner functions, app.api_inner_ok and app.api_call last
  migrationFile("_public_api_objects.sql"),
  // PRM-03 / PRM-04 review fixes redefine merge_records, convert_lead, take_lead, quote_editable and others last
  migrationFile("_access_review_fixes.sql"),
  // CAL-15 (owner, 2 December 2026) redefines public.link_preview_public() of _quote_links_many.sql last (no-reps team page)
  migrationFile("_team_page_no_reps.sql"),
  // RVW-157 redefines app.quote_line_reference_price() and app.order_discount_parts() last
  migrationFile("_approval_customer_pin.sql"),
  // RVW-158 / RVW-163 redefine app.quote_editable(), app.order_editable() and app.import_record_worked() last
  migrationFile("_record_share_reach.sql"),
  // RVW-167 redefines app.booking_page_close_check() last
  migrationFile("_booking_close_notice.sql"),
  // ANS-643 redefines app.convert_share_copy() and app.record_shares_notify() last
  migrationFile("_share_convert_quiet.sql"),
  // ANS-644 redefines app.approval_valid(), the approval state, decide and inbox, and app.deals_customer_approval() last
  migrationFile("_deal_customer_approval.sql"),
  // ANS-645 redefines public.computed_refresh_run(), computed_number_run(), invoice_documents_record() and
  // digest_job_compose() last (their statement_timeout)
  migrationFile("_service_role_statement_timeout.sql"),
  // API-04 (636) א redefines app.job_kinds() and app.job_payload_ok() last (webhook.deliver)
  migrationFile("_outgoing_webhooks.sql"),
  // RVW-170 / RVW-176 / RVW-179 / RVW-180 redefine app.deal_lines_check(), app.api_as_write(), app.api_inner_ok() and
  // app.api_call() last
  migrationFile("_review_1209.sql"),
  // ANS-659 redefines app.api_call() and public.api_key_create() last (and re-adds two checks, validated in the next file)
  migrationFile("_api_sensitive_mode.sql"),
  migrationFile("_api_sensitive_mode_validate.sql"),
  // ANS-660 sets the statement_timeout of the composers, lead intake and the customer answers last (ALTER FUNCTION … SET)
  migrationFile("_service_role_answer_timeouts.sql"),
  // owner (661) ב redefines public.quick_sale() and app.deal_won_refusal() last
  migrationFile("_quick_sale_approval.sql"),
  // owner (662) א redefines app.automation_resume_wait() last
  migrationFile("_automation_wait_deal_lost.sql"),
  // HEB-07 redefines public.quote_public(), order_public(), signature_public(), statement_public(), document_public() and
  // booking_manage_public() last (the customer's locale)
  migrationFile("_customer_locale_pages.sql"),
  // HEB-07 part two redefines the template choosers and both composers last (the customer's language)
  migrationFile("_customer_locale_templates.sql"),
  // HEB-07 (675) ב redefines the five page functions last (the language kept on the link)
  migrationFile("_customer_locale_kept.sql"),
  // HEB-07 (678) ב redefines app.template_locale_ok() last (English only for English)
  migrationFile("_customer_locale_strict_templates.sql"),
  // HEB-07 (684) ב redefines both composers last (the marketing envelope in the customer's language)
  migrationFile("_marketing_envelope_customer_locale.sql"),
  // HEB-07 (681) ב redefines public.signature_pdf_public() last (the signed PDF's language)
  migrationFile("_signature_pdf_locale.sql"),
  // HEB-07 (690) ב redefines the six PDF writers last (the language kept with the file) and validates files_pdf_locale
  migrationFile("_pdf_locale_stored.sql"),
  migrationFile("_pdf_locale_validate.sql"),
  // the allocation window's candidates without JIT (test 249 timed out on CI after 257 analyzed its bulk fixture)
  migrationFile("_money_allocation_candidates_jit.sql"),
  // AI-03 (702) ב redefines the activity rules of _share_note_rules.sql last (an AI summary is neither contact nor activity)
  migrationFile("_ai_summary_note_rules.sql"),
  // AUT-14 (707) א redefines the job kinds, the payload check and the automation flow functions last (the AI step)
  migrationFile("_ai_automation_step.sql"),
  migrationFile("_ai_step_wait_fk_validate.sql"),
  // AUT-14 (721) ג redefines public.ai_step_record() last (a classification is also written as a tag)
  migrationFile("_ai_step_classify_tag.sql"),
  // AUT-14 (723) ג, (724) ג, (725) ב redefine public.ai_step_record() and app.automations_ai_step_check() last
  migrationFile("_ai_step_tag_answers.sql"),
  // AUT-14 (730) ב redefines public.ai_step_record() last; (733) ב, (734) ב the answered condition's functions
  migrationFile("_ai_tag_answered_answers.sql"),
  // WA-03 redefines app.guard_form() of _public_api.sql and app.plan_key_defaults() last
  migrationFile("_whatsapp_inbound.sql"),
  // RVW-196, RVW-197 redefine the merge triggers of messages and WhatsApp texts and public.whatsapp_inbound() last
  migrationFile("_review_1215.sql"),
  // MSG-07 (765) א re-adds the notification kinds constraints of _record_shares.sql last, and validates them after it
  migrationFile("_conversation_assigned_notice.sql"),
  migrationFile("_conversation_assigned_notice_validate.sql"),
  // WA-03 outbound / WA-04 redefine app.job_payload_ok() last (deal_id and sent_by_user_id on WhatsApp)
  migrationFile("_whatsapp_outbound.sql"),
  // and validates the cap-wait list it added not valid
  migrationFile("_whatsapp_outbound_validate.sql"),
  // PKG-03 on WhatsApp (773) ג redefines the punch card chooser, the alerts job and the WhatsApp composer last, and validates
  // its two checks after it
  migrationFile("_punch_card_whatsapp.sql"),
  migrationFile("_punch_card_whatsapp_validate.sql"),
  // WA-05 (769) א redefines the job kinds, the payload check and public.whatsapp_inbound() last (inbound media)
  migrationFile("_whatsapp_media.sql"),
  migrationFile("_whatsapp_media_validate.sql"),
  // owner (772) ב re-adds the blocklist reasons and redefines the owners' blocklist add and the WhatsApp extras last
  migrationFile("_whatsapp_optout.sql"),
  migrationFile("_whatsapp_optout_validate.sql"),
  // the lead's review of WA-05 redefines the WhatsApp extras last
  migrationFile("_whatsapp_media_review.sql"),
  // owner's answers 774-777 redefine app.file_allowed_types() last; (778) ב redefines public.whatsapp_inbound() last
  migrationFile("_whatsapp_answers_774_777.sql"),
  migrationFile("_whatsapp_unknown_optout.sql"),
  // AUT-15 redefines the condition functions and the conditions check of _ai_tag_answered_answers.sql last
  migrationFile("_automation_custom_field_conditions.sql"),
  // CAP-14 / EML-03 / EML-04 redefine the form guard, the plan key defaults and the price list last
  migrationFile("_inbound_email.sql"),
  migrationFile("_inbound_email_validate.sql"),
  // AUT-09 redefines the engine, the steps' shape check and the webhook worker's claim last (the call_webhook step), and
  // validates the delivery constraints it re-added after it
  migrationFile("_automation_call_webhook.sql"),
  migrationFile("_automation_call_webhook_validate.sql"),
  // ADS-02..ADS-04 redefine app.plan_key_defaults(), app.job_kinds(), app.job_payload_ok() and public.log_export() last
  migrationFile("_ad_platforms.sql"),
  migrationFile("_ad_platforms_validate.sql"),
  // the weekly review of 17 December 2026 redefines the handover, the inbox's merge fold, the WhatsApp template fill and the
  // WhatsApp composer last
  migrationFile("_review_1217.sql"),
  // SUB-06..09 redefine the plan keys, the job kinds and payloads and app.recurring_billing_make_cycle() last
  migrationFile("_recurring_auto_charge.sql"),
  migrationFile("_recurring_auto_charge_worker.sql"),
  migrationFile("_recurring_charge_upkeep.sql"),
  // owner (795) ג redefines the conditions check last (sensitive field conditions)
  migrationFile("_automation_sensitive_conditions.sql"),
  // owner (796) א redefines the AI step's save check and its run-time judge last (no AI step on a sensitive field)
  migrationFile("_ai_step_sensitive_target.sql"),
  // owner (789) ב redefines the job payloads, the merge and notice fields and both composers last (card-update notice)
  migrationFile("_recurring_card_update_notice.sql"),
  migrationFile("_recurring_card_update_notice_validate.sql"),
  // owner (801) ב redefines the card-update notice's queue and its composers' refusal last (the deal's contact)
  migrationFile("_recurring_card_update_deal_contact.sql"),
  // owner (803) ב redefines the charge's payer and the cycle's server document last (a company's billing, its deal's contact)
  migrationFile("_recurring_charge_company_payer.sql"),
  // owner (804) ב, (805) ב redefine the ad report last (cost per platform) and the shared snapshot's cost keys
  migrationFile("_ad_report_platform_costs.sql"),
  // HEB-07's follow-up redefines public.consent_preferences_public() of _staff_preference_link.sql last (the customer's language)
  migrationFile("_prefs_pages_locale.sql"),
  // owner (783) א redefines the job kinds and payloads, the inbound email webhook and the email composer's wrapper last
  migrationFile("_email_reply_to_ours.sql"),
  migrationFile("_email_reply_to_ours_validate.sql"),
  // EML-06 redefines the email composer last (the sending person's signature)
  migrationFile("_email_signature.sql"),
  // EML-06 redefines the card's email list last (a scheduled email)
  migrationFile("_email_scheduled_send.sql"),
  // EML-06 redefines the email composer's wrapper and the card's email list last (open and click counts)
  migrationFile("_email_tracking.sql"),
  // owner (784) א redefines the inbound email webhook last (its attachments kept as record files)
  migrationFile("_inbound_email_attachments.sql"),
  migrationFile("_inbound_email_attachments_validate.sql"),
  // owners (806)-(808) redefine the job payloads, the reply's forward and the inbound email webhook last
  migrationFile("_email_forward_answers.sql"),
  migrationFile("_email_forward_answers_validate.sql"),
  // owners (809)-(812), (814) ב: the plan key email_tracking, the BCC entries' attachment lines and never a viewer, last
  migrationFile("_email_tracking_plan.sql"),
  migrationFile("_email_bcc_attachment_lines.sql"),
  migrationFile("_email_forward_viewer.sql"),
  // the weekly review of 21 December 2026 redefines the webhook step, the erasure, the card page's link and the upkeep last
  migrationFile("_webhook_step_grantee.sql"),
  migrationFile("_recurring_card_erase.sql"),
  migrationFile("_recurring_page_expiry.sql"),
  migrationFile("_review_1221_schema_edges.sql"),
  // RVW-189 / owner (816) ג redefines app.run_webhooks() last
  migrationFile("_webhook_drops.sql"),
  // RVW-190 redefines app.seed_english_notice_templates() last (seeded as the server)
  migrationFile("_english_seed_server.sql"),
  // RVW-191 follow-up sets jit = off on five money and report functions last
  migrationFile("_report_jit_off.sql"),
  // RVW-154 (א) redefines app.merge_pick_check() last
  migrationFile("_merge_branch_pick.sql"),
  // RVW-154 (ב) redefines app.automation_wait_end() and its end reason check last
  migrationFile("_merge_moves_waits.sql"),
  migrationFile("_merge_moves_waits_validate.sql"),
  // RVW-191 ז: app.api_view_log() (notes log their records); RVW-219 ב: record_views_kind and public.email_forward_compose()
  migrationFile("_api_note_view_log.sql"),
  migrationFile("_email_forward_view_log.sql"),
  migrationFile("_email_forward_view_log_validate.sql"),
  // owner (817) ב: the kinds constraints (email_reply) and the forward's send and compose last
  migrationFile("_email_reply_forward_switches.sql"),
  migrationFile("_email_reply_forward_switches_validate.sql"),
  // RVW-130 (ב): app.payment_links_check last (a quote's or an order's payments outside links)
  migrationFile("_payment_link_order_room.sql"),
  // RPT-04 (RVW-154 ג): public.org_plan_usage last (the custom-reports quota)
  migrationFile("_custom_reports_usage.sql"),
  // RVW-76: public.claim_jobs last (a business's service messages first)
  migrationFile("_claim_service_first.sql"),
  // RVW-130 (ב) leftovers: app.payment_links_check last (the order's documents, its invoice-receipts and a quote's orders)
  migrationFile("_payment_link_room_allocations.sql"),
  // RVW-100: app.consent_preference_withdraw / public.consent_preferences_submit last (a staff link names its maker)
  migrationFile("_preference_link_recorder.sql"),
  // MSG-02 separators: app.message_offer last (the phrase separators)
  migrationFile("_instant_reply_offer_separators.sql"),
  migrationFile("_instant_reply_offer_punctuation.sql"),
  // MSG-02 glue follow-up: app.message_part_link / app.message_domain_suffix last (IPv4 or punycode glued to Hebrew)
  migrationFile("_message_glue_ipv4_punycode.sql"),
  // FLD-04 / DSN-17: app.email_compose_core last (the business's logo and colour)
  migrationFile("_email_brand.sql"),
  // CAP-13: app.guard_form last (Google Ads and TikTok forms)
  migrationFile("_ad_platform_leads.sql"),
  migrationFile("_ad_platform_leads_validate.sql"),
  // the teams quota: public.org_plan_usage last (the teams row)
  migrationFile("_teams_quota.sql"),
  // recurring_charge_failed: the trigger-type functions, app.process_outbox and the AUT-06 facts and check last
  migrationFile("_recurring_charge_failed_trigger.sql"),
  migrationFile("_recurring_charge_failed_trigger_validate.sql"),
  // CHN-03: app.plan_key_defaults() and public.plans_public() last (the accountant_access key)
  migrationFile("_accountant_access.sql"),
  // BIL-01: public.org_plan_usage last (the PDF and customer email quotas)
  migrationFile("_plan_usage_pdf_email.sql"),
  // USR-02: app.job_kinds and app.job_payload_ok last (notify.email)
  migrationFile("_notification_emails.sql"),
  // CAP-13 (819): public.intake_submit last (a webhook's custom fields)
  migrationFile("_webhook_custom_fields.sql"),
  // RPT-04 completions redefine app.report_builder_field() of _report_builder.sql last (formula and roll-up fields)
  migrationFile("_report_builder_export_computed.sql"),
  // owner (850) ב: app.payment_refunds_check last (the provider's mark)
  migrationFile("_payment_webhook_retention.sql"),
  // BIL-13: app.ai_usage_expire() and public.ai_usage_summary() last (bought AI credits), then its validation
  migrationFile("_ai_credit_packs.sql"),
  migrationFile("_ai_credit_packs_validate.sql"),
  // RPT-04 export (853) ב: public.custom_report_export_log last (a wrapper of custom_report_file_log)
  migrationFile("_report_builder_export_records.sql"),
  // GAP-07: app.job_kinds, app.job_payload_ok (calendar.pull) and app.booking_rep_slots (external busy time) last
  migrationFile("_external_calendars.sql"),
  // GAP-07 answers (873)-(876): the external calendar functions of _external_calendars.sql last
  migrationFile("_external_calendar_answers.sql"),
  // BIZ-06 completion: app.ai_action_credits() last (document_scan)
  migrationFile("_ai_document_scan.sql"),
  // BIL-13 storage add-ons: app.billing_description() last (the add-on on a renewal), then its validation
  migrationFile("_storage_addons.sql"),
  migrationFile("_storage_addons_validate.sql"),
  // PRM-03 follow-ups: app.sample_untouched, app.email_compose_core and app.notify_followers_of_entry last
  migrationFile("_custom_role_narrowing.sql"),
  // (821) א: the automatic WhatsApp redefinitions last (composer, choosers, steps, app.job_payload_ok), then its validation
  migrationFile("_whatsapp_automatic.sql"),
  migrationFile("_whatsapp_automatic_validate.sql"),
  // backlog 15: public.merge_records last (the kept contact's old primary phone or email kept)
  migrationFile("_merge_keep_old_primary.sql"),
  // backlog 17: app.run_email_inbound_nightly() of _inbound_email.sql last (the forward drop log)
  migrationFile("_branches_forward_drops.sql"),
  // backlog 17: public.link_preview_public last (the customer's language)
  migrationFile("_heb_ai_completions.sql"),
  // CAP-07 double opt-in: app.job_payload_ok, both composers, the preference page's functions and app.english_notice_texts
  // last, then the validation of the template mark
  migrationFile("_double_opt_in.sql"),
  migrationFile("_double_opt_in_validate.sql"),
  // owner (881)-(884) ב: the engine, the WhatsApp composer, guard, card send and meeting_reminder_link last, then the validation
  migrationFile("_whatsapp_automatic_answers.sql"),
  migrationFile("_whatsapp_automatic_answers_validate.sql"),
  // BACKLOG 17: the company number norm and check, the opt-out words, public.whatsapp_inbound and app.flush_whatsapp_drops
  // last; then the hand-pasted app.api_as_write / app.api_inner_ok / app.api_call
  migrationFile("_api_whatsapp_completions.sql"),
  migrationFile("_api_note_delete_paste.sql"),
  // weekly review of 25 December 2026: the accountant's answers, external_calendar_busy, app.run_old_rows_purge and the
  // Google/TikTok lead functions last, then the validation of the grants' revoke check
  migrationFile("_review_1225.sql"),
  migrationFile("_review_1225_validate.sql"),
  // EXP-01 redefines app.sample_untouched() and app.import_record_worked() last
  migrationFile("_expenses.sql"),
  // and validates the two checks on public.files it adds not valid
  migrationFile("_expenses_files_validate.sql"),
  // PL-04: app.plan_key_defaults() and public.plans_public() last (customer_prices)
  migrationFile("_customer_prices.sql"),
  // PL-05: app.plan_key_defaults() and public.plans_public() last (bulk_price_update)
  migrationFile("_bulk_price_update.sql"),
  // DSC-03: app.plan_key_defaults() and public.plans_public() last (coupons), then the validation of its foreign keys
  migrationFile("_coupons.sql"),
  migrationFile("_coupons_validate.sql"),
  // PL-04 review: app.audit_erase_core, app.sample_untouched and app.import_record_worked last (special prices)
  migrationFile("_customer_prices_work.sql"),
  // PL-05 review: app.price_bulk_new and the preview/apply fingerprint last
  migrationFile("_bulk_price_review.sql"),
  // PLB-01, PLB-02, GOL-05: app.plan_key_defaults() last (the stage_checklists, call_scripts and forecast_categories keys)
  migrationFile("_stage_checklists.sql"),
  migrationFile("_call_scripts.sql"),
  migrationFile("_forecast_categories.sql"),
  // PLB-01 / PLB-02 review: app.stage_checklist_items_check() and app.call_scripts_check() last
  migrationFile("_sales_playbook_switch_off.sql"),
  // HEB-04: app.plan_key_defaults() and public.plans_public() last (the hebrew_dates key)
  migrationFile("_hebrew_dates.sql"),
  // RET-03: app.plan_key_defaults(), public.plans_public() and app.sample_untouched() last
  migrationFile("_nps_surveys.sql"),
  // RET-04: app.plan_key_defaults(), public.plans_public() and app.sample_untouched() last, then its validation
  migrationFile("_referral_links.sql"),
  migrationFile("_referral_links_validate.sql"),
  // lane D review: app.import_record_worked(), app.retry_automation_run() and the HEB-04 / RET-03 / RET-04 functions last
  migrationFile("_lane_d_review.sql"),
  // QUO-21: plan_key_defaults and the quote page, answer, fingerprint, version and duplicate last, then the validation
  migrationFile("_quote_alternatives.sql"),
  migrationFile("_quote_alternatives_validate.sql"),
  // ORD-07: plan_key_defaults and order_public last
  migrationFile("_order_deliveries.sql"),
  // its review: order_public, app.order_delivery_writable and app.order_deliveries_check last
  migrationFile("_order_deliveries_review.sql"),
  // CMS-01: app.plan_key_defaults() and public.plans_public() last (the commissions key)
  migrationFile("_commissions.sql"),
  // CMS review fixes: app.commission_splits_writable last
  migrationFile("_commission_review_fixes.sql"),
  // the store's line set: app.commission_statement_store and public.commission_statement_approve last
  migrationFile("_commission_store_lines.sql"),
  // PRJ-01: app.sample_untouched (a project is real work) last
  migrationFile("_projects_sample_work.sql"),
  // PRJ-04: app.plan_key_defaults and public.plans_public (time_tracking) last
  migrationFile("_time_entries.sql"),
  // PRJ review: app.time_entry_access and app.time_entries_guard, then app.audit_erase_core (projects) last
  migrationFile("_projects_review.sql"),
  migrationFile("_projects_erase.sql"),
  // PRJ delta review: app.time_entries_guard last
  migrationFile("_projects_delta.sql"),
  // TKT-01: app.sample_untouched and app.import_record_worked last (a ticket is work), then the validation; TKT-04 the plan keys
  migrationFile("_tickets.sql"),
  migrationFile("_tickets_validate.sql"),
  migrationFile("_ticket_replies_knowledge_base.sql"),
  // TKT-06: public.log_export last (the tickets report key)
  migrationFile("_report_tickets.sql"),
  // TKT review: app.audit_erase_core, public.transfer_records, the scheduled report catalog and availability, and the
  // tickets' check and owner notice last
  migrationFile("_tickets_review.sql"),
  // and its follow-ups: app.tickets_due, app.tickets_erase and app.escalate_tickets last
  migrationFile("_tickets_review_followups.sql"),
  // review 3: app.escalate_tickets last
  migrationFile("_tickets_review_recipients.sql"),
  // CMP-01..CMP-02, WA-07: the plan key, the campaign jobs' payload and send check, then the WhatsApp send row's constraint
  migrationFile("_campaigns.sql"),
  migrationFile("_campaign_sending.sql"),
  migrationFile("_campaign_whatsapp.sql"),
  migrationFile("_campaign_whatsapp_validate.sql"),
  // the review of lane/w5-i: the refusal, the estimate, the approval and the report last
  migrationFile("_campaign_review.sql"),
  migrationFile("_campaign_list_guard.sql"),
  // AI-07: app.ai_action_credits() last (list_filter)
  migrationFile("_ai_list_filter.sql"),
  // CNS-11: app.customer_sending_paused and public.job_message_may_send last (the platform's hold)
  migrationFile("_consent_report_sending_hold.sql"),
  // CNS-11 review: platform_set_sending_hold, platform_consent_alerts and job_message_may_send last
  migrationFile("_consent_hold_review.sql"),
  // CNS-11 delta review: public.job_message_may_send last (the waiting mark tied to its episode)
  migrationFile("_consent_hold_episode.sql"),
  // CNS-11 second delta review: app.message_move_waiting and public.job_message_may_send last (the first due time)
  migrationFile("_consent_hold_first_due.sql"),
  // PTL-02..PTL-04: app.plan_key_defaults() last (the customer_portal key)
  migrationFile("_customer_portal.sql"),
  // BAL-05: app.plan_key_defaults() last (the group_balance key)
  migrationFile("_group_balance.sql"),
  // CAL-16: app.plan_key_defaults(), app.sample_untouched() and the booking page functions last, then the validation
  migrationFile("_booking_waitlist_deposits.sql"),
  migrationFile("_booking_waitlist_validate.sql"),
  // PKG-04: app.plan_key_defaults() and the booking extras last
  migrationFile("_cancellation_policy.sql"),
  migrationFile("_cancellation_policy_validate.sql"),
  // PKG-05: app.plan_key_defaults() and app.sample_untouched() last, then the validation
  migrationFile("_group_classes.sql"),
  migrationFile("_group_classes_validate.sql"),
  // the weekly review of 27 December 2026: transfer_records, app.audit_erase_core, app.projects_release_tasks,
  // app.import_record_worked, app.tickets_check, app.campaign_job_refusal, referral_forms, the NPS helpers and
  // app.run_old_rows_purge last
  migrationFile("_review_1227_projects.sql"),
  migrationFile("_review_1227_erasure.sql"),
  migrationFile("_review_1227_project_hours.sql"),
  migrationFile("_review_1227_import_work.sql"),
  migrationFile("_review_1227_ticket_numbers.sql"),
  migrationFile("_review_1227_campaigns.sql"),
  migrationFile("_review_1227_gates.sql"),
  migrationFile("_review_1227_retention.sql"),
  // PRJ-01 (933) ב / PRJ-02 (936) ב: app.deals_project_auto, public.project_create, app.files_before_insert and
  // app.audit_erase_core last (and the files policies), then the validation
  migrationFile("_project_template_stages.sql"),
  migrationFile("_project_files.sql"),
  migrationFile("_project_files_validate.sql"),
  // the owner's answers on tickets: app.tickets_check, app.tickets_due, app.tickets_erase, app.escalate_tickets and
  // public.report_tickets last
  migrationFile("_tickets_owner_answers.sql"),
  // (946) ב, (969) ב, (950) ב: job_message_may_send, the campaign refusal and enqueue, platform_set_sending_hold last
  migrationFile("_campaign_rate.sql"),
  migrationFile("_campaign_segment_judge.sql"),
  migrationFile("_sending_hold_support.sql"),
  // PTL-02 (954) ב: app.portal_link_check last
  migrationFile("_portal_link_recorders.sql"),
  // PTL-02 (955) ב: the portal's item list, item links, page and open last, then the validation
  migrationFile("_portal_accepted_orders.sql"),
  migrationFile("_portal_accepted_orders_validate.sql"),
  // CAL-16 (960) ב: the message types, app.job_payload_ok, both composers, the English texts and the cancellation policy
  // last, then the validation of the template mark and the page's hours
  migrationFile("_booking_deposit_cancel.sql"),
  migrationFile("_booking_deposit_cancel_validate.sql"),
  // RET-03 follow-up (977) א: the message types, payload, composers, English texts and the NPS card last
  migrationFile("_nps_survey_page.sql"),
  migrationFile("_nps_survey_page_validate.sql"),
  // owner's answers of 27 December 2026: (967) public.plans_public, (917) the coupon's uses, (931) the split writers,
  // (927) the alternatives' trigger, each last
  migrationFile("_wave5_plan_keys.sql"),
  migrationFile("_coupon_uses_sent.sql"),
  migrationFile("_commission_splits_admins.sql"),
  migrationFile("_quote_alternatives_no_preselect.sql"),
  // (915) app.coupon_use_take last
  migrationFile("_coupon_judged_at_send.sql"),
  // (914) the approval reference functions and app.deal_lines_json last, then the validation
  migrationFile("_customer_price_source.sql"),
  migrationFile("_customer_price_source_validate.sql"),
  // review of (914)/(927): app.order_lines_check, app.recurring_billing_lines_check, the line copies, the approval reference
  // and the two reports last, then the validation
  migrationFile("_customer_price_review.sql"),
  migrationFile("_customer_price_review_validate.sql"),
  // (987) ב / (988) ב: the stamp trigger, app.customer_prices_check and app.run_automation_actions last
  migrationFile("_customer_price_stamp_backfill.sql"),
  // PRJ-05: app.time_entries_guard last
  migrationFile("_project_billing.sql"),
  migrationFile("_project_billing_validate.sql"),
  // PRJ-06: the expense's project column grant
  migrationFile("_project_budget.sql"),
  migrationFile("_project_budget_validate.sql"),
  // CHN-02: app.plan_key_defaults() last (the agency_reports key)
  migrationFile("_agency_reports.sql"),
  // EML-07: app.plan_key_defaults (shared_inbox), app.email_inbound_route, email_inbound_rate_take and email_inbound last
  migrationFile("_shared_inbox.sql"),
  // EML-07 review: the shared inbox definers, email_attachment_record and email_inbound last
  migrationFile("_shared_inbox_review.sql"),
  // WA-07 (utility templates): the campaign template rule, estimate, refusal and enqueue last, then the validation
  migrationFile("_campaign_whatsapp_utility.sql"),
  migrationFile("_campaign_whatsapp_utility_validate.sql"),
  // CMP-04: app.campaign_rate_wait(), app.job_payload_ok(), app.job_reference_columns(), app.jobs_unreferenced(),
  // public.job_message_may_send(), app.sample_untouched() and app.import_record_worked() last (sequences)
  migrationFile("_message_sequences.sql"),
  migrationFile("_message_sequences_validate.sql"),
  // CMP-05: the campaign run, refusal and enqueue, app.job_payload_ok() and app.email_compose_core() last, then the validation
  migrationFile("_email_blocks_ab.sql"),
  migrationFile("_email_blocks_ab_validate.sql"),
  // owner (990) א redefines app.email_tracking_mint() of _email_tracking_plan.sql last (a campaign's email counts opens)
  migrationFile("_campaign_email_opens.sql"),
  // owner (991) ב redefines public.sequence_enroll() and public.sequence_unenroll() of _message_sequences.sql last (managers enroll)
  migrationFile("_sequence_manager_enroll.sql"),
  // owner (992) ב redefines app.sequence_stop_reason() of _message_sequences.sql last (a contact's deal closed won or lost)
  migrationFile("_sequence_deal_closed_stop.sql"),
  // the CMP-04 review redefines app.run_sequences(), app.sequence_stop_reason(), app.sequence_cancel_jobs(), app.sequence_stop(), app.sequence_job_refusal(), app.sequence_step_one(), public.sequence_set_status() and app.campaign_cancel_jobs() last
  migrationFile("_sequence_review.sql"),
  // then validates its constraint
  migrationFile("_sequence_review_validate.sql"),
  // the WA-07/CMP-05 review redefines public.whatsapp_job_compose(), app.run_campaigns(), public.campaign_ab_status() and app.email_compose_core() last
  migrationFile("_campaign_ab_wallet_review.sql"),
  // the delta review redefines app.sequence_step_one(), app.run_sequences(), public.sequence_set_status(), public.campaign_ab_status() and app.email_compose_core() last
  migrationFile("_sequence_delta_review.sql"),
  // owners (997) ב and (999) א: public.email_inbound, app.intake_qr_source and public.plans_public last, then the validation
  migrationFile("_shared_inbox_source_plans.sql"),
  migrationFile("_shared_inbox_source_validate.sql"),
  // CHN-02 (1000) ב / (1002) ב: app.agency_report_store() and public.agency_report_create() last; (1014) ב: the agency_reports
  // key back in pro and business and public.plans_public() last
  migrationFile("_agency_report_own_numbers.sql"),
  migrationFile("_agency_reports_plan.sql"),
  // ECM-03: public.site_widget_public, public.site_widget_submit and site_widgets' grants last, then the validation
  migrationFile("_site_chat.sql"),
  migrationFile("_site_chat_validate.sql"),
  // PRJ-05 (1009) ב: the cancelled order's release
  migrationFile("_project_billing_answers.sql"),
  // PRJ-07 (1012) ב: app.portal_items() and public.portal_public() last
  migrationFile("_portal_project_status.sql"),
  // PRJ-05 (1019) ב / (1020) ב: public.project_bill_hours() last (employee rates)
  migrationFile("_member_hourly_rates.sql"),
  // PRM-01 redefines app.member_permission_built_keys() of _invoice_credit.sql and app.campaigns_readable|_writable() of _campaigns.sql last (mass_send)
  migrationFile("_mass_send_permission.sql"),
  // HEB-01 redefines app.merge_columns() of _merge_branch_pick.sql last (gender is a pick)
  migrationFile("_merge_gender_pick.sql"),
  // GAP-12 redefines app.scheduled_debt_overdue() of _invoice_imported_documents_out_of_debt.sql last (company rules)
  migrationFile("_debt_overdue_company_rules.sql"),
  // MNY-01 redefines public.report_money_waiting() of _customer_price_review.sql last (sample leads left out)
  migrationFile("_money_waiting_no_sample_leads.sql"),
  // PTL-02 (1027) א: app.portal_items() and public.portal_public() last
  migrationFile("_portal_balance_tickets.sql"),
  // CMP-03 (1028) א: app.email_tracking_mint(), app.campaign_ab_counts() and public.campaign_report() last
  migrationFile("_campaign_click_links.sql"),
  // WA-07 (1025) א: app.whatsapp_inbound_extras() and public.whatsapp_job_compose() last
  migrationFile("_whatsapp_auto_reply.sql"),
  migrationFile("_whatsapp_auto_reply_validate.sql"),
  // TKT-02 (1026) ב: app.emit_form_submitted(), public.email_inbound(), the tickets functions last, then the validation
  migrationFile("_ticket_auto_open.sql"),
  migrationFile("_ticket_auto_open_validate.sql"),
  // TKT-05 (1031) א: the message type lists, app.job_payload_ok(), both composers and app.tickets_erase() last, then the validation
  migrationFile("_ticket_satisfaction_survey.sql"),
  migrationFile("_ticket_satisfaction_survey_validate.sql"),
  migrationFile("_follower_role_scope.sql"),
  migrationFile("_booking_branch_one_write.sql"),
  // WA-07 follow-up (1039) ב: whatsapp_sends_automatic_shape last, then its validation
  migrationFile("_conversation_auto_reply_skip.sql"),
  migrationFile("_conversation_auto_reply_skip_validate.sql"),
  // TKT-05 follow-up (1042) ב: public.ticket_survey_public_submit() last
  migrationFile("_ticket_survey_low_score_notice.sql"),
  // PRM-03 (1032) א: app.custom_role_denied_ok() and app.campaigns_readable|_writable() last (a custom role may deny mass_send)
  migrationFile("_custom_role_deny_mass_send.sql"),
  // item 12 (CHN-03): public.accountant_file and public.accountant_home last
  migrationFile("_accountant_member_rule.sql"),
  // item 15 (TRU-05): app.org_health_facts and public.platform_health_watch last
  migrationFile("_org_health_sign_in_days.sql"),
  // item 17 (AUT-14): public.ai_step_compose and app.automation_template_problem last
  migrationFile("_ai_step_options_templates.sql"),
  migrationFile("_api_key_race.sql"),
  // HEB-07 wave 4 completion item 16: both composers and app.pdf_kept_locale_of() last
  migrationFile("_customer_locale_send_time.sql"),
  // EML-06 owner (1058) ב: app.email_tracking_mint() last
  migrationFile("_card_email_click_links.sql"),
  migrationFile("_whatsapp_meeting_fallback.sql"),
  migrationFile("_whatsapp_meeting_fallback_validate.sql"),
  migrationFile("_whatsapp_media_late_uploads.sql"),
  // RPT-04 completion: the report builder's catalog, compile and records last (the timeline object)
  migrationFile("_report_builder_activities.sql"),
  // APR-01 credits: the approval functions and the approval_requests_select policy last, then the validation
  migrationFile("_credit_approvals.sql"),
  migrationFile("_credit_approvals_validate.sql"),
  // weekly review of 29 December 2026: RVW-256/257/260, RVW-261, RVW-259 and RVW-264 (ד) last
  migrationFile("_review_1229_customer_moves.sql"),
  migrationFile("_review_1229_definer_reads.sql"),
  migrationFile("_review_1229_retention.sql"),
  migrationFile("_review_1229_policy_initplan.sql"),
  // PRD-01 follow-up: products' custom fields and images (app.custom_field_uses, the files policies, app.files_before_insert,
  // public.confirm_file_upload and app.reconcile_pending_files last), then the validation
  migrationFile("_product_custom_fields.sql"),
  migrationFile("_product_images.sql"),
  migrationFile("_product_custom_fields_validate.sql"),
  // MSG-07 follow-ups: app.conversation_fold_quietly last
  migrationFile("_merge_followups.sql"),
  // AUT-02 (rest): app.run_automation_actions() last (the create_project step)
  migrationFile("_automation_create_project.sql"),
  // MNY-01 dormant group: public.report_money_waiting() last
  migrationFile("_money_waiting_dormant.sql"),
  // TKT-02 portal tickets: app.tickets_check() and public.portal_public() last, then the validation
  migrationFile("_portal_ticket_submit.sql"),
  migrationFile("_portal_ticket_submit_validate.sql"),
  // LST-05 completion: app.segment_condition last (multiple choice, date with time)
  migrationFile("_segment_filter_multi_datetime.sql"),
  // CAP-02 / ADS-01: app.merge_columns(), app.merge_pick_check() and public.merge_records() last (the campaign block)
  migrationFile("_merge_campaign_pick.sql"),
  // owner 1118: api_keys_revoke_shape with mfa_reset after _api_sensitive_mode.sql's, then its validation
  migrationFile("_mfa_reset_api_keys.sql"),
  migrationFile("_mfa_reset_api_keys_validate.sql"),
  // RVW-266: app.approval_requests_erase() last (requests a merge moved)
  migrationFile("_merge_credit_approvals.sql"),
  // RVW-268..RVW-271: the low-score notice, the meeting fallback, the fold repair, the held-message notices and the old-rows purge last
  migrationFile("_review_1231_fixes.sql"),
  // CAP-02 / ADS-01 follow-up: public.merge_records() last (ad lead ids before the picks)
  migrationFile("_merge_ad_ids_before_picks.sql"),
  // DEAL-04 / AUT-02 follow-up: app.automation_create_project() last (the per-deal lock)
  migrationFile("_won_deal_project_one_lock.sql"),
  // 022040: app.ad_event_refusal() last (Google's age from the click id's arrival)
  migrationFile("_ad_events_merge_gaps.sql"),
  // backlog item 9 L1: app.merge_credit_approvals() last (the scope locks first)
  migrationFile("_merge_credit_scope_lock.sql"),
  // AIX-05: app.ai_action_credits() last (reply_draft)
  migrationFile("_ai_reply_draft.sql"),
  // AI-08: app.ai_action_credits() last (report_question, merge_suggest)
  migrationFile("_ai_merge_report_questions.sql"),
  // FLD-13: app.sample_untouched(), app.import_record_worked() of _message_sequences.sql, app.plan_key_defaults() of
  // _shared_inbox.sql and the custom field functions (check, recheck, uses) last; then its validation
  migrationFile("_custom_objects.sql"),
  migrationFile("_custom_objects_validate.sql"),
  // CAL-17: app.plan_key_defaults() and public.create_meeting_series() last
  migrationFile("_calendar_resources.sql"),
  // FSM-01: app.plan_key_defaults() last, then app.sample_untouched() and app.import_record_worked() (an asset is work)
  migrationFile("_field_service.sql"),
  migrationFile("_assets_work.sql"),
  // FSM-02: app.sample_untouched() and app.import_record_worked() of _assets_work.sql last (a service call is work)
  // FSM-02 review L4: _service_calls.sql alters assets_select after _field_service.sql
  migrationFile("_service_calls.sql"),
  migrationFile("_service_calls_work.sql"),
  // USR-15: app.plan_key_defaults(), app.membership_role() and app.completeness_keys() last (the sign-in hours)
  migrationFile("_sign_in_hours.sql"),
  // DEAL-12: app.plan_key_defaults() last (deal_currency); then its validation
  migrationFile("_deal_currency.sql"),
  migrationFile("_deal_currency_validate.sql"),
  // CMP-06: app.plan_key_defaults(), app.guard_form() and public.link_preview_public() last (landing pages), then its validate
  migrationFile("_landing_pages.sql"),
  migrationFile("_landing_pages_validate.sql"),
];

// Owner's decision, 13 October 2026 (DEAL-01, MNY-01, MNY-05): a deal is stuck by time in its
// stage: days since it entered the stage > the stage's rot_days (null = 14). Postponed deals are
// not stuck before their day; closed deals never are. Every row says when the last activity was,
// and deals without activity come first.
describe("stuck deals by time in stage", () => {
  let owner: U;
  let member: U;
  let org: string;
  let pipelineId: string;
  let openStage: string;
  let secondStage: string;
  let wonStage: string;

  const stageEntered = async (dealId: string) =>
    asAdmin(async (q) => (await q<{ at: Date }>("select stage_entered_at as at from public.deals where id = $1", [dealId])).rows[0].at);

  const newDeal = (userId: string, name: string, stageId = openStage) =>
    asUser(userId, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.deals (organization_id, pipeline_id, stage_id, name, amount_agorot) values ($1, $2, $3, $4, 1000) returning id",
          [org, pipelineId, stageId, name],
        )
      ).rows[0].id,
    );

  // the server arranges the past: the deal entered its stage `days` days ago
  const enteredDaysAgo = (dealId: string, days: number) =>
    asAdmin((q) => q("update public.deals set stage_entered_at = now() - make_interval(days => $2) - interval '1 hour' where id = $1", [dealId, days]));

  const report = async (userId: string, args = "$1") =>
    asUser(userId, async (q) => (await q<{ r: StuckRow[] }>(`select public.report_stuck_deals(${args}) as r`, [org])).rows[0].r);

  const rowOf = async (dealId: string) => (await report(owner.id)).find((row) => row.id === dealId);

  // today in the organization's time zone, "YYYY-MM-DD"
  const orgToday = () =>
    asAdmin(async (q) =>
      (await q<{ d: string }>("select to_char((now() at time zone o.timezone)::date, 'YYYY-MM-DD') as d from public.organizations o where o.id = $1", [org])).rows[0].d,
    );
  const snoozeOf = (dealId: string) =>
    asAdmin(async (q) => (await q<{ s: string | null }>("select to_char(snoozed_until, 'YYYY-MM-DD') as s from public.deals where id = $1", [dealId])).rows[0].s);
  const systemEntries = (dealId: string) =>
    asAdmin(async (q) =>
      (
        await q<{ body: string; created_by: string | null; kind: string }>(
          "select body, created_by, metadata ->> 'kind' as kind from public.activities where deal_id = $1 and type = 'system' order by created_at",
          [dealId],
        )
      ).rows,
    );

  beforeAll(async () => {
    owner = await createUser("stuck-owner");
    org = await createOrg(owner.id);
    member = await addMember(org, owner.id, "member", "stuck-member");
    const pipeline = await defaultPipeline(org);
    pipelineId = pipeline.pipelineId;
    const open = pipeline.stages.filter((s) => s.kind === "open");
    openStage = open[0].id;
    secondStage = open[1].id;
    wonStage = pipeline.stages.find((s) => s.kind === "won")!.id;
    // the default of 14 days on the stages under test
    await asAdmin((q) => q("update public.stages set rot_days = null where pipeline_id = $1", [pipelineId]));
  });

  describe("stage_entered_at", () => {
    it("is set on insert, even when a person sends another value", async () => {
      const id = await asUser(owner.id, async (q) =>
        (
          await q<{ id: string }>(
            `insert into public.deals (organization_id, pipeline_id, stage_id, name, stage_entered_at)
             values ($1, $2, $3, 'הכנסה', now() - interval '90 days') returning id`,
            [org, pipelineId, openStage],
          )
        ).rows[0].id,
      );
      expect(Date.now() - (await stageEntered(id)).getTime()).toBeLessThan(60_000);
    });

    it("moves with a change of stage, for every writer", async () => {
      const id = await newDeal(owner.id, "מעבר שלב");
      await enteredDaysAgo(id, 30);
      await asUser(owner.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [id, secondStage]));
      expect(Date.now() - (await stageEntered(id)).getTime()).toBeLessThan(60_000);

      await enteredDaysAgo(id, 30);
      await asAdmin((q) => q("update public.deals set stage_id = $2 where id = $1", [id, openStage]));
      expect(Date.now() - (await stageEntered(id)).getTime()).toBeLessThan(60_000);
    });

    it("stays when anything else changes, and a person cannot write it", async () => {
      const id = await newDeal(owner.id, "שינוי אחר");
      await enteredDaysAgo(id, 30);
      const before = await stageEntered(id);
      await asUser(owner.id, (q) => q("update public.deals set name = 'שם חדש', amount_agorot = 5000 where id = $1", [id]));
      expect((await stageEntered(id)).getTime()).toBe(before.getTime());

      // straight through the API: an old date (makes it stuck) and a new one (hides it)
      for (const value of ["now() - interval '200 days'", "now()"]) {
        const n = await asUser(owner.id, async (q) => (await q(`update public.deals set stage_entered_at = ${value} where id = $1 returning id`, [id])).rowCount);
        expect(n).toBe(1);
        expect((await stageEntered(id)).getTime()).toBe(before.getTime());
      }
    });
  });

  describe("snoozed_until", () => {
    it("whoever may edit the deal writes it; others cannot", async () => {
      const id = await newDeal(owner.id, "דחייה");
      const set = (userId: string, day: string | null) =>
        asUser(userId, async (q) => (await q("update public.deals set snoozed_until = $2 where id = $1 returning id", [id, day])).rowCount);
      const today = await orgToday();
      const plus = (n: number) => asAdmin(async (q) => (await q<{ d: string }>("select to_char($1::date + $2::int, 'YYYY-MM-DD') as d", [today, n])).rows[0].d);
      expect(await set(owner.id, await plus(10))).toBe(1);
      expect(await set(member.id, await plus(11))).toBe(0);
      expect(await snoozeOf(id)).toBe(await plus(10));
      expect(await set(owner.id, null)).toBe(1);
    });

    it("a person postpones only to a day after today, at most 366 days ahead", async () => {
      const id = await newDeal(owner.id, "גבולות דחייה");
      const today = await orgToday();
      const set = (expr: string) => asUser(owner.id, (q) => q(`update public.deals set snoozed_until = ${expr} where id = $1`, [id]));
      for (const bad of [`'${today}'::date`, `'${today}'::date - 1`, `'${today}'::date + 367`, "'9999-12-31'::date"]) {
        expect(await pgError(set(bad)), bad).toMatchObject({ code: "P0001", hint: "deal:snoozed_until" });
      }
      // also on insert
      const insert = await pgError(
        asUser(owner.id, (q) =>
          q("insert into public.deals (organization_id, pipeline_id, stage_id, name, snoozed_until) values ($1, $2, $3, 'x', '9999-12-31')", [org, pipelineId, openStage]),
        ),
      );
      expect(insert).toMatchObject({ code: "P0001", hint: "deal:snoozed_until" });
      await set(`'${today}'::date + 1`);
      await set(`'${today}'::date + 366`);
      // a closed deal cannot be postponed by a person
      const won = await newDeal(owner.id, "סגורה לא נדחית", wonStage);
      const closed = await pgError(asUser(owner.id, (q) => q(`update public.deals set snoozed_until = '${today}'::date + 5 where id = $1`, [won])));
      expect(closed).toMatchObject({ code: "P0001", hint: "deal:snoozed_until" });
      // a server writer is not limited
      await asAdmin((q) => q("update public.deals set snoozed_until = '2000-01-01' where id = $1", [id]));
      expect(await snoozeOf(id)).toBe("2000-01-01");
    });

    it("a move to another stage cancels it and logs one line, with no notification", async () => {
      const today = await orgToday();
      const notes = () => asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int as n from public.notifications where user_id = $1", [member.id])).rows[0].n);
      // two deals the member follows; the same move, one postponed and one not
      const plain = await newDeal(owner.id, "מעבר בלי דחייה");
      const id = await newDeal(owner.id, "דחייה ומעבר");
      for (const deal of [plain, id]) {
        await asUser(member.id, (q) => q("insert into public.record_followers (organization_id, deal_id) values ($1, $2)", [org, deal]));
      }
      await asUser(owner.id, (q) => q(`update public.deals set snoozed_until = '${today}'::date + 5 where id = $1`, [id]));

      // other changes keep it
      await asUser(owner.id, (q) => q("update public.deals set amount_agorot = 9000, name = 'דחייה ומעבר 2' where id = $1", [id]));
      await asUser(owner.id, (q) => q("insert into public.activities (organization_id, deal_id, type, body) values ($1, $2, 'note', 'הערה')", [org, id]));
      expect(await snoozeOf(id)).not.toBeNull();
      expect(await systemEntries(id)).toEqual([]);

      const n0 = await notes();
      await asUser(owner.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [plain, secondStage]));
      const n1 = await notes();
      await asUser(owner.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [id, secondStage]));
      const n2 = await notes();
      // the cancellation adds nothing to what a move notifies anyway
      expect(n2 - n1).toBe(n1 - n0);

      expect(await snoozeOf(id)).toBeNull();
      const stageName = await asAdmin(async (q) => (await q<{ name: string }>("select name from public.stages where id = $1", [secondStage])).rows[0].name);
      // the mover, as on the stage_change entry of the same move
      expect(await systemEntries(id)).toEqual([{ body: `הדחייה בוטלה כי העסקה עברה לשלב ${stageName}`, created_by: owner.id, kind: "snooze_cleared" }]);
      expect(await systemEntries(plain)).toEqual([]);
      // not the last activity: that is the stage_change entry of the move, not later
      const last = (await rowOf(id))?.last_activity_at;
      const stageChange = await asAdmin(async (q) =>
        (await q<{ at: Date }>("select max(occurred_at) as at from public.activities where deal_id = $1 and type in ('stage_change', 'note')", [id])).rows[0].at,
      );
      // to the millisecond (the JSON keeps microseconds)
      expect(last && Math.floor(Date.parse(last))).toBe(stageChange.getTime());
    });

    it("the line is not contact and not the last activity", async () => {
      const id = await newDeal(owner.id, "לא פעילות");
      const today = await orgToday();
      await asUser(owner.id, (q) => q(`update public.deals set snoozed_until = '${today}'::date + 5 where id = $1`, [id]));
      await asAdmin((q) => q("update public.deals set stage_id = $2 where id = $1", [id, secondStage]));
      expect(await systemEntries(id)).toMatchObject([{ created_by: null }]);
      const row = await rowOf(id);
      expect(row).toMatchObject({ no_next_step: true, last_activity_at: null });
      const contact = await asAdmin(async (q) => (await q<{ ok: boolean }>("select 'system' = any (app.contact_types()) as ok")).rows[0].ok);
      expect(contact).toBe(false);
    });

    it("reopening a closed deal cancels it; an expired one is cleared without a line", async () => {
      const id = await newDeal(owner.id, "נפתחה מחדש", wonStage);
      const today = await orgToday();
      await asAdmin((q) => q(`update public.deals set snoozed_until = '${today}'::date + 3 where id = $1`, [id]));
      await asUser(owner.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [id, openStage]));
      expect(await snoozeOf(id)).toBeNull();
      expect(await systemEntries(id)).toHaveLength(1);

      await asAdmin((q) => q(`update public.deals set snoozed_until = '${today}'::date - 2 where id = $1`, [id]));
      await asUser(owner.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [id, secondStage]));
      expect(await snoozeOf(id)).toBeNull();
      expect(await systemEntries(id)).toHaveLength(1);
    });

    it("has a column grant, so it stays writable under column grants", async () => {
      const rows = await asAdmin(async (q) =>
        (
          await q<{ privilege_type: string }>(
            `select privilege_type from information_schema.column_privileges
              where table_schema = 'public' and table_name = 'deals' and column_name = 'snoozed_until' and grantee = 'authenticated'
              order by 1`,
          )
        ).rows.map((r) => r.privilege_type),
      );
      expect(rows).toEqual(expect.arrayContaining(["INSERT", "UPDATE"]));
    });
  });

  describe("report_stuck_deals", () => {
    it("stuck only past the stage's days; rot_days null is 14", async () => {
      const id = await newDeal(owner.id, "ימים בשלב");
      // a task, so no_next_step does not bring the row in by itself
      await asUser(owner.id, (q) => q("insert into public.tasks (organization_id, title, deal_id) values ($1, 'לחזור', $2)", [org, id]));

      await enteredDaysAgo(id, 14);
      expect(await rowOf(id)).toBeUndefined();
      await enteredDaysAgo(id, 15);
      expect(await rowOf(id)).toMatchObject({ stuck: true, no_next_step: false, days_in_stage: 15, limit_days: 14 });

      await asAdmin((q) => q("update public.stages set rot_days = 20 where id = $1", [openStage]));
      try {
        expect(await rowOf(id)).toBeUndefined();
        await enteredDaysAgo(id, 21);
        expect(await rowOf(id)).toMatchObject({ stuck: true, limit_days: 20 });
      } finally {
        await asAdmin((q) => q("update public.stages set rot_days = null where id = $1", [openStage]));
      }
    });

    it("recent activity does not unstick it, and an old one does not make it stuck", async () => {
      const busy = await newDeal(owner.id, "פעילה אבל תקועה");
      await enteredDaysAgo(busy, 30);
      await asUser(owner.id, (q) => q("insert into public.activities (organization_id, deal_id, type, body) values ($1, $2, 'call', 'שיחה')", [org, busy]));
      expect(await rowOf(busy)).toMatchObject({ stuck: true, idle_days: 0 });
      expect((await rowOf(busy))?.last_activity_at).toBeTruthy();

      const fresh = await newDeal(owner.id, "חדשה בשלב");
      await asUser(owner.id, (q) =>
        q("insert into public.activities (organization_id, deal_id, type, body, occurred_at) values ($1, $2, 'call', 'שיחה', now() - interval '60 days')", [org, fresh]),
      );
      // in the list for no next step only
      expect(await rowOf(fresh)).toMatchObject({ stuck: false, no_next_step: true, idle_days: 60 });
    });

    it("a postponed deal is not stuck before its day (organization time zone), and is listed as postponed", async () => {
      const id = await newDeal(owner.id, "נדחתה");
      await asUser(owner.id, (q) => q("insert into public.tasks (organization_id, title, deal_id) values ($1, 'לחזור', $2)", [org, id]));
      await enteredDaysAgo(id, 40);
      const today = await orgToday();
      // the day itself and past days are set by the server here (a person may not)
      const snooze = (expr: string) => asAdmin((q) => q(`update public.deals set snoozed_until = ${expr} where id = $1`, [id]));

      await snooze(`'${today}'::date + 1`);
      expect(await rowOf(id)).toMatchObject({ stuck: false, postponed: true, no_next_step: false });
      await snooze(`'${today}'::date`);
      expect(await rowOf(id)).toMatchObject({ stuck: true, postponed: false });
      await snooze(`'${today}'::date - 3`);
      expect(await rowOf(id)).toMatchObject({ stuck: true });
      await snooze("null");
      expect(await rowOf(id)).toMatchObject({ stuck: true });

      // postponed but not past its days: not in the list
      await enteredDaysAgo(id, 2);
      await snooze(`'${today}'::date + 1`);
      expect(await rowOf(id)).toBeUndefined();
    });

    it("closed deals are never in the list", async () => {
      const id = await newDeal(owner.id, "נסגרה", wonStage);
      await enteredDaysAgo(id, 400);
      expect(await rowOf(id)).toBeUndefined();
    });

    it("puts stuck deals first, then deals without activity first within each group", async () => {
      const rows = await report(owner.id);
      const groups = rows.map((r) => (r.stuck ? 0 : 1));
      expect([...groups].sort()).toEqual(groups);
      for (const g of [0, 1]) {
        const keys = rows.filter((r) => (r.stuck ? 0 : 1) === g).map((r) => (r.last_activity_at ? Date.parse(r.last_activity_at) : -Infinity));
        expect([...keys].sort((a, b) => a - b)).toEqual(keys);
      }
      expect(rows.some((r) => r.stuck) && rows.some((r) => !r.stuck)).toBe(true);
    });

    it("the 200-row limit never pushes a stuck deal out", async () => {
      const other = await createOrg(owner.id, "עסק עמוס");
      const p = await defaultPipeline(other);
      const stage = p.stages.find((s) => s.kind === "open")!.id;
      const stuckId = await asAdmin(async (q) => {
        // 210 deals without a next step and without activity: they sort before any deal with activity
        await q(
          "insert into public.deals (organization_id, pipeline_id, stage_id, name) select $1, $2, $3, 'בלי צעד ' || g from generate_series(1, 210) g",
          [other, p.pipelineId, stage],
        );
        const id = (
          await q<{ id: string }>("insert into public.deals (organization_id, pipeline_id, stage_id, name) values ($1, $2, $3, 'תקועה') returning id", [
            other,
            p.pipelineId,
            stage,
          ])
        ).rows[0].id;
        await q("insert into public.tasks (organization_id, title, deal_id) values ($1, 'לחזור', $2)", [other, id]);
        await q("insert into public.activities (organization_id, deal_id, type, body, created_by) values ($1, $2, 'call', 'שיחה', $3)", [other, id, owner.id]);
        await q("update public.deals set stage_entered_at = now() - interval '30 days' where id = $1", [id]);
        return id;
      });
      const rows = await asUser(owner.id, async (q) => (await q<{ r: StuckRow[] }>("select public.report_stuck_deals($1) as r", [other])).rows[0].r);
      expect(rows).toHaveLength(200);
      expect(rows[0]).toMatchObject({ id: stuckId, stuck: true });
    });

    it("counts only deals the caller may see", async () => {
      await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
      try {
        const rows = await report(member.id);
        expect(rows).toEqual([]);
      } finally {
        await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
      }
    });
  });

  describe("stage-entry fill", () => {
    it("no deal can lack a stage-entry date, so the fill has nothing to do", async () => {
      const nullable = await asAdmin(async (q) =>
        (
          await q<{ is_nullable: string }>(
            "select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'deals' and column_name = 'stage_entered_at'",
          )
        ).rows[0].is_nullable,
      );
      expect(nullable).toBe("NO");
    });

    it("the migration runs twice without changing a deal, and reports the count", async () => {
      const snapshot = () =>
        asAdmin(async (q) => (await q<{ s: string }>("select md5(string_agg(id::text || stage_entered_at::text || updated_at::text, ',' order by id)) as s from public.deals")).rows[0].s);
      const before = await snapshot();
      const missing = await asAdmin(async (q) => {
        for (const file of RERUN) await q(readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
        return (await q<{ n: string }>("select count(*)::text as n from public.deals where stage_entered_at is null")).rows[0].n;
      });
      expect(missing).toBe("0");
      expect(await snapshot()).toBe(before);
      expect(staleRestores(RERUN)).toEqual([]);
      expect(stalePolicies(RERUN)).toEqual([]);
      expect(staleGrants(RERUN)).toEqual([]);
      expect(staleConstraints(RERUN)).toEqual([]);
      expect(staleTriggers(RERUN)).toEqual([]);
    });
  });
});
