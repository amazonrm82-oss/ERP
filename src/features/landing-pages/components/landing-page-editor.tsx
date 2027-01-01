"use client";

import { useActionState, useState } from "react";

import { Checkbox, SelectField, TextareaField, TextField } from "@/components/ui/field";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { saveLandingPageAction } from "../actions";
import { MAX_BLOCK_BODY, MAX_BLOCK_TITLE, MAX_BLOCKS, MAX_BUTTON_LABEL, MAX_HEADLINE, MAX_NAME, MAX_SUBHEADLINE, MAX_THANKS } from "../model";
import type { LandingPage } from "../queries";
import { LANDING_TEMPLATES } from "../templates";

type Option = { id: string; name: string };

/**
 * CMP-06: a landing page's texts and settings: the template, the headline and text blocks, the form's button and thank-you
 * line, what shows beside the form, who gets its leads, and whether the page is on. Logo, colour and name come from the
 * business's own details.
 */
export function LandingPageEditor({
  orgId,
  page,
  members,
  teams,
  inPlan,
  source,
}: {
  orgId: string;
  page: LandingPage;
  members: Option[];
  teams: Option[];
  inPlan: boolean;
  source: { phone: string | null };
}) {
  const [state, formAction] = useActionState<FormState, FormData>(saveLandingPageAction.bind(null, orgId, page.id), null);
  const failure = state && !state.ok ? state : null;
  const values = failure?.values;
  const errors = failure?.fieldErrors ?? {};
  const [mode, setMode] = useState(values?.assign_mode ?? page.assignMode);
  const checked = (name: string, current: boolean) => (values ? values[name] === "on" : current);
  const text = (name: string, current: string | null) => values?.[name] ?? current ?? "";

  return (
    <form action={formAction} className="space-y-5" noValidate>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="שם (רק בשבילכם)" name="name" maxLength={MAX_NAME} required defaultValue={text("name", page.name)} error={errors.name} />
        <SelectField label="תבנית" name="template" defaultValue={text("template", page.template)} error={errors.template} hint="התבנית קובעת רק את סידור הדף. הטקסט נשאר.">
          {LANDING_TEMPLATES.map((t) => (
            <option key={t.key} value={t.key}>
              {t.label}: {t.description}
            </option>
          ))}
        </SelectField>
      </div>
      <TextField label="כותרת" name="headline" maxLength={MAX_HEADLINE} required defaultValue={text("headline", page.headline)} error={errors.headline} />
      <TextField label="שורת משנה (לא חובה)" name="subheadline" maxLength={MAX_SUBHEADLINE} defaultValue={text("subheadline", page.subheadline)} error={errors.subheadline} />
      <fieldset className="space-y-4">
        <legend className="mb-1 text-md font-medium">קטעי טקסט</legend>
        <p className="text-sm text-ink-soft">{`עד ${MAX_BLOCKS} קטעים. קטע ריק לא מופיע בדף.`}</p>
        {Array.from({ length: MAX_BLOCKS }, (_, i) => (
          <div key={i} className="space-y-2 rounded-md border border-line p-3">
            <TextField label={`כותרת קטע ${i + 1} (לא חובה)`} name={`block_title_${i}`} maxLength={MAX_BLOCK_TITLE} defaultValue={text(`block_title_${i}`, page.blocks[i]?.title ?? null)} />
            <TextareaField label={`טקסט קטע ${i + 1}`} name={`block_body_${i}`} rows={3} maxLength={MAX_BLOCK_BODY} defaultValue={text(`block_body_${i}`, page.blocks[i]?.body ?? null)} />
          </div>
        ))}
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-md font-medium">מה מופיע בדף</legend>
        <Checkbox name="show_form" label="טופס להשארת פרטים (כל פנייה נכנסת כליד)" defaultChecked={checked("show_form", page.showForm)} />
        <Checkbox name="show_phone" label="טלפון העסק" hint={source.phone ? undefined : "אין טלפון בפרטי העסק."} defaultChecked={checked("show_phone", page.showPhone)} />
        <Checkbox name="show_whatsapp" label="כפתור WhatsApp (לטלפון העסק)" hint={source.phone ? undefined : "אין טלפון בפרטי העסק."} defaultChecked={checked("show_whatsapp", page.showWhatsapp)} />
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="מה כתוב על כפתור השליחה" name="button_label" maxLength={MAX_BUTTON_LABEL} required defaultValue={text("button_label", page.buttonLabel)} error={errors.button_label} />
        <TextField label="שורת תודה אחרי שליחה (לא חובה)" name="thanks_text" maxLength={MAX_THANKS} defaultValue={text("thanks_text", page.thanks)} error={errors.thanks_text} />
      </div>
      <fieldset className="space-y-4 rounded-md border border-line p-3">
        <legend className="px-1 text-sm font-medium">למי הולך ליד מהטופס</legend>
        <div className="space-y-2">
          <label className="flex items-start gap-2.5 text-md">
            <input type="radio" name="assign_mode" value="round_robin" checked={mode === "round_robin"} onChange={() => setMode("round_robin")} className="mt-1 size-4 accent-accent" />
            <span>לפי חלוקת הלידים של העסק</span>
          </label>
          <label className="flex items-start gap-2.5 text-md">
            <input type="radio" name="assign_mode" value="owner" checked={mode === "owner"} onChange={() => setMode("owner")} className="mt-1 size-4 accent-accent" />
            <span>לחבר צוות קבוע</span>
          </label>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label={mode === "round_robin" ? "מי משתתף בחלוקה" : "הצוות של הליד"} name="team_id" defaultValue={text("team_id", page.teamId)} error={errors.team_id}>
            <option value="">{mode === "round_robin" ? "כל המשתמשים בעסק" : "ללא צוות"}</option>
            {teams.map((team) => (
              <option key={team.id} value={team.id}>
                צוות {team.name}
              </option>
            ))}
          </SelectField>
          <SelectField
            label={mode === "round_robin" ? "אם אף אחד לא זמין" : "חבר הצוות"}
            name="owner_id"
            defaultValue={text("owner_id", page.ownerId)}
            error={errors.owner_id}
            hint='בלי אחראי: ההתראה נשלחת לצוות של הליד (בלי צוות: לבעלים ולמנהלי המערכת), והראשון שלוחץ "לקחתי" מקבל אותו.'
          >
            <option value="">ללא אחראי</option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
          </SelectField>
        </div>
      </fieldset>
      <Checkbox
        name="is_active"
        label="הדף פעיל"
        hint={inPlan ? 'כשהדף כבוי, הקישור מציג "הדף לא נמצא".' : "דפי נחיתה אינם כלולים בחבילה הנוכחית, ולכן אי אפשר להפעיל את הדף."}
        defaultChecked={checked("is_active", page.isActive)}
      />
      <SubmitButton>שמירת הדף</SubmitButton>
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
    </form>
  );
}
