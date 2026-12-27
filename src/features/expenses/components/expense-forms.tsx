"use client";

import { useRouter } from "next/navigation";
import { useActionState, useCallback, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { DateField } from "@/components/ui/date-picker";
import { Dialog } from "@/components/ui/dialog";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextareaField, TextField } from "@/components/ui/field";
import { SearchPicker, type SearchPickerChoice } from "@/components/ui/search-picker";
import { SubmitButton } from "@/components/ui/submit-button";
import { ContactPicker } from "@/features/contacts/components/contact-picker";
import { CompanyPicker } from "@/features/documents/components/company-picker";
import { DOCUMENT_ACCEPT, FILES_BUCKET } from "@/features/files/types";
import type { ActionResult, FormState } from "@/lib/action-result";
import { createClient } from "@/lib/supabase/client";

import {
  addExpenseCategoryAction,
  createExpenseAction,
  deleteExpenseAction,
  deleteExpenseCategoryAction,
  finishExpenseReceiptAction,
  prepareExpenseReceiptAction,
  removeExpenseReceiptAction,
  renameExpenseCategoryAction,
  searchExpenseDealsAction,
  searchExpenseProjectsAction,
  setExpenseCategoryActiveAction,
  updateExpenseAction,
} from "../actions";
import type { VatMode } from "../schema";

export type CategoryOption = { id: string; name: string; isActive: boolean };

type FieldName =
  | "spent_on"
  | "amount"
  | "vat_mode"
  | "vat"
  | "category_id"
  | "supplier_kind"
  | "supplier_company_id"
  | "supplier_contact_id"
  | "supplier_name"
  | "deal_id"
  | "project_id"
  | "projects_on"
  | "description"
  | "reference";
type Values = Partial<Record<FieldName | `${"supplier_company_id" | "supplier_contact_id" | "deal_id" | "project_id"}__label`, string>>;

/** Uploads a receipt: a row on the server, the object straight to Storage, then the server checks what arrived. */
async function uploadReceipt(orgId: string, expenseId: string, file: File): Promise<string | null> {
  const prepared = await prepareExpenseReceiptAction(orgId, expenseId, { name: file.name, size: file.size, type: file.type || "application/octet-stream" });
  if (!prepared.ok) return prepared.message;
  const { error } = await createClient().storage.from(FILES_BUCKET).upload(prepared.path, file, { contentType: file.type, upsert: false });
  const finished = await finishExpenseReceiptAction(orgId, prepared.id, !error);
  if (error) return `ההעלאה של ${file.name} נכשלה. נסו שוב.`;
  return finished.ok ? null : finished.message;
}

const choice = (id: string | undefined, label: string | undefined): SearchPickerChoice => (id ? { id, label: label || "רשומה" } : null);

function ExpenseFields({ orgId, categories, values, errors }: { orgId: string; categories: CategoryOption[]; values: Values; errors?: Record<string, string> }) {
  const [supplierKind, setSupplierKind] = useState(values.supplier_kind || "name");
  const [vatMode, setVatMode] = useState<VatMode>((values.vat_mode as VatMode) || "included");
  const searchDeals = useCallback((query: string) => searchExpenseDealsAction(orgId, query), [orgId]);
  const searchProjects = useCallback((query: string) => searchExpenseProjectsAction(orgId, query), [orgId]);
  // PRJ-06: the project link shows while the business uses projects, or on an expense that already has one
  const projectsOn = values.projects_on === "1" || Boolean(values.project_id);
  // a switched-off category stays on the expense that holds it, and is not offered to others
  const offered = categories.filter((c) => c.isActive || c.id === values.category_id);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <DateField label="תאריך" name="spent_on" required defaultValue={values.spent_on ?? ""} error={errors?.spent_on} />
      <TextField label="סכום ששולם (₪)" name="amount" required inputMode="decimal" dir="ltr" autoComplete="off" defaultValue={values.amount ?? ""} error={errors?.amount} />
      <SelectField label='מע"מ' name="vat_mode" value={vatMode} onChange={(e) => setVatMode(e.target.value as VatMode)} error={errors?.vat_mode}>
        <option value="included">{'הסכום כולל מע"מ (חישוב לפי השיעור ביום ההוצאה)'}</option>
        <option value="none">{'בלי מע"מ'}</option>
        <option value="manual">{'סכום מע"מ אחר'}</option>
      </SelectField>
      {vatMode === "manual" ? (
        <TextField label='סכום המע"מ (₪)' name="vat" inputMode="decimal" dir="ltr" autoComplete="off" defaultValue={values.vat ?? ""} error={errors?.vat} hint='החלק של המע"מ מתוך הסכום ששולם.' />
      ) : (
        <span aria-hidden="true" className="hidden sm:block" />
      )}
      <SelectField label="קטגוריה" name="category_id" defaultValue={values.category_id ?? ""} error={errors?.category_id}>
        <option value="">בלי קטגוריה</option>
        {offered.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </SelectField>
      <SelectField label="ספק" name="supplier_kind" value={supplierKind} onChange={(e) => setSupplierKind(e.target.value)} error={errors?.supplier_kind}>
        <option value="name">שם חופשי</option>
        <option value="company">חברה מהמערכת</option>
        <option value="contact">איש קשר מהמערכת</option>
      </SelectField>
      {supplierKind === "company" ? (
        <CompanyPicker orgId={orgId} name="supplier_company_id" label="חברה" initial={choice(values.supplier_company_id, values.supplier_company_id__label)} className="sm:col-span-2" />
      ) : supplierKind === "contact" ? (
        <ContactPicker
          orgId={orgId}
          name="supplier_contact_id"
          label="איש קשר"
          initial={choice(values.supplier_contact_id, values.supplier_contact_id__label)}
          error={errors?.supplier_contact_id}
          className="sm:col-span-2"
        />
      ) : (
        <TextField label="שם הספק" name="supplier_name" maxLength={120} autoComplete="off" defaultValue={values.supplier_name ?? ""} error={errors?.supplier_name} className="sm:col-span-2" />
      )}
      {errors?.supplier_company_id ? <p className="text-sm text-danger sm:col-span-2">{errors.supplier_company_id}</p> : null}
      <SearchPicker
        label="עסקה (רשות)"
        name="deal_id"
        initial={choice(values.deal_id, values.deal_id__label)}
        search={searchDeals}
        placeholder="הקלידו שם עסקה"
        hint="הוצאה שמשויכת לעסקה נספרת ברווחיות שלה."
        className="sm:col-span-2"
      />
      {projectsOn ? (
        <>
          <input type="hidden" name="projects_on" value="1" />
          <SearchPicker
            label="פרויקט (רשות)"
            name="project_id"
            initial={choice(values.project_id, values.project_id__label)}
            search={searchProjects}
            placeholder="הקלידו שם פרויקט"
            hint="הוצאה שמשויכת לפרויקט נספרת בתקציב שלו."
            className="sm:col-span-2"
          />
        </>
      ) : null}
      <TextField label="מספר המסמך של הספק" name="reference" maxLength={60} autoComplete="off" defaultValue={values.reference ?? ""} error={errors?.reference} />
      <TextareaField label="תיאור" name="description" maxLength={500} rows={2} defaultValue={values.description ?? ""} error={errors?.description} className="sm:col-span-2" />
    </div>
  );
}

/** EXP-01: the "new expense" button and its window, with an optional receipt. */
export function NewExpense({ orgId, categories, defaults }: { orgId: string; categories: CategoryOption[]; defaults: Values }) {
  const router = useRouter();
  const fileInputId = useId();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [state, setState] = useState<FormState<{ id: string }>>(null);
  const failure = state && !state.ok ? state : null;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const file = formData.get("receipt");
    formData.delete("receipt");
    setPending(true);
    const created = await createExpenseAction(orgId, null, formData);
    if (created?.ok && created.data && file instanceof File && file.size > 0) {
      const problem = await uploadReceipt(orgId, created.data.id, file);
      if (problem) {
        setPending(false);
        setState({ ok: false, message: `ההוצאה נשמרה, אבל הקבלה לא עלתה: ${problem}` });
        router.refresh();
        return;
      }
    }
    setPending(false);
    if (created?.ok) {
      setOpen(false);
      setState(null);
      router.refresh();
    } else {
      setState(created);
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>הוצאה חדשה</Button>
      <Dialog
        open={open}
        onClose={() => {
          setOpen(false);
          setState(null);
        }}
        title="הוצאה חדשה"
      >
        {open ? (
          <form onSubmit={(e) => void submit(e)} className="space-y-3" noValidate>
            <ExpenseFields orgId={orgId} categories={categories} values={failure?.values ?? defaults} errors={failure?.fieldErrors} />
            <div>
              <label htmlFor={fileInputId} className="mb-1.5 block text-sm font-medium text-ink">
                קבלה (רשות)
              </label>
              <input id={fileInputId} name="receipt" type="file" accept={DOCUMENT_ACCEPT} className="block w-full text-sm" aria-describedby={`${fileInputId}-hint`} />
              <p id={`${fileInputId}-hint`} className="mt-1.5 text-sm text-ink-soft">
                PDF או תמונה, עד 25 MB. הקובץ נספר בנפח האחסון של החבילה.
              </p>
            </div>
            <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
            <div className="flex gap-2">
              <SubmitButton pending={pending}>שמירה</SubmitButton>
              <Button
                variant="ghost"
                onClick={() => {
                  setOpen(false);
                  setState(null);
                }}
              >
                ביטול
              </Button>
            </div>
          </form>
        ) : null}
      </Dialog>
    </>
  );
}

/** Editing, adding a receipt to, or removing one expense, from its row. */
export function ExpenseActions({ orgId, expenseId, label, categories, values }: { orgId: string; expenseId: string; label: string; categories: CategoryOption[]; values: Values }) {
  const router = useRouter();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [state, formAction, pending] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result = await updateExpenseAction(orgId, expenseId, prev, formData);
    if (result?.ok) setOpen(false);
    return result;
  }, null);
  const failure = state && !state.ok ? state : null;

  async function attach(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    setUploadError(await uploadReceipt(orgId, expenseId, file));
    setUploading(false);
    if (inputRef.current) inputRef.current.value = "";
    router.refresh();
  }

  return (
    <span className="flex flex-col items-start gap-1">
      <span className="flex flex-wrap gap-1">
        <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
          עריכה
          <span className="sr-only">: {label}</span>
        </Button>
        <label
          htmlFor={inputId}
          className={`inline-flex min-h-10 cursor-pointer items-center rounded-md px-3 text-sm font-medium text-accent-strong hover:bg-canvas focus-within:outline-2 ${uploading ? "pointer-events-none opacity-60" : ""}`}
        >
          {uploading ? "מעלים…" : "צירוף קבלה"}
          <span className="sr-only">: {label}</span>
          <input ref={inputRef} id={inputId} type="file" accept={DOCUMENT_ACCEPT} disabled={uploading} className="sr-only" onChange={(e) => void attach(e.target.files?.[0])} />
        </label>
        <ConfirmButton title="למחוק את ההוצאה?" description="ההוצאה והקבלות שלה יימחקו." confirmLabel="מחיקה" action={deleteExpenseAction.bind(null, orgId, expenseId)}>
          מחיקה
        </ConfirmButton>
      </span>
      {uploadError ? (
        <span role="alert" className="text-sm text-danger">
          {uploadError}
        </span>
      ) : null}
      <Dialog open={open} onClose={() => setOpen(false)} title="עריכת הוצאה">
        <form action={formAction} className="space-y-3" noValidate>
          <ExpenseFields orgId={orgId} categories={categories} values={failure?.values ?? values} errors={failure?.fieldErrors} />
          <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
          <div className="flex gap-2">
            <SubmitButton pending={pending}>שמירה</SubmitButton>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              ביטול
            </Button>
          </div>
        </form>
      </Dialog>
    </span>
  );
}

/** Removes one receipt. */
export function RemoveReceiptButton({ orgId, fileId, name }: { orgId: string; fileId: string; name: string }) {
  const remove: () => Promise<ActionResult> = removeExpenseReceiptAction.bind(null, orgId, fileId);
  return (
    <ConfirmButton title={`להסיר את הקבלה ${name}?`} description="הקובץ יימחק מההוצאה." confirmLabel="הסרה" action={remove}>
      הסרה
      <span className="sr-only">: {name}</span>
    </ConfirmButton>
  );
}

/** Owners and admins: add, rename, switch off and delete the categories (a managed list). */
export function ExpenseCategories({ orgId, categories, counts }: { orgId: string; categories: CategoryOption[]; counts: Record<string, number> }) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(addExpenseCategoryAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  return (
    <div className="space-y-4">
      <ul className="divide-y divide-line">
        {categories.map((category) => (
          <li key={category.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="text-md text-ink">
              {category.name} <span className="text-sm text-ink-soft">({counts[category.id] ?? 0})</span>
              {!category.isActive ? <span className="ms-2 text-sm text-ink-soft">כבויה</span> : null}
            </span>
            <CategoryActions orgId={orgId} category={category} />
          </li>
        ))}
      </ul>
      <form action={formAction} className="flex flex-wrap items-end gap-2" noValidate>
        <TextField label="קטגוריה חדשה" name="name" maxLength={60} autoComplete="off" defaultValue={failure?.values?.name ?? ""} error={failure?.fieldErrors?.name} />
        <SubmitButton pending={pending} variant="secondary">
          הוספה
        </SubmitButton>
      </form>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <FormNotice message={state?.ok ? state.message : null} />
    </div>
  );
}

function CategoryActions({ orgId, category }: { orgId: string; category: CategoryOption }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [state, formAction, pending] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result = await renameExpenseCategoryAction(orgId, category.id, prev, formData);
    if (result?.ok) setOpen(false);
    return result;
  }, null);
  const failure = state && !state.ok ? state : null;
  const remove: () => Promise<ActionResult> = deleteExpenseCategoryAction.bind(null, orgId, category.id);
  async function toggle() {
    const result = await setExpenseCategoryActiveAction(orgId, category.id, !category.isActive);
    setToggleError(result.ok ? null : result.message);
    router.refresh();
  }
  return (
    <span className="flex flex-wrap items-center gap-1">
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        שינוי שם
        <span className="sr-only">: {category.name}</span>
      </Button>
      <Button variant="ghost" size="sm" onClick={() => void toggle()}>
        {category.isActive ? "כיבוי" : "הפעלה"}
        <span className="sr-only">: {category.name}</span>
      </Button>
      <ConfirmButton title={`למחוק את הקטגוריה ${category.name}?`} description="ההוצאות שבה יישארו, בלי קטגוריה." confirmLabel="מחיקה" action={remove}>
        מחיקה
      </ConfirmButton>
      {toggleError ? (
        <span role="alert" className="text-sm text-danger">
          {toggleError}
        </span>
      ) : null}
      <Dialog open={open} onClose={() => setOpen(false)} title="שינוי שם קטגוריה">
        <form action={formAction} className="space-y-3" noValidate>
          <TextField label="שם" name="name" required maxLength={60} autoComplete="off" defaultValue={failure?.values?.name ?? category.name} error={failure?.fieldErrors?.name} />
          <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
          <div className="flex gap-2">
            <SubmitButton pending={pending}>שמירה</SubmitButton>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              ביטול
            </Button>
          </div>
        </form>
      </Dialog>
    </span>
  );
}
