"use client";

import { useActionState, useCallback } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextareaField, TextField } from "@/components/ui/field";
import { SearchPicker } from "@/components/ui/search-picker";
import { SubmitButton } from "@/components/ui/submit-button";
import { FormGuard } from "@/components/ui/unsaved-changes";
import { ContactPicker } from "@/features/contacts/components/contact-picker";
import type { FormState } from "@/lib/action-result";

import { createTicketAction, searchTicketCompaniesAction, updateTicketAction } from "../actions";
import {
  TICKET_CHANNEL_LABELS,
  TICKET_CHANNELS,
  TICKET_PRIORITIES,
  TICKET_PRIORITY_LABELS,
  TICKET_STATUS_LABELS,
  TICKET_STATUSES,
} from "../model";

type Option = { id: string; name: string };

export type TicketFormInitial = {
  subject: string;
  description: string;
  channel: string;
  priority: string;
  status: string;
  category_id: string;
  owner_id: string;
  team_id: string;
  contact: { id: string; label: string } | null;
  company: { id: string; label: string } | null;
};

type Props = {
  orgId: string;
  // null = a new ticket
  ticketId: string | null;
  initial: TicketFormInitial;
  categories: Array<Option & { isActive: boolean }>;
  members: Option[];
  teams: Option[];
};

/** TKT-01: one form for a new ticket and for changing one. */
export function TicketForm({ orgId, ticketId, initial, categories, members, teams }: Props) {
  const action = ticketId ? updateTicketAction.bind(null, orgId, ticketId) : createTicketAction.bind(null, orgId);
  const [state, formAction] = useActionState<FormState, FormData>(action, null);
  const failed = state && !state.ok ? state : null;
  const values = failed?.values ?? {};
  const errors = failed?.fieldErrors ?? {};
  const value = (name: keyof TicketFormInitial) => (values[name] ?? (initial[name] as string | null) ?? "") as string;
  const searchCompanies = useCallback((query: string) => searchTicketCompaniesAction(orgId, query), [orgId]);
  // a hidden category stays offered on the ticket that already has it
  const shownCategories = categories.filter((c) => c.isActive || c.id === initial.category_id);

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormGuard state={state} />
      <FormError message={failed?.message ?? null} />
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
      <TextField label="נושא" name="subject" required maxLength={200} autoComplete="off" defaultValue={value("subject")} error={errors.subject} />
      <TextareaField label="תיאור" name="description" maxLength={10000} rows={4} defaultValue={value("description")} error={errors.description} />
      <div className="grid gap-3 sm:grid-cols-2">
        <ContactPicker orgId={orgId} name="contact_id" label="איש קשר" initial={initial.contact} error={errors.contact_id} />
        <SearchPicker
          name="company_id"
          label="חברה"
          initial={initial.company}
          search={searchCompanies}
          placeholder="הקלידו שם חברה"
          error={errors.company_id}
        />
        <SelectField label="ערוץ" name="channel" defaultValue={value("channel") || "phone"} error={errors.channel}>
          {TICKET_CHANNELS.map((c) => (
            <option key={c} value={c}>
              {TICKET_CHANNEL_LABELS[c]}
            </option>
          ))}
        </SelectField>
        <SelectField label="קטגוריה" name="category_id" defaultValue={value("category_id")} error={errors.category_id}>
          <option value="">בלי קטגוריה</option>
          {shownCategories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </SelectField>
        <SelectField label="עדיפות" name="priority" defaultValue={value("priority") || "normal"} error={errors.priority}>
          {[...TICKET_PRIORITIES].reverse().map((p) => (
            <option key={p} value={p}>
              {TICKET_PRIORITY_LABELS[p]}
            </option>
          ))}
        </SelectField>
        <SelectField label="סטטוס" name="status" defaultValue={value("status") || "new"} error={errors.status}>
          {TICKET_STATUSES.map((s) => (
            <option key={s} value={s}>
              {TICKET_STATUS_LABELS[s]}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="אחראי"
          name="owner_id"
          defaultValue={value("owner_id")}
          error={errors.owner_id}
          hint={ticketId ? undefined : "בלי בחירה, הפנייה שלכם."}
        >
          <option value="">{ticketId ? "בלי אחראי" : "אני"}</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </SelectField>
        <SelectField label="צוות" name="team_id" defaultValue={value("team_id")} error={errors.team_id}>
          <option value="">בלי צוות</option>
          {teams.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </SelectField>
      </div>
      <SubmitButton>{ticketId ? "שמירה" : "פתיחת פנייה"}</SubmitButton>
    </form>
  );
}
