"use client";

import { BranchField } from "@/features/branches/components/branch-field";
import type { BranchOption } from "@/features/branches/model";
import { useActionState, useCallback, useEffect, useId, useState } from "react";

import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { FormError } from "@/components/ui/feedback";
import { Checkbox, Input, Label, SelectField, TextareaField, TextField } from "@/components/ui/field";
import { PencilIcon, PlusIcon } from "@/components/ui/icons";
import { SubmitButton } from "@/components/ui/submit-button";
import { FormGuard } from "@/components/ui/unsaved-changes";
import type { FormState } from "@/lib/action-result";

import { addBookingPageAction, deleteBookingPageAction, updateBookingPageAction } from "../actions";
import type { BookingPageItem } from "../queries";
import {
  BOOKING_INTRO_MAX,
  DEPOSIT_CANCEL_HOURS_DEFAULT,
  DEPOSIT_CANCEL_HOURS_MAX,
  DEPOSIT_CANCEL_HOURS_MIN,
  BOOKING_QUESTION_MAX,
  BOOKING_QUESTIONS_MAX,
  BOOKING_TITLE_MAX,
  DEFAULT_MAX_DAYS_AHEAD,
  DEFAULT_MIN_NOTICE,
  DEFAULT_SLOT_STEP,
  MAX_DAYS_AHEAD_MAX,
  MAX_DAYS_AHEAD_MIN,
  MIN_NOTICE_OPTIONS,
  minNoticeText,
  SLOT_STEP_OPTIONS,
  CANCEL_NOTICE_OPTIONS,
  DEFAULT_CANCEL_NOTICE,
  TEAM_PAGE_MAX_REPS,
} from "../schema";

export type BookingOption = { id: string; name: string };

type Shared = {
  orgId: string;
  // active meeting types (a page's own hidden type is added to its own form)
  types: BookingOption[];
  sources: BookingOption[];
  // owners and admins pick the rep; null = everyone else, whose pages are their own
  reps: BookingOption[] | null;
  // the public link's start, e.g. https://app.example/f/book/
  linkBase: string;
  // BRN-02: the business's branches when the field is shown
  branches?: BranchOption[];
  // CAL-15: the teams the user may make a team page for; null = no team pages (plan or role)
  teams?: BookingOption[] | null;
  // CAL-15 review: a non-admin sees only their own opt-out row, so a team page's rep count and warnings are approximate
  approximateReps?: boolean;
  // CAL-16: the business holds the waitlist key / the deposit keys (a page that already has one shows its field anyway)
  waitlistAvailable?: boolean;
  depositAvailable?: boolean;
};

/** CAL-10: the booking pages the user may see, each with its link. */
export function BookingPageList({
  pages,
  noHours,
  editable,
  readOnlyIds = [],
  ...shared
}: Shared & { pages: BookingPageItem[]; noHours: string[]; editable: boolean; readOnlyIds?: string[] }) {
  return (
    <ul className="divide-y divide-line">
      {pages.map((page) => (
        <BookingPageRow key={page.id} page={page} noHours={noHours.includes(page.id)} editable={editable && !readOnlyIds.includes(page.id)} {...shared} />
      ))}
    </ul>
  );
}

function BookingPageRow({ page, noHours, editable, ...shared }: Shared & { page: BookingPageItem; noHours: boolean; editable: boolean }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const url = `${shared.linkBase}${page.token}`;
  const details = [page.meetingTypeName ?? "בלי סוג פגישה", `קביעה ${minNoticeText(page.minNoticeMinutes)}`, `עד ${page.maxDaysAhead} ימים קדימה`];

  return (
    <li className="space-y-2 px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 break-words font-medium">{page.title}</span>
        {page.isActive ? <Badge tone="success">פעיל</Badge> : <Badge tone="neutral">כבוי</Badge>}
      </div>
      <p className="text-sm text-ink-soft">
        {page.teamId ? (
          <>
            צוות <bdi>{page.teamName}</bdi> (סבב בין {shared.approximateReps ? "כ-" : ""}
            {page.teamRepIds.length} הנציגים הפנויים)
          </>
        ) : (
          <>
            עם <bdi>{page.repName}</bdi>
          </>
        )}{" "}
        · {details.join(" · ")}
      </p>
      {page.teamId && shared.approximateReps ? (
        <p className="text-sm text-ink-soft">מספר הנציגים משוער: ייתכן שחלק מהמנהלים הוציאו את עצמם מדפי צוות.</p>
      ) : null}
      {page.isActive && !page.meetingTypeUsable ? (
        <p role="status" className="text-sm text-warning">
          סוג הפגישה של הדף נמחק או הוסתר, ולכן הדף לא נפתח. בחרו סוג אחר בעריכה.
        </p>
      ) : null}
      {noHours && page.teamId ? (
        <p role="status" className="text-sm text-warning">
          {page.teamRepIds.length === 0
            ? "אין בצוות נציגים פעילים, ולכן הדף לא מתפרסם."
            : page.isActive
              ? "לאף נציג בצוות אין שעות עבודה, וגם לא לעסק, ולכן הדף לא מתפרסם: מי שנכנס לקישור רואה שהדף לא נמצא."
              : "לאף נציג בצוות אין שעות עבודה, וגם לא לעסק, ולכן אי אפשר להפעיל את הדף."}{" "}
          אפשר להגדיר שעות בהגדרות &gt; שעות וימי מנוחה, או בחשבון של כל נציג.
          {shared.approximateReps ? " ההערכה לא מדויקת: ייתכן שחלק מהמנהלים הוציאו את עצמם מדפי צוות." : null}
        </p>
      ) : noHours ? (
        <p role="status" className="text-sm text-warning">
          {page.isActive
            ? "אין שעות עבודה לנציג או לעסק, ולכן הדף לא מתפרסם: מי שנכנס לקישור רואה שהדף לא נמצא."
            : "אין שעות עבודה לנציג או לעסק, ולכן אי אפשר להפעיל את הדף."}{" "}
          אפשר להגדיר אותן בהגדרות &gt; שעות וימי מנוחה, או בחשבון של הנציג.
        </p>
      ) : null}
      <BookingLink url={url} title={page.title} />
      {editable ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
            <PencilIcon className="size-4" />
            עריכה
            <span className="sr-only">: {page.title}</span>
          </Button>
          <ActionButton
            action={deleteBookingPageAction.bind(null, shared.orgId, page.id)}
            pendingText="מוחקים…"
            variant="danger-ghost"
            srLabel={page.title}
            confirm={`למחוק את הדף "${page.title}"? הקישור יפסיק לעבוד. פגישות שכבר נקבעו דרכו נשארות.`}
          >
            מחיקה
          </ActionButton>
        </div>
      ) : null}
      <Dialog open={open} onClose={close} title="עריכת דף קביעת תור" description={page.title} variant="sheet">
        {open ? <BookingPageForm {...shared} page={page} onDone={close} /> : null}
      </Dialog>
    </li>
  );
}

/** The page's public link: copy, send in WhatsApp, open. */
function BookingLink({ url, title }: { url: string; title: string }) {
  const [copied, setCopied] = useState(false);
  const id = useId();
  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="sr-only">
        הקישור לדף: {title}
      </Label>
      <Input id={id} value={url} readOnly dir="ltr" className="font-mono text-sm" onFocus={(event) => event.currentTarget.select()} />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              setCopied(true);
            } catch {
              // clipboard blocked: the link is selectable in the field
              setCopied(false);
            }
          }}
        >
          {copied ? "הקישור הועתק" : "העתקת הקישור"}
          <span className="sr-only">: {title}</span>
        </Button>
        <a href={`https://wa.me/?text=${encodeURIComponent(`${title}\n${url}`)}`} target="_blank" rel="noopener noreferrer" className={buttonClasses("secondary", "sm")}>
          שליחה ב-WhatsApp
          <span className="sr-only">: {title}</span>
          <span className="sr-only"> (נפתח בחלון חדש)</span>
        </a>
        <a href={url} target="_blank" rel="noopener" className={buttonClasses("secondary", "sm")}>
          פתיחת הדף
          <span className="sr-only">: {title}</span>
          <span className="sr-only"> (נפתח בחלון חדש)</span>
        </a>
      </div>
    </div>
  );
}

/** "דף חדש": the same form, empty, in a window. */
export function AddBookingPageButton(shared: Shared) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <PlusIcon className="size-4" />
        דף קביעת תור חדש
      </Button>
      <Dialog open={open} onClose={close} title="דף קביעת תור חדש" variant="sheet">
        {open ? <BookingPageForm {...shared} page={null} onDone={close} /> : null}
      </Dialog>
    </>
  );
}

function BookingPageForm({ orgId, types, sources, reps, branches, teams, page, onDone, waitlistAvailable, depositAvailable }: Shared & { page: BookingPageItem | null; onDone: () => void }) {
  const action = page ? updateBookingPageAction.bind(null, orgId, page.id) : addBookingPageAction.bind(null, orgId);
  const [state, formAction] = useActionState<FormState, FormData>(action, null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const values = failure?.values;
  // the page's own type stays offered while hidden, marked
  const typeOptions =
    page?.meetingTypeId && !types.some((t) => t.id === page.meetingTypeId)
      ? [...types, { id: page.meetingTypeId, name: `${page.meetingTypeName ?? "סוג"} (מוסתר)` }]
      : types;
  // the page's own rep stays offered while no longer in the list (suspended, or out of a manager's teams)
  const pageRep = page?.userId ?? null;
  const repOptions = reps && pageRep && !reps.some((r) => r.id === pageRep) ? [...reps, { id: pageRep, name: page?.repName ?? "" }] : reps;
  // CAL-15: a new page may be a team's; an existing page keeps its kind
  const [teamId, setTeamId] = useState<string>(values?.team_id ?? "");
  const teamOptions = !page && teams && teams.length > 0 ? teams : null;
  const initialQuestions = page?.questions ?? [];
  const [rows, setRows] = useState(Math.min(BOOKING_QUESTIONS_MAX, Math.max(1, initialQuestions.length)));

  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormGuard state={state} />
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <TextField
        label="כותרת הדף"
        name="title"
        required
        maxLength={BOOKING_TITLE_MAX}
        autoComplete="off"
        placeholder="למשל: קביעת פגישת ייעוץ"
        defaultValue={values?.title ?? page?.title ?? ""}
        error={errors.title}
      />
      <TextareaField
        label="הסבר קצר (לא חובה)"
        name="intro"
        rows={2}
        maxLength={BOOKING_INTRO_MAX}
        defaultValue={values?.intro ?? page?.intro ?? ""}
        error={errors.intro}
      />
      <SelectField
        label="סוג הפגישה"
        name="meeting_type_id"
        required
        hint="המשך, המיקום והמרווח לפני ואחרי באים מהסוג."
        defaultValue={values?.meeting_type_id ?? page?.meetingTypeId ?? ""}
        error={errors.meeting_type_id}
      >
        <option value="">בחירת סוג</option>
        {typeOptions.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </SelectField>
      {page?.teamId ? (
        <p className="text-sm text-ink-soft">
          דף של הצוות <bdi>{page.teamName}</bdi>: הלקוח רואה את הזמנים הפנויים של כל הנציגים בצוות, וכל פגישה עוברת לנציג פנוי לפי התור.
        </p>
      ) : null}
      {teamOptions ? (
        <SelectField
          label="דף לצוות (לא חובה)"
          name="team_id"
          hint={`הלקוח רואה את הזמנים הפנויים של הנציגים בצוות, וכל פגישה עוברת לנציג הפנוי שהתור שלו הגיע. נכללים כל אנשי הצוות ותתי־הצוותים שלו שאינם צופים, גם מנהלים, חוץ ממנהל שבחר לא להיכלל בדפי צוות. עד ${TEAM_PAGE_MAX_REPS} נציגים. אחרי היצירה אי אפשר להחליף צוות.`}
          value={teamId}
          onChange={(event) => setTeamId(event.currentTarget.value)}
          error={errors.team_id}
        >
          <option value="">לא, דף של נציג אחד</option>
          {teamOptions.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </SelectField>
      ) : null}
      {repOptions && !page?.teamId && teamId === "" ? (
        <SelectField label="עם מי נקבעת הפגישה" name="user_id" defaultValue={values?.user_id ?? page?.userId ?? ""} error={errors.user_id}>
          <option value="">איתי</option>
          {repOptions.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </SelectField>
      ) : null}
      <SelectField
        label="מקור ליד חדש (לא חובה)"
        name="source_id"
        hint="מי שקובע ואינו מוכר נרשם כליד עם המקור הזה. בלי בחירה: המקור דף קביעת תור."
        defaultValue={values?.source_id ?? page?.sourceId ?? ""}
        error={errors.source_id}
      >
        <option value="">דף קביעת תור (ברירת מחדל)</option>
        {sources.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </SelectField>
      <div className="grid gap-4 sm:grid-cols-3">
        <SelectField
          label="אפשר לקבוע"
          name="min_notice_minutes"
          defaultValue={values?.min_notice_minutes ?? String(page?.minNoticeMinutes ?? DEFAULT_MIN_NOTICE)}
          error={errors.min_notice_minutes}
        >
          {MIN_NOTICE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </SelectField>
        <TextField
          label="עד כמה ימים קדימה"
          name="max_days_ahead"
          type="number"
          inputMode="numeric"
          required
          min={MAX_DAYS_AHEAD_MIN}
          max={MAX_DAYS_AHEAD_MAX}
          defaultValue={values?.max_days_ahead ?? String(page?.maxDaysAhead ?? DEFAULT_MAX_DAYS_AHEAD)}
          error={errors.max_days_ahead}
        />
        <SelectField
          label="זמני התחלה"
          name="slot_step_minutes"
          defaultValue={values?.slot_step_minutes ?? String(page?.slotStepMinutes ?? DEFAULT_SLOT_STEP)}
          error={errors.slot_step_minutes}
        >
          {SLOT_STEP_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </SelectField>
      </div>
      {branches ? (
        <BranchField
          options={branches}
          value={values?.branch_id ?? page?.branchId ?? ""}
          error={errors.branch_id}
          hint="פגישה שנקבעת בדף מקבלת את הסניף הזה, וגם ליד חדש שנוצר ממנה."
        />
      ) : null}
      <SelectField
        label="ביטול או שינוי בקישור האישי"
        name="cancel_notice_hours"
        hint="מי שקבע מקבל קישור אישי לביטול או לשינוי. אחרי המועד הזה הדף מבקש להתקשר לעסק."
        defaultValue={values?.cancel_notice_hours ?? String(page?.cancelNoticeHours ?? DEFAULT_CANCEL_NOTICE)}
        error={errors.cancel_notice_hours}
      >
        {CANCEL_NOTICE_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </SelectField>
      {waitlistAvailable || page?.waitlistEnabled ? (
        // CAL-16: who finds no time may ask to wait for a day; a freed time tells the page's rep
        <>
          <input type="hidden" name="waitlist_shown" value="1" />
          <Checkbox
            name="waitlist_enabled"
            label="רשימת המתנה"
            hint="מי שלא מצא זמן מתאים משאיר שם וטלפון ליום שהוא רוצה. כשפגישה מהדף מתבטלת ביום כזה, הנציג מקבל הודעה."
            defaultChecked={values ? values.waitlist_enabled === "on" : (page?.waitlistEnabled ?? false)}
          />
        </>
      ) : null}
      {depositAvailable || page?.depositAgorot != null ? (
        // CAL-16: a deposit paid through a payment link on the personal page
        <>
          <input type="hidden" name="deposit_shown" value="1" />
          <TextField
            label="מקדמה בש״ח (לא חובה)"
            name="deposit"
            inputMode="decimal"
            dir="ltr"
            autoComplete="off"
            hint="כולל מע״מ. מי שקובע מקבל קישור לתשלום בקישור האישי שלו. ריק = בלי מקדמה."
            defaultValue={values?.deposit ?? (page?.depositAgorot != null ? String(page.depositAgorot / 100) : "")}
            error={errors.deposit}
          />
          {/* owner (960) ב: an unpaid deposit cancels the booking after these hours; the customer is told an hour before */}
          <TextField
            label="ביטול תור אם המקדמה לא שולמה, אחרי (שעות)"
            name="deposit_cancel_hours"
            type="number"
            inputMode="numeric"
            min={DEPOSIT_CANCEL_HOURS_MIN}
            max={DEPOSIT_CANCEL_HOURS_MAX}
            step={1}
            dir="ltr"
            className="max-w-40"
            hint={`בין ${DEPOSIT_CANCEL_HOURS_MIN} ל-${DEPOSIT_CANCEL_HOURS_MAX} שעות מרגע קביעת התור. שעה לפני הביטול הלקוח מקבל תזכורת עם הקישור לתשלום, והתור מבוטל רק אחרי שהתזכורת נשלחה. בלי ערוץ שליחה פעיל (אימייל או SMS) התור לא מבוטל אוטומטית.`}
            defaultValue={values?.deposit_cancel_hours ?? String(page?.depositCancelHours ?? DEPOSIT_CANCEL_HOURS_DEFAULT)}
            error={errors.deposit_cancel_hours}
          />
        </>
      ) : null}
      <fieldset className="space-y-3">
        <legend className="mb-1.5 text-sm font-medium">שאלות מקדימות (לא חובה)</legend>
        <p className="text-sm text-ink-soft">מי שקובע עונה עליהן, והתשובות נשמרות בתיאור הפגישה.</p>
        {Array.from({ length: rows }, (_, n) => {
          const question = initialQuestions[n];
          return (
            <div key={n} className="space-y-1.5 rounded-md border border-line p-3">
              {question ? <input type="hidden" name={`question_id_${n}`} value={question.id} /> : null}
              <TextField
                label={`שאלה ${n + 1}`}
                name={`question_${n}`}
                maxLength={BOOKING_QUESTION_MAX}
                autoComplete="off"
                defaultValue={values?.[`question_${n}`] ?? question?.label ?? ""}
              />
              <Checkbox
                name={`question_required_${n}`}
                label="חובה לענות"
                defaultChecked={values ? values[`question_required_${n}`] === "on" : (question?.required ?? false)}
              />
            </div>
          );
        })}
        {rows < BOOKING_QUESTIONS_MAX ? (
          <Button size="sm" variant="ghost" onClick={() => setRows((r) => Math.min(BOOKING_QUESTIONS_MAX, r + 1))}>
            <PlusIcon className="size-4" />
            עוד שאלה
          </Button>
        ) : null}
      </fieldset>
      <Checkbox
        name="is_active"
        label="הדף פעיל"
        hint="דף כבוי מציג למי שנכנס לקישור שהוא לא נמצא."
        defaultChecked={values ? values.is_active === "on" : (page?.isActive ?? true)}
      />
      <div className="flex flex-wrap gap-2">
        <SubmitButton pendingText="שומרים…">{page ? "שמירה" : "יצירת הדף"}</SubmitButton>
        <Button variant="ghost" onClick={onDone}>
          ביטול
        </Button>
      </div>
    </form>
  );
}
