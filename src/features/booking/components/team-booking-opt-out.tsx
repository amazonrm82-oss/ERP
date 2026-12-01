"use client";

import { ActionButton } from "@/components/action-button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";

import { setTeamBookingOptOutAction } from "../actions";

/** CAL-15 (owner (614) ב): a manager's own choice to stay out of team booking pages in this business. */
export function TeamBookingOptOut({ orgId, optedOut, manager }: { orgId: string; optedOut: boolean; manager: boolean }) {
  return (
    <Card aria-labelledby="team-booking-opt-out-title" className="mt-4">
      <CardHeader id="team-booking-opt-out-title" title="השתתפות בדפי קביעת תור של צוותים" />
      <CardBody className="space-y-3 text-md text-ink-soft">
        <p>
          {optedOut
            ? "בחרת לא להיכלל בדפי קביעת תור של צוותים בעסק הזה: לקוחות לא קובעים איתך פגישות דרכם. הבחירה שלך בלבד, ובעסק הזה בלבד."
            : "מנהלים נכללים בדפי קביעת תור של הצוותים שהם בהם, כמו כל איש צוות. אפשר לבחור לא להיכלל. הבחירה שלך בלבד, ובעסק הזה בלבד."}
        </p>
        <p>הבחירה חלה רק כל עוד התפקיד שלך בעסק הוא מנהל.{optedOut && !manager ? " התפקיד שלך עכשיו אינו מנהל, ולכן הבחירה לא חלה, וההשתתפות בדפי הצוות היא כמו של כל איש צוות." : ""}</p>
        {manager || optedOut ? (
          <ActionButton action={setTeamBookingOptOutAction.bind(null, orgId, !optedOut)} pendingText="שומרים…">
            {optedOut ? (manager ? "להיכלל שוב בדפי צוות" : "למחוק את הבחירה הישנה") : "לא לכלול אותי בדפי צוות"}
          </ActionButton>
        ) : null}
      </CardBody>
    </Card>
  );
}
