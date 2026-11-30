"use client";

import { useActionState, useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { TrashIcon } from "@/components/ui/icons";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import {
  addTeamMemberAction,
  createTeamAction,
  deleteTeamAction,
  removeTeamMemberAction,
  renameTeamAction,
  setPrimaryTeamAction,
  setTeamManagerAction,
  setTeamParentAction,
} from "../actions";
import type { TeamDetails } from "../queries";

type ParentOption = { id: string; label: string };

// PRM-05: the explanation next to every parent-team picker
const PARENT_HINT = "מנהל של צוות האב רואה ועורך גם את הרשומות של הצוות הזה ושל כל הצוותים שמתחתיו.";

function ParentOptions({ parents }: { parents: ParentOption[] }) {
  return (
    <>
      <option value="">בלי צוות אב</option>
      {parents.map((parent) => (
        <option key={parent.id} value={parent.id}>
          {parent.label}
        </option>
      ))}
    </>
  );
}

export function CreateTeamForm({ orgId, parents }: { orgId: string; parents: ParentOption[] }) {
  const [state, formAction] = useActionState<FormState, FormData>(createTeamAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          label="שם הצוות"
          name="name"
          required
          maxLength={80}
          autoComplete="off"
          defaultValue={failure?.values?.name}
          error={failure?.fieldErrors?.name}
        />
        {parents.length > 0 ? (
          <SelectField
            label="צוות אב"
            name="parent_team_id"
            defaultValue={failure?.values?.parent_team_id ?? ""}
            error={failure?.fieldErrors?.parent_team_id}
            hint={PARENT_HINT}
          >
            <ParentOptions parents={parents} />
          </SelectField>
        ) : null}
      </div>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <SubmitButton pendingText="יוצרים…">יצירת צוות</SubmitButton>
    </form>
  );
}

/** PRM-05: the team's parent team, or none (a top team). */
export function TeamParentForm({
  orgId,
  teamId,
  parentId,
  parents,
}: {
  orgId: string;
  teamId: string;
  parentId: string | null;
  parents: ParentOption[];
}) {
  const [state, formAction] = useActionState<FormState, FormData>(setTeamParentAction.bind(null, orgId, teamId), null);
  const failure = state && !state.ok ? state : null;
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <SelectField
          label="צוות אב"
          name="parent_team_id"
          className="min-w-0 flex-1"
          defaultValue={failure?.values?.parent_team_id ?? parentId ?? ""}
          error={failure?.fieldErrors?.parent_team_id}
          hint={PARENT_HINT}
        >
          <ParentOptions parents={parents} />
        </SelectField>
        <SubmitButton className="sm:mt-6.5">שמירה</SubmitButton>
      </div>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <FormNotice message={state?.ok ? state.message : null} />
    </form>
  );
}

export function RenameTeamForm({ orgId, team }: { orgId: string; team: { id: string; name: string } }) {
  const [state, formAction] = useActionState<FormState, FormData>(renameTeamAction.bind(null, orgId, team.id), null);
  const failure = state && !state.ok ? state : null;
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <TextField
          label="שם הצוות"
          name="name"
          required
          maxLength={80}
          autoComplete="off"
          className="flex-1"
          defaultValue={failure?.values?.name ?? team.name}
          error={failure?.fieldErrors?.name}
        />
        <SubmitButton className="sm:mt-6.5">שמירה</SubmitButton>
      </div>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <FormNotice message={state?.ok ? state.message : null} />
    </form>
  );
}

type Candidate = { userId: string; name: string };

export function AddTeamMemberForm({ orgId, teamId, candidates }: { orgId: string; teamId: string; candidates: Candidate[] }) {
  const [state, formAction] = useActionState<FormState, FormData>(addTeamMemberAction.bind(null, orgId, teamId), null);
  const failure = state && !state.ok ? state : null;

  if (candidates.length === 0) {
    return <p className="text-md text-ink-soft">כל המשתמשים הפעילים כבר בצוות.</p>;
  }

  return (
    <form action={formAction} className="space-y-3" noValidate>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <SelectField label="משתמש" name="user_id" defaultValue="" error={failure?.fieldErrors?.user_id}>
        <option value="" disabled>
          בחירת משתמש
        </option>
        {candidates.map((candidate) => (
          <option key={candidate.userId} value={candidate.userId}>
            {candidate.name}
          </option>
        ))}
      </SelectField>
      <label className="flex items-start gap-2 text-md">
        <input type="checkbox" name="is_manager" className="mt-1 size-4 accent-accent" />
        <span>מנהל הצוות (רואה ועורך את רשומות הצוות ותתי-הצוותים שלו, אם התפקיד שלו &quot;מנהל צוות&quot;)</span>
      </label>
      <SubmitButton size="sm" pendingText="מוסיפים…">
        הוספה לצוות
      </SubmitButton>
    </form>
  );
}

type MembersProps = { orgId: string; teamId: string; members: TeamDetails["members"]; editable: boolean };

export function TeamMembersList({ orgId, teamId, members, editable }: MembersProps) {
  if (members.length === 0) {
    return <p className="px-4 py-6 text-center text-md text-ink-soft sm:px-5">אין עדיין משתמשים בצוות.</p>;
  }
  return (
    <ul className="divide-y divide-line">
      {members.map((member) => (
        <TeamMemberRow key={`${member.userId}-${member.isManager}-${member.primary.isPrimary}`} orgId={orgId} teamId={teamId} member={member} editable={editable} />
      ))}
    </ul>
  );
}

function TeamMemberRow({
  orgId,
  teamId,
  member,
  editable,
}: {
  orgId: string;
  teamId: string;
  member: TeamDetails["members"][number];
  editable: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function run(action: () => Promise<{ ok: boolean; message?: string }>) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        setError(result.message ?? null);
      }
    });
  }

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 font-medium">
          {member.name}
          {member.isManager ? <Badge tone="accent">מנהל הצוות</Badge> : null}
          {member.primary.isPrimary ? <Badge>צוות ראשי</Badge> : null}
        </p>
        {member.email ? (
          <p dir="ltr" className="truncate text-end text-sm text-ink-soft sm:text-start">
            {member.email}
          </p>
        ) : null}
        {member.primary.noRecordTeam ? (
          <p className="mt-1 text-sm text-ink-soft">
            {`חבר ב-${member.primary.teamCount} צוותים, בלי צוות ראשי. רשומות חדשות שלו לא משויכות לצוות.`}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="mt-1 text-sm text-danger">
            {error}
          </p>
        ) : null}
      </div>
      {editable ? (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={pending}
            onClick={() => run(() => setTeamManagerAction(orgId, teamId, member.userId, !member.isManager))}
          >
            {member.isManager ? "ביטול ניהול" : "מינוי למנהל הצוות"}
            <span className="sr-only">: {member.name}</span>
          </Button>
          {member.primary.teamCount > 1 ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={pending}
              onClick={() => run(() => setPrimaryTeamAction(orgId, teamId, member.userId, !member.primary.isPrimary))}
            >
              {member.primary.isPrimary ? "ביטול צוות ראשי" : "קביעה כצוות ראשי"}
              <span className="sr-only">: {member.name}</span>
            </Button>
          ) : null}
          <Button
            variant="danger-ghost"
            size="sm"
            disabled={pending}
            onClick={() => run(() => removeTeamMemberAction(orgId, teamId, member.userId))}
          >
            הסרה
            <span className="sr-only">: {member.name}</span>
          </Button>
        </div>
      ) : null}
    </li>
  );
}

export function DeleteTeamButton({ orgId, teamId, teamName }: { orgId: string; teamId: string; teamName: string }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function confirm() {
    setError(null);
    startTransition(async () => {
      const result = await deleteTeamAction(orgId, teamId);
      // only reached when the action did not redirect
      if (!result.ok) {
        setError(result.message);
      }
    });
  }

  if (!confirming) {
    return (
      <Button variant="danger-ghost" size="sm" onClick={() => setConfirming(true)}>
        <TrashIcon className="size-4.5" />
        מחיקת הצוות
      </Button>
    );
  }

  return (
    <div role="group" aria-labelledby="delete-team-title" className="rounded-lg border border-line bg-surface p-4">
      <p id="delete-team-title" className="font-medium">
        למחוק את הצוות &quot;{teamName}&quot;?
      </p>
      <p className="mt-1 text-sm text-ink-soft">
        המשתמשים לא נמחקים, והרשומות נשארות אצל האחראים שלהן בלי שיוך לצוות. אי אפשר לבטל את המחיקה.
      </p>
      <FormError message={error} className="mt-3" />
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="danger" size="sm" onClick={confirm} disabled={pending} aria-busy={pending || undefined}>
          {pending ? "מוחקים…" : "מחיקת הצוות"}
        </Button>
        <Button variant="secondary" size="sm" autoFocus onClick={() => setConfirming(false)} disabled={pending}>
          לא עכשיו
        </Button>
      </div>
    </div>
  );
}
