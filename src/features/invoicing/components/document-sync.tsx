"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import type { SearchPickerChoice } from "@/components/ui/search-picker";
import { ContactPicker } from "@/features/contacts/components/contact-picker";
import { CompanyPicker } from "@/features/documents/components/company-picker";
import type { ActionResult } from "@/lib/action-result";

import { assignInboxDocumentAction, clearImportedMarkAction, clearRoundingReviewAction, dismissInboxDocumentAction, startDocumentImportAction } from "../sync-actions";
import { IMPORT_MONTH_CHOICES, IMPORT_MONTHS_DEFAULT } from "../sync";

function Result({ result }: { result: ActionResult | null }) {
  if (!result) return null;
  return result.ok ? (
    <p role="status" className="text-sm text-ink-soft">
      {result.message}
    </p>
  ) : (
    <FormError message={result.message} />
  );
}

// review item 2: the history ends the day before the connection, so the period counts back from there
const monthsLabel = (months: number) =>
  months === 12 ? "12 החודשים שלפני החיבור" : months % 12 === 0 ? `${months / 12} השנים שלפני החיבור` : `${months} החודשים שלפני החיבור`;

/** DOC-12: the history of the first connection (owners and admins). */
export function DocumentImportForm({ orgId }: { orgId: string }) {
  const [months, setMonths] = useState<number>(IMPORT_MONTHS_DEFAULT);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <SelectField label="תקופה" name="import_months" value={String(months)} onChange={(event) => setMonths(Number(event.target.value))} className="w-full sm:w-64">
          {IMPORT_MONTH_CHOICES.map((choice) => (
            <option key={choice} value={choice}>
              {monthsLabel(choice)}
            </option>
          ))}
        </SelectField>
        <Button
          loading={pending}
          onClick={() =>
            startTransition(async () => {
              setResult(await startDocumentImportAction(orgId, months));
            })
          }
        >
          קליטת מסמכים קודמים
        </Button>
      </div>
      <Result result={result} />
    </div>
  );
}

/** DOC-11: one document to assign: pick the contact or (owner (473) ג) the company it belongs to, or remove it from the list. */
export function InboxItemActions({ orgId, itemId }: { orgId: string; itemId: string }) {
  const [kind, setKind] = useState<"contact" | "company">("contact");
  const [contact, setContact] = useState<SearchPickerChoice>(null);
  const [company, setCompany] = useState<SearchPickerChoice>(null);
  const chosen = kind === "contact" ? contact : company;
  const [reason, setReason] = useState("");
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <SelectField
          label="שיוך אל"
          name={`kind_${itemId}`}
          value={kind}
          onChange={(event) => setKind(event.target.value === "company" ? "company" : "contact")}
          className="w-full sm:w-36"
        >
          <option value="contact">איש קשר</option>
          <option value="company">חברה</option>
        </SelectField>
        {kind === "contact" ? (
          <ContactPicker orgId={orgId} name={`contact_${itemId}`} label="איש קשר" initial={contact} onChange={setContact} className="w-full sm:w-72" />
        ) : (
          <CompanyPicker orgId={orgId} name={`company_${itemId}`} label="חברה" initial={company} onChange={setCompany} className="w-full sm:w-72" />
        )}
        <Button
          disabled={!chosen}
          loading={pending}
          onClick={() =>
            startTransition(async () => {
              if (chosen) setResult(await assignInboxDocumentAction(orgId, itemId, kind, chosen.id));
            })
          }
        >
          שיוך
        </Button>
      </div>
      {/* owner (475) א: a dismissal needs a reason */}
      <details className="text-sm">
        <summary className="cursor-pointer text-ink-soft">המסמך לא של לקוח שלנו</summary>
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <TextField label="למה" name={`reason_${itemId}`} value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} className="w-full sm:w-72" />
          <ConfirmButton
            title="להסיר את המסמך מהרשימה?"
            description="המסמך לא יירשם במערכת, ופרטי הלקוח שהספק מסר יימחקו מכאן. הוא נשאר אצל הספק."
            confirmLabel="הסרה"
            disabled={reason.trim() === ""}
            action={() => dismissInboxDocumentAction(orgId, itemId, reason)}
          >
            הסרה מהרשימה
          </ConfirmButton>
        </div>
      </details>
      <Result result={result} />
    </div>
  );
}

/** DOC-12 (owner (472) ג): an owner or admin brings an imported document into debt and collection. */
export function ClearImportedButton({ orgId, documentId, path }: { orgId: string; documentId: string; path: string }) {
  return (
    <ConfirmButton
      variant="secondary"
      title="לכלול את המסמך בחובות?"
      description="המסמך נקלט עם המסמכים הקודמים של הספק. אחרי האישור הוא ייספר בחובות, בדוח הגיל ובגבייה, ואם יש לו מועד תשלום שעבר הוא ייחשב באיחור."
      confirmLabel="לכלול בחובות"
      action={() => clearImportedMarkAction(orgId, documentId, path)}
    >
      לכלול בחובות
    </ConfirmButton>
  );
}

/** DOC-06, owner (480) ג: an owner or admin marks a rounding difference as checked. */
export function ClearRoundingButton({ orgId, documentId, path }: { orgId: string; documentId: string; path: string }) {
  return (
    <ConfirmButton
      variant="secondary"
      title="לסמן שהפרש העיגול נבדק?"
      description="המסמך נשאר כפי שהספק הפיק אותו. הסימון רק מוסר מהכרטיס."
      confirmLabel="נבדק"
      action={() => clearRoundingReviewAction(orgId, documentId, path)}
    >
      נבדק
    </ConfirmButton>
  );
}
