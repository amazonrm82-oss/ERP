import type { Metadata } from "next";

import { getBranchPicker } from "@/features/branches/queries";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { CalendarIcon } from "@/components/ui/icons";
import { AddBookingPageButton, BookingPageList } from "@/features/booking/components/booking-pages-editor";
import { publicBookingPath } from "@/features/booking/paths";
import { TEAM_PAGE_MAX_REPS } from "@/features/booking/schema";
import { bookingPageTeams, listBookingPages, listWaitlistEntries, managedBookingReps, myTeamBookingOptOut, repHasHours } from "@/features/booking/queries";
import { BookingWaitlist } from "@/features/booking/components/booking-waitlist";
import { getDoNotCallKeys } from "@/features/do-not-call/queries";
import { TeamBookingOptOut } from "@/features/booking/components/team-booking-opt-out";
import { getLeadLookups } from "@/features/leads/queries";
import { listMeetingTypeChoices } from "@/features/meeting-types/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { listMembers, orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { siteOrigin } from "@/lib/site-origin";

export const metadata: Metadata = { title: "דפי קביעת תור" };

type Props = { params: Promise<{ orgId: string }> };

/** CAL-10: public pages where customers book a meeting at a free time. Each person their own; owners and admins all; a team manager their people's. */
export default async function BookingPagesPage({ params }: Props) {
  const { orgId } = await params;
  const { role, canWrite, user, org } = await getOrgContext(orgId);
  const admin = isAdminRole(role);
  const manager = role === "manager";
  const [pages, types, lookups, members, origin, allowed, branchPicker, teamPages] = await Promise.all([
    listBookingPages(orgId),
    listMeetingTypeChoices(orgId),
    getLeadLookups(orgId),
    admin || manager ? listMembers(orgId) : Promise.resolve([]),
    siteOrigin(),
    orgHasFeature(orgId, "booking_page"),
    // BRN-02: a page per branch
    getBranchPicker(orgId),
    // CAL-15: team pages (plan key booking_team_pages)
    orgHasFeature(orgId, "booking_team_pages"),
  ]);
  // CAL-16: the waitlist key, and the deposit's three keys
  const [waitlistKey, depositKey, paymentsKey, linksKey] = await Promise.all([
    orgHasFeature(orgId, "booking_waitlist"),
    orgHasFeature(orgId, "booking_deposits"),
    orgHasFeature(orgId, "payments"),
    orgHasFeature(orgId, "payment_links"),
  ]);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: org.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const waitlist = waitlistKey || pages.some((p) => p.waitlistEnabled) ? await listWaitlistEntries(orgId, today, new Map(pages.map((p) => [p.id, p.title]))) : [];
  // CNS-12: the waiting people whose phone is marked "אל תתקשר"
  const waitlistDoNotCall = [...(await getDoNotCallKeys(orgId, waitlist.filter((e) => e.phone).map((e) => ({ kind: e.kind, id: e.recordId }))))];
  const managed = manager ? await managedBookingReps(orgId, user.id) : null;
  const managedTeamList = admin || manager ? await bookingPageTeams(orgId, user.id, admin) : [];
  const teams = teamPages ? managedTeamList : [];
  // owner (613) ב: a team page's reps read it; only owners, admins and the team's manager change it
  const managedTeamIds = new Set(managedTeamList.map((t) => t.id));
  const readOnlyIds = admin ? [] : pages.filter((p) => p.teamId !== null && !managedTeamIds.has(p.teamId)).map((p) => p.id);
  // owner (614) ב: every manager may take themselves out of team pages (per business)
  // a person whose role changed still sees (and may remove) an old choice (review of c66cff3c)
  const optedOut = await myTeamBookingOptOut(orgId, user.id);
  const hours = await repHasHours(orgId, [...new Set(pages.flatMap((p) => (p.userId ? [p.userId] : p.teamRepIds)))]);
  // a page offers no times: its rep, or every rep of its team, without hours while the business has none; a team without reps
  const noHours = pages
    .filter((p) => (p.teamId ? p.teamRepIds.length === 0 || (!hours.business && !p.teamRepIds.some((id) => hours.people.has(id))) : !hours.business && !hours.people.has(p.userId ?? "")))
    .map((p) => p.id);
  const shared = {
    orgId,
    types: types.filter((t) => t.isActive).map((t) => ({ id: t.id, name: t.name })),
    sources: lookups.sources.filter((s) => s.isActive).map((s) => ({ id: s.id, name: s.name })),
    reps: admin
      ? members.filter((m) => m.status === "active" && m.role !== "viewer").map((m) => ({ id: m.userId, name: m.name }))
      : managed && managed.size > 0
        ? members.filter((m) => m.status === "active" && m.role === "member" && managed.has(m.userId)).map((m) => ({ id: m.userId, name: m.name }))
        : null,
    linkBase: `${origin}${publicBookingPath("")}`,
    branches: branchPicker.pick ? branchPicker.options : undefined,
    teams: teams.length > 0 ? teams : null,
    approximateReps: !admin,
    waitlistAvailable: waitlistKey,
    depositAvailable: depositKey && paymentsKey && linksKey,
  };

  return (
    <>
    <Card aria-labelledby="booking-pages-title">
      <CardHeader id="booking-pages-title" title="דפי קביעת תור" />
      <CardBody className="space-y-2 pb-0 text-md text-ink-soft">
        <p>
          דף עם קישור שאפשר לשלוח ללקוחות: הם רואים זמנים פנויים לפי שעות העבודה והיומן, בוחרים זמן, ממלאים שם וטלפון, והפגישה נכנסת ליומן. מי
          שהטלפון שלו כבר במערכת מקושר לרשומה הקיימת; אחרים נרשמים כליד חדש.
        </p>
        <p>כל אחד מנהל את הדפים שלו, מנהל צוות גם את הדפים של אנשי הצוותים שלו, ובעלים ומנהלי מערכת רואים ומנהלים את כולם.</p>
        {teamPages && (admin || manager) ? (
          <p>
            דף לצוות מציג את הזמנים הפנויים של הנציגים בצוות, וכל פגישה עוברת לנציג פנוי לפי תור. את דפי הצוות מנהלים בעלים, מנהלי מערכת ומנהל הצוות. בדף צוות נספרים כל אנשי הצוות ותתי־הצוותים שלו שאינם צופים, גם מנהלים, ועד {TEAM_PAGE_MAX_REPS} נציגים, הראשונים לפי סדר קבוע. מנהל יכול לבחור למטה שלא ייכלל בדפי צוות.
          </p>
        ) : null}
      </CardBody>
      {!allowed ? (
        <CardBody className="mt-3 border-t border-line">
          <p className="text-md text-ink-soft">דפי קביעת תור אינם כלולים בחבילה הנוכחית.</p>
        </CardBody>
      ) : pages.length > 0 ? (
        <div className="mt-3 border-t border-line">
          <BookingPageList {...shared} pages={pages} noHours={noHours} editable={canWrite} readOnlyIds={readOnlyIds} />
        </div>
      ) : (
        <EmptyState
          compact
          icon={<CalendarIcon />}
          title="עוד אין דפי קביעת תור"
          description={
            canWrite
              ? "יוצרים דף, שולחים את הקישור ללקוחות, והם קובעים פגישה בזמן פנוי בלי טלפונים הלוך ושוב."
              : "כאן יופיעו הדפים שלקוחות קובעים בהם פגישה בזמן פנוי."
          }
          action={canWrite ? <AddBookingPageButton {...shared} /> : null}
          className="mt-3 border-t border-line"
        />
      )}
      {allowed && canWrite && pages.length > 0 ? (
        <CardBody className="border-t border-line">
          <AddBookingPageButton {...shared} />
        </CardBody>
      ) : null}
    </Card>
    {waitlistKey || waitlist.length > 0 ? <BookingWaitlist orgId={orgId} entries={waitlist} editable={canWrite} doNotCall={waitlistDoNotCall} /> : null}
    {(manager && teamPages) || optedOut ? <TeamBookingOptOut orgId={orgId} optedOut={optedOut} manager={manager} /> : null}
    </>
  );
}
