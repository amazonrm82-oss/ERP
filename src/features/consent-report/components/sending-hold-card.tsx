import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { TextField } from "@/components/ui/field";
import { PlatformForm } from "@/features/platform/components/platform-form";
import { formatDateTime } from "@/lib/format";

import { setSendingHoldAction } from "../actions";
import type { SendingHold } from "../queries";

/**
 * CNS-11: the platform's hold on one business's automatic sending to customers (the admin business page). Staff read
 * it; the platform owner and support change it (owner (950) ב; the function refuses anyone else). The business sees a
 * banner and cannot lift it.
 */
export function SendingHoldCard({ orgId, hold, canChange }: { orgId: string; hold: SendingHold; canChange: boolean }) {
  return (
    <Card aria-labelledby="sending-hold">
      <CardHeader id="sending-hold" title="שליחה ללקוחות" />
      <CardBody className="space-y-3">
        {hold.held ? (
          <p role="status" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
            מושעית{hold.heldAt ? ` מאז ${formatDateTime(hold.heldAt)}` : ""}
            {hold.reason ? `. סיבה: ${hold.reason}` : ""}. הודעות אוטומטיות ללקוחות של העסק לא יוצאות, והעסק לא יכול לחדש אותן.
          </p>
        ) : (
          <p className="text-md">פעילה. העסק שולח ללקוחות לפי ההגדרות שלו.</p>
        )}
        {canChange ? (
          <PlatformForm
            action={setSendingHoldAction.bind(null, orgId, !hold.held)}
            submitLabel={hold.held ? "החזרת השליחה ללקוחות" : "השעיית השליחה ללקוחות"}
          >
            <p className="text-sm text-ink-soft">
              {hold.held
                ? "ההודעות האוטומטיות של העסק יחזרו לצאת. הודעות שחיכו יותר מ-24 שעות בוטלו ולא יישלחו."
                : "לשיעור חריג של הסרות או תלונות. כל ההודעות האוטומטיות ללקוחות נעצרות; הודעה שמחכה יותר מ-24 שעות מבוטלת. הודעות לצוות ממשיכות."}
            </p>
            <TextField label="סיבה (נרשמת ביומן)" name="reason" required maxLength={500} />
          </PlatformForm>
        ) : (
          <p className="text-sm text-ink-soft">את השליחה משעים בעל הפלטפורמה או צוות התמיכה.</p>
        )}
      </CardBody>
    </Card>
  );
}
