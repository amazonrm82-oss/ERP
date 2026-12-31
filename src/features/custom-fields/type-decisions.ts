import type { FieldType } from "./types";

// FLD-06 (parts A and B): every place that switches on a custom field's type, and what it does with each type added after FLD-01.
// The unit test field-type-switches fails when a type is added to FIELD_TYPES without a decision here for every
// place, and when a source file starts switching on types without being listed. "handled": the place has its own
// behaviour for the type; "excluded": the type is left out of it on purpose (the note says why).

// The types FLD-01 put on the screens; every place was written for them.
export const BASELINE_FIELD_TYPES: readonly FieldType[] = [
  "text", "long_text", "number", "currency", "percent", "rating", "select", "multi_select", "checkbox",
  "date", "datetime", "phone", "email", "url", "il_id", "il_company_id", "user",
];

export type TypeDecision = "handled" | "excluded";

export type SwitchPlace = {
  // what the place does with a field's type
  what: string;
  decisions: Partial<Record<FieldType, TypeDecision>>;
  note?: string;
};

const ALL_HANDLED = {
  rich_text: "handled", duration: "handled", status: "handled",
  address: "handled", record_link: "handled", file: "handled",
} as const;
// FLD-06 part B: none of the three (the note of each place says why)
const B_EXCLUDED = { address: "excluded", record_link: "excluded", file: "excluded" } as const;
// FLD-06 part B: an address is plain text there; a record link and a file hold ids
const B_ADDRESS_ONLY = { address: "handled", record_link: "excluded", file: "excluded" } as const;

/** Source files (relative to the repository) and database objects that switch on a custom field's type. */
export const FIELD_TYPE_SWITCHES: Record<string, SwitchPlace> = {
  // the database
  "sql:app.custom_value_ok": {
    what: "value check of every write",
    decisions: ALL_HANDLED,
    note: "part B: what a record link or a file names is checked by app.check_custom_fields for a person's write; conversion copies a link only to the same target and never a file (app.carry_custom_fields)",
  },
  "sql:field_definitions_field_type_check": { what: "the accepted types", decisions: ALL_HANDLED },
  "sql:field_definitions_option_colors_check": {
    what: "option colours",
    decisions: { rich_text: "excluded", duration: "excluded", status: "handled" , ...B_EXCLUDED },
    note: "only a status field has colours. Part B: no colours",
  },
  "sql:app.field_settings_check (unique)": {
    what: "which types may be unique (FLD-07)",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_EXCLUDED },
    note: "a status names a group, not one record; rich text and durations are not identifiers. Part B: an address is not an identifier; a record link or a file names one record's own thing (and has no default, field_definitions_part_b_check)",
  },
  "sql:app.field_condition_check (equals/in)": {
    what: "controllers of a condition (FLD-09)",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_EXCLUDED },
    note: "the new types take 'filled' / 'empty' only; a status 'equals' condition is a follow-up. Part B: 'filled' / 'empty' only (a file field's stored value counts)",
  },
  "sql:app.lead_score_rule_check": {
    what: "score rule operators (LEAD-05)",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_EXCLUDED },
    note: "'filled' / 'empty' only, as conditions; equals / more-than for status and duration are a follow-up. Part B: 'filled' / 'empty' only",
  },
  "sql:lead_routing_rules (select field)": {
    what: "routing by a field (CAP-08)",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_EXCLUDED },
    note: "routing reads a select field only. Part B: select fields only",
  },
  "sql:app.date_trigger fields": {
    what: "automation date triggers",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_EXCLUDED },
    note: "date and datetime only. Part B: date and datetime only",
  },

  // the app
  "src/features/custom-fields/types.ts": { what: "types, labels, types with options", decisions: ALL_HANDLED },
  "src/features/custom-fields/values.ts": { what: "parse, input value, display", decisions: ALL_HANDLED },
  "src/features/lead-peek/queries.ts": {
    what: "the lead side panel's \"מה ביקש\" (UX-01 prototype)",
    decisions: { rich_text: "excluded", duration: "handled", status: "handled", ...B_ADDRESS_ONLY },
    note: "shown through displayCustomFields; rich text, record links and files belong on the full page",
  },
  "src/features/report-builder/queries.ts": {
    what: "the report builder's fields (RPT-04), mirrored by app.report_builder_field",
    decisions: { rich_text: "excluded", duration: "handled", status: "handled", ...B_ADDRESS_ONLY },
    note: "rich text, record links and files hold no value to count or group; an address filters as text",
  },
  "src/features/custom-fields/components/custom-field-inputs.tsx": { what: "the record form input", decisions: ALL_HANDLED },
  "src/features/custom-fields/components/custom-field-value.tsx": { what: "card value (status badge, rich text)", decisions: ALL_HANDLED },
  "src/features/custom-fields/components/field-editor.tsx": { what: "field settings (status colours)", decisions: ALL_HANDLED },
  "src/features/custom-fields/conditions.ts": {
    what: "condition operators and choices (FLD-09)",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_EXCLUDED },
    note: "mirrors the database: 'filled' / 'empty' only. Part B: 'filled' / 'empty' only; a 'require' condition never asks for a file (fieldState), and a move never asks for one (missingRequiredAfter)",
  },
  "src/features/custom-fields/live-conditions.ts": { what: "reading a controller from the form", decisions: ALL_HANDLED, note: "text value, as select" },
  "src/features/custom-fields/server.ts": { what: "typed values kept after a failed submit", decisions: ALL_HANDLED, note: "one input each" },
  "src/features/custom-fields/settings.ts": {
    what: "unique types and defaults (FLD-07)",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_EXCLUDED },
    note: "never unique (mirrors the database); a default is allowed for all three. Part B: never unique; an address takes a default, a record link or a file does not (canHaveDefault); a file field may be required, checked only when the edit card is saved (missingRequiredFiles, owner 26 October 2026), also when a FLD-09 require condition holds there, and a required file is replaced, never removed (fileFieldRequired)",
  },
  "src/features/list-filters/server.ts": {
    what: "list filters",
    decisions: ALL_HANDLED,
    note: "rich text as text, duration in minutes, status as a list. Part B: an address as text; a record link or a file holds an id, so only 'filled' / 'empty' (kind 'presence', owner 26 October 2026). Of the baseline types every one filters since LST-05's completion: a multiple choice holds an option or not, or is empty (kind 'multi'); a date with time by whole days in the business's zone (kind 'date'); a dynamic segment still leaves those two out, as app.segment_filter_holds does",
  },
  "src/features/list-columns/components/list-table.tsx": {
    what: "list cells",
    decisions: ALL_HANDLED,
    note: "part B: an address as text; a record link or a file by name with a link (withFieldRefs, as the viewer reads it), and those two columns do not sort (sortableField)",
  },
  "src/features/deals/components/deal-card-fields.tsx": {
    what: "board card fields",
    decisions: { rich_text: "handled", duration: "handled", status: "handled", ...B_ADDRESS_ONLY },
    note: "part B: an address as text; boardCatalog leaves out a record link or a file (a dragged card does not read other records' names)",
  },
  "src/features/lead-score/rules.ts": {
    what: "score rule operators (LEAD-05)",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_EXCLUDED },
    note: "mirrors the database: 'filled' / 'empty' only. Part B: 'filled' / 'empty' only",
  },
  "src/features/validation-rules/rules.ts": {
    what: "validation rule operators and form values (FLD-11)",
    decisions: { rich_text: "handled", duration: "handled", status: "handled", address: "handled", record_link: "handled", file: "handled" },
    note: "mirrors app.validation_rules_shape: a status is a select (equals / in), a duration takes gt / lt (a typed duration is left to the database in the browser), rich text, an address, a record link and a file are filled / empty only",
  },
  "src/features/automations/set-field.ts": {
    what: "set_field value (AUT-01)",
    decisions: { rich_text: "handled", duration: "handled", status: "handled", ...B_ADDRESS_ONLY },
    note: "part B: an automation never sets a record link or a file (automationSettable; the database refuses it in a run, *_cf_zz_automation_guard)",
  },
  "src/features/automations/field-trigger.ts": {
    what: "\"a field changed\" trigger (AUT-03)",
    decisions: ALL_HANDLED,
    note: "every type may be watched for any change; a value to wait for only on select, status, checkbox and user fields",
  },
  "src/features/automations/components/rule-builder.tsx": {
    what: "set_field input (AUT-01)",
    decisions: { rich_text: "handled", duration: "handled", status: "handled", ...B_ADDRESS_ONLY },
    note: "part B: a record link or a file is never offered",
  },
  "src/features/deals/copy.ts": {
    what: "copying a deal's values (DEAL-11)",
    decisions: { rich_text: "handled", duration: "handled", status: "handled", address: "handled", record_link: "handled", file: "excluded" },
    note: "through inputValue / parseCustomFields; part B: a record link is copied (the database judges it for the copier), a file is not (it belongs to the original deal; parseCustomFields skips it)",
  },
  "src/features/imports/new-field.ts": {
    what: "type guess for a new field from an import column (IMP-01)",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_EXCLUDED },
    note: "never guessed; a person may still pick them, and the values are read by parseCustomFields. Part B: never guessed; createImportFieldAction refuses a record link or a file field (an address is picked by hand)",
  },
  "src/features/industry-templates/templates.ts": {
    what: "industry templates (FLD-05)",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_EXCLUDED },
    note: "the templates use the older types only. Part B: the templates use the older types only",
  },
  "src/features/landing/industry-kits-public.ts": {
    what: "the industry pages' published kits (ADM-06 (618) ב)",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded", ...B_EXCLUDED },
    note: "the kits use the older types only (TemplateFieldType; app.industry_template_part_problem refuses the others)",
  },
  "src/features/industry-templates/stored.ts": {
    what: "stored industry templates and kits (ADM-06)",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded", ...B_EXCLUDED },
    note: "the stored templates use the older types only (TemplateFieldType; app.industry_template_part_problem refuses the others)",
  },
  "src/features/industry-templates/kits.ts": {
    what: "industry kits (VRT-01)",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded", ...B_EXCLUDED },
    note: "the kits' fields use the older types only (their template part has TemplateFieldType of templates.ts)",
  },
  "src/features/intake/fields.ts": {
    what: "public form fields (FORM_EXCLUDED_TYPES)",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_ADDRESS_ONLY },
    note: "part A keeps them off public forms; a visitor's text is plain (REC-04). Part B: an address is a line a visitor types; a record link names a record of the business and a file needs the saved record",
  },
  "src/features/intake/components/form-fields-builder.tsx": {
    what: "form builder 'show if' choices",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_EXCLUDED },
    note: "the types are not offered on forms (FORM_EXCLUDED_TYPES). Part B: the 'show if' choices are select fields; an address shows as 'filled'",
  },
  "src/features/intake/components/public-lead-form.tsx": {
    what: "public form inputs",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_ADDRESS_ONLY },
    note: "FORM_EXCLUDED_TYPES. Part B: an address takes a plain one-line text input (allowed on forms, owner 26 October 2026); the others are not on forms",
  },
  "src/features/prefill-links/components/public-prefill-form.tsx": {
    what: "prefill form inputs (BIZ-05)",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_ADDRESS_ONLY },
    note: "FORM_EXCLUDED_TYPES (app.prefill_excluded_types). Part B: an address takes a plain one-line text input; the others are never on a prefill form",
  },
  "src/features/document-templates/signer-fields.ts": {
    what: "custom fields a signer field may fill (SGN-05)",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded", ...B_ADDRESS_ONLY },
    note: "SIGNER_CF_TYPES = app.signer_field_cf_types: text, long_text, il_id, date, checkbox, select. Part B: an address kind may fill an address field; a record link or file is never filled from a public page",
  },
  "src/features/intake/public-validate.ts": {
    what: "public form messages",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_ADDRESS_ONLY },
    note: "FORM_EXCLUDED_TYPES. Part B: an address is read by parseCustomFields; the others are not on forms",
  },
  "src/features/intake/schema.ts": {
    what: "form builder save check",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_ADDRESS_ONLY },
    note: "FORM_EXCLUDED_TYPES. Part B: FORM_EXCLUDED_TYPES",
  },
  "src/features/lead-distribution/queries.ts": {
    what: "routing fields (CAP-08)",
    decisions: { rich_text: "excluded", duration: "excluded", status: "excluded" , ...B_EXCLUDED },
    note: "select fields only, as the database. Part B: select fields only",
  },
};

// FLD-12: the three computed types (formula, rollup, autonumber), place by place. A formula and a roll-up are worked out
// when read (public.computed_field_values) and never stored; a running number is a stored number given by the database
// on insert and never changed. None is ever typed in, defaulted, required, unique, a condition, a rule or a form field.
const C_HANDLED = { formula: "handled", rollup: "handled", autonumber: "handled" } as const;
const C_EXCLUDED = { formula: "excluded", rollup: "excluded", autonumber: "excluded" } as const;
// a running number is a stored number: it behaves as one where only the stored value matters
const C_NUMBER_ONLY = { formula: "excluded", rollup: "excluded", autonumber: "handled" } as const;
// the report builder: the stored formula and roll-up values as numbers, never the running number
const C_NUMBER_ONLY_STORED = { formula: "handled", rollup: "handled", autonumber: "excluded" } as const;

const FLD12: Record<string, { decisions: Record<"formula" | "rollup" | "autonumber", TypeDecision>; note: string }> = {
  "sql:app.custom_value_ok": { decisions: C_HANDLED, note: "FLD-12: false for every value of the three, so conversion, set_field and defaults never write one" },
  "sql:field_definitions_field_type_check": { decisions: C_HANDLED, note: "FLD-12: accepted (widened NOT VALID, validated in 021402)" },
  "sql:field_definitions_option_colors_check": { decisions: C_EXCLUDED, note: "FLD-12: no colours (computed_field:settings)" },
  "sql:app.field_settings_check (unique)": { decisions: C_EXCLUDED, note: "FLD-12: never unique (computed_field:settings)" },
  "sql:app.field_condition_check (equals/in)": { decisions: C_EXCLUDED, note: "FLD-12: never a controller (field_definitions_computed_check, computed_field:not_allowed)" },
  "sql:app.lead_score_rule_check": { decisions: C_EXCLUDED, note: "FLD-12: never scored (lead_score_rules_computed)" },
  "sql:lead_routing_rules (select field)": { decisions: C_EXCLUDED, note: "FLD-12: select fields only" },
  "sql:app.date_trigger fields": { decisions: C_EXCLUDED, note: "FLD-12: date and datetime only" },
  "src/features/custom-fields/types.ts": { decisions: C_HANDLED, note: "FLD-12: labels; sortableField: a formula sorts by its stored value, a roll-up only for a reader who sees every record (owner (542) ב, (543) ב)" },
  "src/features/custom-fields/values.ts": { decisions: C_HANDLED, note: "FLD-12: never read from a form; shown through formatComputed" },
  "src/features/report-builder/queries.ts": { decisions: C_NUMBER_ONLY_STORED, note: "RPT-04 completion: a formula and a roll-up by their STORED value (stored_formula_values / stored_rollup_values under their own select policies, a roll-up empty for a viewer who does not see every record); never a group; a running number stays out (summing it means nothing)" },
  "src/features/lead-peek/queries.ts": { decisions: C_EXCLUDED, note: "FLD-12: the panel does not read formula and roll-up values; they belong on the full page" },
  "src/features/custom-fields/components/custom-field-inputs.tsx": { decisions: C_HANDLED, note: "FLD-12: left out of every form" },
  "src/features/custom-fields/components/custom-field-value.tsx": { decisions: C_HANDLED, note: "FLD-12: the formatted text" },
  "src/features/custom-fields/components/field-editor.tsx": { decisions: C_HANDLED, note: "FLD-12: ComputedSettings; no unique, read-only, default or condition" },
  "src/features/custom-fields/conditions.ts": { decisions: C_EXCLUDED, note: "FLD-12: never a controller (opsForType answers none)" },
  "src/features/custom-fields/live-conditions.ts": { decisions: C_EXCLUDED, note: "FLD-12: never a controller, no input to read" },
  "src/features/custom-fields/server.ts": { decisions: C_EXCLUDED, note: "FLD-12: no input, nothing typed to keep" },
  "src/features/custom-fields/settings.ts": { decisions: C_EXCLUDED, note: "FLD-12: never unique, never required, no default (canBeRequired, canHaveDefault)" },
  "src/features/list-filters/server.ts": { decisions: C_HANDLED, note: "FLD-12: a running number filters as a number; a formula by its stored value (stored_formulas), a roll-up by its stored figure only for a reader who sees every record (computedListColumn)" },
  "src/features/list-columns/components/list-table.tsx": { decisions: C_HANDLED, note: "FLD-12: the list queries add the formula and roll-up values (withComputedValues); the sort follows sortableField" },
  "src/features/deals/components/deal-card-fields.tsx": { decisions: C_NUMBER_ONLY, note: "FLD-12: boardCatalog leaves out a formula and a roll-up (the board does not read them); a running number is stored" },
  "src/features/lead-score/rules.ts": { decisions: C_EXCLUDED, note: "FLD-12: customFieldOps answers none" },
  "src/features/validation-rules/rules.ts": { decisions: C_EXCLUDED, note: "FLD-12: opsForFieldType answers none (validation_rules_computed refuses it)" },
  "src/features/automations/set-field.ts": { decisions: C_EXCLUDED, note: "FLD-12: never set (automationSettable; app.custom_value_ok refuses every value)" },
  "src/features/automations/field-trigger.ts": { decisions: C_EXCLUDED, note: "FLD-12: never watched (watchChoices leaves them out): not stored, or never changed" },
  "src/features/automations/components/rule-builder.tsx": { decisions: C_EXCLUDED, note: "FLD-12: never offered" },
  "src/features/deals/copy.ts": { decisions: C_EXCLUDED, note: "FLD-12: not copied (parseCustomFields skips them); a copy gets its own running number" },
  "src/features/imports/new-field.ts": { decisions: C_EXCLUDED, note: "FLD-12: never guessed; createImportFieldAction refuses them" },
  "src/features/industry-templates/templates.ts": { decisions: C_EXCLUDED, note: "FLD-12: the templates use the older types only" },
  "src/features/industry-templates/kits.ts": { decisions: C_EXCLUDED, note: "FLD-12: the kits use the older types only" },
  "src/features/industry-templates/stored.ts": { decisions: C_EXCLUDED, note: "FLD-12: the stored templates use the older types only" },
  "src/features/landing/industry-kits-public.ts": { decisions: C_EXCLUDED, note: "FLD-12: the kits use the older types only" },
  "src/features/intake/fields.ts": { decisions: C_EXCLUDED, note: "FLD-12: FORM_EXCLUDED_TYPES; the database strips or keeps any value sent for one" },
  "src/features/intake/components/form-fields-builder.tsx": { decisions: C_EXCLUDED, note: "FLD-12: FORM_EXCLUDED_TYPES" },
  "src/features/intake/components/public-lead-form.tsx": { decisions: C_EXCLUDED, note: "FLD-12: FORM_EXCLUDED_TYPES" },
  "src/features/prefill-links/components/public-prefill-form.tsx": { decisions: C_EXCLUDED, note: "FLD-12: FORM_EXCLUDED_TYPES; the database strips or keeps any value sent for one" },
  "src/features/document-templates/signer-fields.ts": { decisions: C_EXCLUDED, note: "FLD-12: SIGNER_CF_TYPES is closed" },
  "src/features/intake/public-validate.ts": { decisions: C_EXCLUDED, note: "FLD-12: FORM_EXCLUDED_TYPES" },
  "src/features/intake/schema.ts": { decisions: C_EXCLUDED, note: "FLD-12: FORM_EXCLUDED_TYPES" },
  "src/features/lead-distribution/queries.ts": { decisions: C_EXCLUDED, note: "FLD-12: select fields only" },
};
for (const [place, extra] of Object.entries(FLD12)) {
  const entry = FIELD_TYPE_SWITCHES[place];
  // a place missing here fails the unit test field-type-switches (its decisions would lack the three types)
  if (!entry) continue;
  Object.assign(entry.decisions, extra.decisions);
  entry.note = entry.note ? `${entry.note}. ${extra.note}` : extra.note;
}
// AUT-14's own file: which custom field types an automation AI step may write (AI_STEP_FIELD_TYPES = app.ai_step_field_types)
FIELD_TYPE_SWITCHES["src/features/ai/automation-step.ts"] = {
  what: "the types an automation AI step writes (AUT-14)",
  decisions: {
    rich_text: "handled", duration: "excluded", status: "handled", ...B_EXCLUDED, ...C_EXCLUDED,
  },
  note: "a summary goes to text, long text or rich text, a classification to a select or a status field; never a number, a link, a file or a computed field",
};
// FLD-12's own file: which custom field types a formula reads (FORMULA_INPUT_TYPES)
FIELD_TYPE_SWITCHES["src/features/computed-fields/config.ts"] = {
  what: "the types a formula reads (FLD-12)",
  decisions: {
    rich_text: "excluded", duration: "handled", status: "excluded", address: "excluded", record_link: "excluded", file: "excluded",
    ...C_EXCLUDED,
  },
  note: "numbers, amounts, percents, ratings, durations (minutes) and dates only (= app.formula_input_kind); never another computed field",
};
// AIX-01's own file: which custom field types a setup proposal may create (SETUP_FIELD_TYPES)
FIELD_TYPE_SWITCHES["src/features/ai/setup-ai.ts"] = {
  what: "the types an AI setup proposal creates (AIX-01)",
  decisions: { rich_text: "excluded", duration: "excluded", status: "excluded", ...B_EXCLUDED, ...C_EXCLUDED },
  note: "the industry templates' plain types only (text, number, currency, percent, select, multi_select, checkbox, date, url)",
};
// AUT-15's own file: which custom field types an automation condition tests (CF_CONDITION_KINDS = app.automation_cf_kind)
FIELD_TYPE_SWITCHES["src/features/automations/cf-conditions.ts"] = {
  what: "the types an automation condition tests, and their operators (AUT-15)",
  decisions: {
    rich_text: "excluded", duration: "handled", status: "handled", address: "handled", record_link: "excluded", file: "excluded",
    ...C_EXCLUDED,
  },
  note: "a status as a select, a duration as a number (minutes), an address as text; rich text, a record link and a file are never tested (their values are markup or ids); computed fields never (a formula and a roll-up are not stored, a running number is not a condition the owner asked for)",
};
