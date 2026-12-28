"use client";

import { useActionState } from "react";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, SelectField, TextareaField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { AUTO_REPLY_DEFAULT_TEXT, AUTO_REPLY_LABEL_MAX, AUTO_REPLY_MENU_MAX, AUTO_REPLY_TEXT_MAX, autoReplyTarget, type AutoReplyOption } from "../auto-reply";
import { saveAutoReplyAction } from "../auto-reply-actions";

type Choice = { id: string; name: string };

/**
 * WA-07 (owner (1025) א): the automatic WhatsApp reply outside the business's working hours, and a short routing menu.
 * Owners and admins edit it; the database judges the text, the menu and the service rule again.
 */
export function AutoReplyCard({
  orgId,
  enabled,
  text,
  menu,
  teams,
  members,
  editable,
}: {
  orgId: string;
  enabled: boolean;
  text: string | null;
  menu: AutoReplyOption[];
  teams: Choice[];
  members: Choice[];
  editable: boolean;
}) {
  const [state, formAction] = useActionState<FormState, FormData>(saveAutoReplyAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const values = failure?.values;
  const checked = values ? values.enabled === "on" : enabled;

  return (
    <form action={formAction} noValidate>
      <Card aria-labelledby="wa-auto-reply-title">
        <CardHeader id="wa-auto-reply-title" title="תשובה אוטומטית מחוץ לשעות העבודה" />
        <CardBody className="space-y-4">
          <p className="text-md text-ink-soft">
            לקוח שכותב ב-WhatsApp מחוץ לשעות העבודה של העסק (לפי הגדרות היומן: ימי מנוחה, חגים ושעות פעילות) מקבל תשובה אחת מהמספר
            המחובר, לכל היותר פעם ביום לכל שיחה. התשובה נשלחת כטקסט חופשי בתוך 24 השעות שבהן WhatsApp מרשה לענות, ונגבית מארנק ה-WhatsApp
            כמו כל הודעה שעונה ללקוח.
          </p>
          <fieldset disabled={!editable} className="space-y-4">
            <Checkbox name="enabled" label="לשלוח תשובה אוטומטית מחוץ לשעות העבודה" defaultChecked={checked} />
            <TextareaField
              name="text"
              label="נוסח התשובה"
              hint={`עד ${AUTO_REPLY_TEXT_MAX.toLocaleString("he-IL")} תווים יחד עם התפריט, בלי קישורים לאתרים אחרים. ריק = הנוסח המוצע (טיוטה): "${AUTO_REPLY_DEFAULT_TEXT}"`}
              defaultValue={values ? values.text : (text ?? "")}
              maxLength={AUTO_REPLY_TEXT_MAX}
              rows={3}
            />
            <div className="space-y-3">
              <p className="text-md font-medium text-ink">תפריט ניתוב (רשות)</p>
              <p className="text-sm text-ink-soft">
                עד {AUTO_REPLY_MENU_MAX} אפשרויות שמופיעות בסוף התשובה עם מספר. לקוח שעונה רק במספר בתוך 24 שעות משויך פעם אחת: איש צוות הופך
                לאחראי על השיחה, וצוות נרשם על הרשומה. תשובה אחרת נשארת הודעה רגילה.
              </p>
              {Array.from({ length: AUTO_REPLY_MENU_MAX }, (_, n) => {
                const option = menu[n];
                return (
                  <div key={n} className="grid gap-2 sm:grid-cols-2">
                    <TextField
                      name={`option_label_${n}`}
                      label={`אפשרות ${n + 1}`}
                      defaultValue={values ? values[`option_label_${n}`] : (option?.label ?? "")}
                      maxLength={AUTO_REPLY_LABEL_MAX}
                    />
                    <SelectField
                      name={`option_target_${n}`}
                      label={`מי מקבל את אפשרות ${n + 1}`}
                      defaultValue={values ? values[`option_target_${n}`] : option ? autoReplyTarget(option) : ""}
                    >
                      <option value="">ללא</option>
                      {teams.length > 0 ? (
                        <optgroup label="צוותים">
                          {teams.map((team) => (
                            <option key={team.id} value={`team:${team.id}`}>
                              {team.name}
                            </option>
                          ))}
                        </optgroup>
                      ) : null}
                      <optgroup label="אנשי צוות">
                        {members.map((member) => (
                          <option key={member.id} value={`user:${member.id}`}>
                            {member.name}
                          </option>
                        ))}
                      </optgroup>
                    </SelectField>
                  </div>
                );
              })}
            </div>
            <FormError message={failure?.message} />
            <FormNotice message={state?.ok ? state.message : null} />
            {editable ? <SubmitButton>שמירה</SubmitButton> : null}
          </fieldset>
        </CardBody>
      </Card>
    </form>
  );
}
