import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { CalendarIcon } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/page-header";
import { calendarPath } from "@/features/calendar/range";
import { NewClassForm } from "@/features/classes/components/new-class-form";
import { classPath } from "@/features/classes/paths";
import { listClasses } from "@/features/classes/queries";
import { fillText } from "@/features/classes/schema";
import { listMeetingTypeChoices } from "@/features/meeting-types/queries";
import { formatMeetingWhen } from "@/features/meetings/display";
import { MEETING_STATUS_LABEL } from "@/features/meetings/schema";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { zoneDate } from "@/lib/format";

export const metadata: Metadata = { title: "שיעורים" };

type Props = { params: Promise<{ orgId: string }> };

// PKG-05: classes and group sessions (meetings with a capacity), from yesterday on; a new class for whoever can write
export default async function ClassesPage({ params }: Props) {
  const { orgId } = await params;
  const [context, classes, inPlan, types] = await Promise.all([getOrgContext(orgId), listClasses(orgId), orgHasFeature(orgId, "group_classes"), listMeetingTypeChoices(orgId)]);
  const timeZone = context.org.timeZone;

  return (
    <>
      <PageHeader
        title="שיעורים וסשנים קבוצתיים"
        description="פגישה עם מספר משתתפים מרבי, רשימת משתתפים, רשימת המתנה וסימון נוכחות."
        back={{ href: calendarPath(orgId), label: "ליומן" }}
      />
      <div className="space-y-5">
        {!inPlan ? (
          <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
            שיעורים קבוצתיים אינם כלולים בחבילה של העסק. שיעורים שכבר נוצרו מוצגים כאן.
          </p>
        ) : null}
        {inPlan && context.canWrite ? (
          <NewClassForm orgId={orgId} today={zoneDate(new Date(), timeZone)} types={types.filter((t) => t.isActive).map((t) => ({ id: t.id, name: t.name }))} />
        ) : null}
        {classes.length === 0 ? (
          <EmptyState icon={<CalendarIcon />} title="אין שיעורים קרובים" description={inPlan ? "שיעור שיוצרים כאן מופיע גם ביומן." : undefined} />
        ) : (
          <Card>
            <CardBody>
              <ul className="divide-y divide-line">
                {classes.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                    <div className="min-w-0">
                      <Link href={classPath(orgId, c.id)} className="font-medium text-accent underline underline-offset-4">
                        {c.title}
                      </Link>
                      <p className="text-sm text-ink-soft">
                        <time dateTime={c.startsAt}>{formatMeetingWhen(c.startsAt, c.endsAt, timeZone)}</time>
                        {c.location ? ` · ${c.location}` : ""}
                      </p>
                    </div>
                    <span className="flex flex-wrap gap-1.5">
                      {c.status !== "planned" ? <Badge tone="neutral">{MEETING_STATUS_LABEL[c.status] ?? c.status}</Badge> : null}
                      <Badge tone={c.enrolled >= c.capacity ? "warning" : "accent"}>{fillText(c.enrolled, c.capacity, c.waiting)}</Badge>
                    </span>
                  </li>
                ))}
              </ul>
            </CardBody>
          </Card>
        )}
      </div>
    </>
  );
}
