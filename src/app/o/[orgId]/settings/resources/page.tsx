import type { Metadata } from "next";

import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { CalendarIcon } from "@/components/ui/icons";
import { deleteCalendarResourceAction, setCalendarResourceActiveAction } from "@/features/calendar-resources/actions";
import { ResourceForm } from "@/features/calendar-resources/components/resource-form";
import { RESOURCE_KIND_LABELS, RESOURCES_MAX } from "@/features/calendar-resources/model";
import { listCalendarResources } from "@/features/calendar-resources/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";

export const metadata: Metadata = { title: "חדרים וציוד" };

type Props = { params: Promise<{ orgId: string }> };

/**
 * CAL-17: the business's rooms and equipment that a meeting books. Every member reads the list; owners and admins of a
 * writable business whose plan holds `calendar_resources` add and change them; without the key they may still switch one
 * off and remove it. The list starts empty (rooms and equipment differ from business to business).
 */
export default async function CalendarResourcesPage({ params }: Props) {
  const { orgId } = await params;
  const [context, resources, inPlan] = await Promise.all([getOrgContext(orgId), listCalendarResources(orgId), orgHasFeature(orgId, "calendar_resources")]);
  const admin = isAdminRole(context.role);
  const manageable = admin && context.canWrite;
  const editable = manageable && inPlan;

  return (
    <div className="space-y-5">
      <Card aria-labelledby="resources-title">
        <CardHeader id="resources-title" title="חדרים וציוד" />
        <CardBody className="space-y-2 text-md text-ink-soft">
          <p>חדר טיפולים, חדר ישיבות, מקרן או מכשיר שיש רק אחד ממנו: מוסיפים אותם כאן, ובטופס הפגישה בוחרים מה הפגישה צריכה.</p>
          <p>חדר או ציוד משוריינים לפגישה אחת בכל זמן, כולל המרווח לפני ואחרי. פגישה שבוטלה משחררת אותם.</p>
          {!inPlan ? <p className="text-ink">שריון חדרים וציוד אינו כלול בחבילה הנוכחית. מה שכבר נשמר נשאר, ואפשר רק לכבות ולמחוק.</p> : null}
        </CardBody>
      </Card>

      {resources.length === 0 ? (
        <Card>
          <EmptyState compact icon={<CalendarIcon />} title="עוד אין חדרים וציוד" description="בלי משאבים הפגישות נקבעות כמו היום." />
        </Card>
      ) : (
        <Card aria-labelledby="resources-list">
          <CardHeader id="resources-list" title="המשאבים של העסק" />
          <ol className="divide-y divide-line border-t border-line">
            {resources.map((resource) => (
              <li key={`${resource.id}-${resource.isActive}`} className="space-y-2 px-4 py-3 sm:px-5">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="break-words text-md font-medium text-ink">{resource.name}</p>
                  <Badge>{RESOURCE_KIND_LABELS[resource.kind]}</Badge>
                  {resource.isActive ? null : <Badge>כבוי</Badge>}
                </div>
                {manageable ? (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    {resource.isActive || inPlan ? (
                      <ActionButton
                        action={setCalendarResourceActiveAction.bind(null, orgId, resource.id, !resource.isActive)}
                        pendingText="מעדכנים…"
                        variant="ghost"
                        srLabel={resource.name}
                      >
                        {resource.isActive ? "כיבוי" : "הפעלה"}
                      </ActionButton>
                    ) : null}
                    <ActionButton
                      action={deleteCalendarResourceAction.bind(null, orgId, resource.id)}
                      pendingText="מוחקים…"
                      variant="danger-ghost"
                      srLabel={resource.name}
                      confirm="למחוק את המשאב? הפגישות שהוא משוריין להן יישארו בלעדיו. אפשר במקום זה לכבות אותו."
                    >
                      מחיקה
                    </ActionButton>
                  </div>
                ) : null}
                {editable ? (
                  <details className="rounded-md border border-line">
                    <summary className="cursor-pointer px-3 py-2 text-sm text-accent-strong">עריכה</summary>
                    <div className="border-t border-line p-3">
                      <ResourceForm orgId={orgId} resource={resource} />
                    </div>
                  </details>
                ) : null}
              </li>
            ))}
          </ol>
        </Card>
      )}

      {editable && resources.length < RESOURCES_MAX ? (
        <Card aria-labelledby="resources-new">
          <CardHeader id="resources-new" title="משאב חדש" />
          <CardBody>
            <ResourceForm orgId={orgId} />
          </CardBody>
        </Card>
      ) : null}

      {!editable ? (
        <Card>
          <CardBody>
            <p className="text-sm text-ink-soft">
              {!admin ? "רק בעלים ומנהלי מערכת יכולים לשנות את החדרים והציוד." : !context.canWrite ? "העסק במצב קריאה בלבד, ולכן אי אפשר לשנות כרגע." : "כדי להוסיף חדרים וציוד צריך חבילה שכוללת אותם."}
            </p>
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
