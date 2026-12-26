import type { Metadata } from "next";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { TextLink } from "@/components/ui/text-link";
import { CancellationPolicyForm } from "@/features/cancellation-policy/components/cancellation-policy-form";
import { POLICY_ACTION_LABELS, policyText } from "@/features/cancellation-policy/policy";
import { getCancellationPolicy } from "@/features/cancellation-policy/queries";
import { bookingPagesPath } from "@/features/booking/paths";
import { isAdminRole } from "@/features/settings/permissions";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatMoney } from "@/lib/format";

export const metadata: Metadata = { title: "מדיניות ביטול" };

type Props = { params: Promise<{ orgId: string }> };

// PKG-04: what a late cancel or a no-show does. Everyone reads; owners and admins change.
export default async function CancellationPolicyPage({ params }: Props) {
  const { orgId } = await params;
  const [{ role, canWrite }, policy, inPlan] = await Promise.all([getOrgContext(orgId), getCancellationPolicy(orgId), orgHasFeature(orgId, "cancellation_policy")]);
  const editable = isAdminRole(role) && canWrite;
  const lines = policyText(policy, formatMoney);

  const rules = (
    <Card aria-labelledby="cancellation-policy-rules-title">
      <CardHeader id="cancellation-policy-rules-title" title="איך זה עובד" />
      <CardBody className="space-y-3 text-sm">
        <p>
          המדיניות פועלת לבד רק כשהלקוח מבטל בעצמו, בקישור האישי שלו לניהול התור, וכשפגישה מסומנת &quot;לא הגיע&quot;. ביטול נחשב מאוחר כשהוא נעשה
          פחות משעות ההתראה לפני תחילת הפגישה.
        </p>
        <p>
          ביטול שעושה מישהו מהעסק לא מוריד כניסה ולא יוצר דמי ביטול. אם הלקוח שילם מקדמה, נוצרת משימה להחזיר אותה. העברת תור לזמן אחר בקישור האישי
          אינה ביטול: המקדמה עוברת עם התור. בשיעור קבוצתי המדיניות פועלת רק כשמשתתף מסומן &quot;לא הגיע&quot;.
        </p>
        <p>
          ירידת כניסה: נלקחת כניסה מהכרטיסייה של איש הקשר שמתאימה לסוג הפגישה, זו שהתוקף שלה נגמר ראשון. אם אין כרטיסייה מתאימה, הפגישה מסומנת ולא יורדת
          כניסה.
        </p>
        <p>
          דמי ביטול: אם הלקוח שילם מקדמה בדף קביעת התור, המקדמה נשארת כדמי ביטול. אחרת נוצרת משימה לאחראי על הפגישה לגבות את הסכום, למשל בקישור תשלום
          מהרשומה. אין חיוב אוטומטי של הלקוח.
        </p>
        <p>
          קישור לתשלום מקדמה שעוד לא שולם נסגר כשהפגישה מבוטלת או מסומנת &quot;לא הגיע&quot;. המקדמה נשארת רק כשהמדיניות היא דמי ביטול. בביטול בזמן,
          ובביטול מאוחר או אי-הגעה כשהמדיניות היא ירידת כניסה או בלי פעולה, נוצרת משימה להחזיר את המקדמה, כך שהלקוח לא מאבד גם כניסה וגם מקדמה. פגישה שחוזרת למצב אחר מחזירה את הכניסה ומבטלת את המשימה. בעלים, מנהלי מערכת
          ומנהלים יכולים לוותר על המדיניות בפגישה מסוימת, עם סיבה.
        </p>
        <p className="text-ink-soft">
          המדיניות מופיעה ללקוח ב<TextLink href={bookingPagesPath(orgId)}>דפי קביעת התור</TextLink> ובקישור האישי שלו לניהול התור.
        </p>
        {inPlan ? null : <p className="text-ink-soft">מדיניות ביטול אינה כלולה בחבילה של העסק, ולכן היא לא פועלת.</p>}
      </CardBody>
    </Card>
  );

  if (editable) {
    return (
      <div className="space-y-5">
        <CancellationPolicyForm orgId={orgId} policy={policy} inPlan={inPlan} />
        {rules}
      </div>
    );
  }
  return (
    <div className="space-y-5">
      <Card aria-labelledby="cancellation-policy-view-title">
        <CardHeader id="cancellation-policy-view-title" title="מדיניות ביטול" />
        <CardBody className="space-y-2 text-md">
          {!policy.enabled || lines.length === 0 ? (
            <p>אין מדיניות ביטול פועלת.</p>
          ) : (
            <>
              {lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
              <p className="text-sm text-ink-soft">
                בביטול מאוחר: {POLICY_ACTION_LABELS[policy.lateCancelAction]}. באי-הגעה: {POLICY_ACTION_LABELS[policy.noShowAction]}.
              </p>
            </>
          )}
          <p className="text-sm text-ink-soft">את המדיניות משנים בעלי העסק ומנהלי המערכת.</p>
        </CardBody>
      </Card>
      {rules}
    </div>
  );
}
