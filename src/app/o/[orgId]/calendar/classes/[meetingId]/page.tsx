import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/ui/page-header";
import { ClassRoster } from "@/features/classes/components/class-roster";
import { getDoNotCallKeys } from "@/features/do-not-call/queries";
import { classesPath } from "@/features/classes/paths";
import { getClass, listEnrollments } from "@/features/classes/queries";
import { fillText } from "@/features/classes/schema";
import { formatMeetingWhen } from "@/features/meetings/display";
import { getOrgContext } from "@/features/shell/queries";
import { isUuid } from "@/lib/paths";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "שיעור" };

type Props = { params: Promise<{ orgId: string; meetingId: string }> };

// PKG-05: one class: its roster, the waitlist and attendance. Whoever reads the class sees it; whoever may edit it changes it.
export default async function ClassPage({ params }: Props) {
  const { orgId, meetingId } = await params;
  if (!isUuid(meetingId)) notFound();
  const [context, item] = await Promise.all([getOrgContext(orgId), getClass(orgId, meetingId)]);
  if (!item) notFound();
  const enrollments = await listEnrollments(orgId, meetingId);
  // CNS-12: the participants whose phone is marked "אל תתקשר"
  const doNotCall = [...(await getDoNotCallKeys(orgId, enrollments.filter((e) => e.phone).map((e) => ({ kind: e.kind, id: e.recordId }))))];
  // the meetings' own edit rule decides (public.class_editable, invoker, = meetings_update's rule)
  const supabase = await createClient();
  const probe = context.canWrite ? await supabase.rpc("class_editable", { p_org: orgId, p_meeting: meetingId }) : { data: false, error: null };
  const editable = !probe.error && probe.data === true;
  // read once per request on the server
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  const open = item.status === "planned" && Date.parse(item.endsAt) > now;
  const started = item.status !== "cancelled" && Date.parse(item.startsAt) <= now;

  return (
    <>
      <PageHeader
        title={item.title}
        description={`${formatMeetingWhen(item.startsAt, item.endsAt, context.org.timeZone)} · ${fillText(item.enrolled, item.capacity, item.waiting)}`}
        back={{ href: classesPath(orgId), label: "לשיעורים" }}
      />
      <ClassRoster orgId={orgId} meetingId={meetingId} capacity={item.capacity} enrolledTotal={item.enrolled} waitingTotal={item.waiting} enrollments={enrollments} editable={editable} open={open} started={started} doNotCall={doNotCall} />
      {!started && editable ? <p className="mt-3 text-sm text-ink-soft">סימון נוכחות נפתח כשהשיעור מתחיל.</p> : null}
      <p className="mt-3 text-sm text-ink-soft">
        מדיניות הביטול חלה בשיעור רק כשמשתתף מסומן &quot;לא הגיע&quot;. ביטול השתתפות לא מוריד כניסה ולא יוצר דמי ביטול.
      </p>
    </>
  );
}
