import type { Metadata } from "next";
import Link from "next/link";

import { ActionButton } from "@/components/action-button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { signOutDeviceAction, signOutOthersAction } from "@/features/account/actions";
import { MfaSettings } from "@/features/account/components/mfa-settings";
import { describeDevice } from "@/features/account/devices";
import { getRecoveryCodesLeft, listMySessions } from "@/features/account/queries";
import { NewPasswordForm } from "@/features/auth/components/new-password-form";
import { getCalendarSettings } from "@/features/calendar-days/queries";
import { CalendarFeedCard } from "@/features/calendar-feed/components/calendar-feed-card";
import { getCalendarFeedStatus } from "@/features/calendar-feed/queries";
import { ExternalCalendarsCard } from "@/features/external-calendars/components/external-calendars-card";
import { staleSince } from "@/features/external-calendars/model";
import { listMyExternalCalendars } from "@/features/external-calendars/queries";
import { icsSecretsReady } from "@/features/external-calendars/secret-server";
import { DigestSettingsForm } from "@/features/digest/components/digest-settings-form";
import { EmailReplyForwardOffForm } from "@/features/digest/components/email-reply-forward-off-form";
import { getDigestSettings, getEmailReplyForwardOff } from "@/features/digest/queries";
import { EMAIL_REPLY_PERSONAL_TEXTS } from "@/features/message-sending/email-reply-forward";
import { getEmailReplyForward } from "@/features/message-sending/queries";
import { digestKindFor } from "@/features/digest/settings";
import { BccAddressCard } from "@/features/inbound-email/components/bcc-address-card";
import { inboundEmailDomain, inboundEmailReady } from "@/features/inbound-email/providers/select";
import { getMyBccAddress } from "@/features/inbound-email/queries";
import { getSignedVersion } from "@/features/legal/queries";
import { DeviceOffLine } from "@/features/notifications/components/device-warning";
import { NotificationSettingsForm } from "@/features/notifications/components/notification-settings-form";
import { TestNotificationButton } from "@/features/notifications/components/test-notification-button";
import { getNotificationPreferences } from "@/features/notifications/queries";
import { NotifyEmailForm } from "@/features/notify-emails/components/notify-email-form";
import { getNotifyEmailKinds } from "@/features/notify-emails/queries";
import { AvatarPicker } from "@/features/profile/components/avatar-picker";
import { ProfileForm } from "@/features/profile/components/profile-form";
import { ThemePicker } from "@/features/theme/components/theme-picker";
import { getMyProfile } from "@/features/profile/queries";
import { timeZones } from "@/features/profile/working-hours";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { MemberHoursSection } from "@/features/work-hours/components/member-hours-section";
import { getDeputyOptions, getFixedOwnerForms, getMemberHours, getOrgHours } from "@/features/work-hours/queries";
import { formatDate, formatDateTime } from "@/lib/format";
import { paths } from "@/lib/paths";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "החשבון שלי" };

export default async function AccountPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { user, org: orgContext, supportUntil, role, canWrite, isAvailable } = await getOrgContext(orgId);
  const supabase = await createClient();
  // CAP-09: a support session is not a member, and a viewer gets no leads
  const showHours = !supportUntil && role !== "viewer";
  const [profile, sessionsResult, { data: org }, codesLeft, signedVersion, notificationSettings, calendarFeed, hours, digest, bcc, replyForward, notifyEmailKinds, externalCalendars] = await Promise.all([
    getMyProfile(user.id),
    listMySessions(),
    supabase.from("organizations").select("require_mfa").eq("id", orgId).maybeSingle(),
    getRecoveryCodesLeft(),
    getSignedVersion(),
    getNotificationPreferences(),
    // a support session is not a member: it has no personal calendar link
    supportUntil ? null : getCalendarFeedStatus(orgId),
    showHours
      ? Promise.all([getMemberHours(orgId, user.id, orgContext.timeZone), getOrgHours(orgId), getCalendarSettings(orgId), getDeputyOptions(orgId, user.id), getFixedOwnerForms(orgId, user.id)])
      : null,
    // USR-11 / WAB-03: a support session is not a member: no summary of its own
    supportUntil ? null : Promise.all([getDigestSettings(orgId), orgHasFeature(orgId, "daily_digest")]),
    // EML-03: a support session and a viewer get no BCC address
    supportUntil || role === "viewer" ? null : getMyBccAddress(orgId),
    // EML-04, owner (817) ב: customers' email replies are never forwarded to a viewer or a support session
    supportUntil || role === "viewer" ? null : Promise.all([getEmailReplyForward(orgId), getEmailReplyForwardOff(orgId)]),
    // USR-02 (owner (823) ב): never in a support session (a support session is not a member)
    supportUntil ? null : getNotifyEmailKinds(orgId),
    // GAP-07 (owner (825) א): the person's own external calendars; a support session is not a member
    supportUntil ? null : listMyExternalCalendars(orgId),
  ]);
  const sessions = sessionsResult.ok ? sessionsResult.sessions : [];

  return (
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <Card aria-labelledby="account-profile" className="lg:col-span-2">
        <CardHeader id="account-profile" title="פרטים אישיים" />
        <CardBody className="space-y-6">
          <AvatarPicker orgId={orgId} userId={user.id} name={profile.fullName} url={profile.avatarUrl} />
          <ProfileForm
            orgId={orgId}
            profile={profile}
            orgTimeZone={orgContext.timeZone}
            timeZones={[...timeZones()].sort()}
          />
          {/* USR-07 */}
          <ThemePicker orgId={orgId} initial={profile.theme} />
        </CardBody>
      </Card>

      {hours ? (
        <Card aria-labelledby="account-hours" className="lg:col-span-2">
          <CardHeader id="account-hours" title="שעות עבודה וחופשה" />
          <CardBody>
            <MemberHoursSection
              orgId={orgId}
              userId={user.id}
              name={null}
              member={hours[0]}
              orgHours={hours[1]}
              calendar={hours[2]}
              orgTimeZone={orgContext.timeZone}
              canEdit={canWrite}
              outOfRotation={isAvailable ? null : "unavailable"}
              deputyOptions={hours[3]}
              fixedOwnerForms={hours[4]}
              personName={profile.fullName?.trim() || user.email || "החשבון שלכם"}
            />
          </CardBody>
        </Card>
      ) : null}

      <Card aria-labelledby="account-mfa">
        <CardHeader id="account-mfa" title="אימות דו-שלבי" />
        <CardBody>
          <MfaSettings orgRequires={org?.require_mfa === true} codesLeft={codesLeft} />
        </CardBody>
      </Card>

      <Card aria-labelledby="account-password">
        <CardHeader id="account-password" title="שינוי סיסמה" />
        <CardBody>
          <p className="mb-3 text-sm text-ink-soft">
            החשבון: <span dir="ltr">{user.email}</span>
          </p>
          <NewPasswordForm />
        </CardBody>
      </Card>

      <Card aria-labelledby="account-agreement">
        <CardHeader id="account-agreement" title="ההסכם שלכם" />
        <CardBody>
          <p className="text-md">
            {signedVersion ? `חתמת על תנאי השימוש, מדיניות הפרטיות והסכם עיבוד המידע (גרסה ${signedVersion}).` : "עוד לא חתמת על ההסכם."}
          </p>
          <Link href={signedVersion ? paths.agreementSigned : paths.agreement} className="mt-2 inline-block text-accent-strong underline underline-offset-4">
            {signedVersion ? "צפייה בעותק החתום" : "לחתימה"}
          </Link>
        </CardBody>
      </Card>

      <Card aria-labelledby="account-notifications" className="lg:col-span-2">
        <CardHeader id="account-notifications" title="התראות" />
        <CardBody className="space-y-5">
          {/* GAP-01: this device does not get notifications (not a bar; cannot be closed) */}
          <DeviceOffLine orgId={orgId} />
          <NotificationSettingsForm orgId={orgId} settings={notificationSettings.settings} quiet={notificationSettings.quiet} />
          {/* a support session is not a member: nothing to send to */}
          {supportUntil ? null : (
            <div className="space-y-2 border-t border-line pt-4">
              <p className="text-sm text-ink-soft">רוצים לוודא שההתראות מגיעות? שלחו לעצמכם התראת בדיקה.</p>
              <TestNotificationButton orgId={orgId} />
            </div>
          )}
          {/* USR-11 / WAB-03: the daily summary email is part of the person's notification settings (owner (377) ב: the stop link
              in the email is recorded here, and switched on again here) */}
          {digest ? (
            <section aria-labelledby="account-digest" className="space-y-3 border-t border-line pt-4">
              <h3 id="account-digest" className="text-md font-semibold">
                סיכום יומי במייל
              </h3>
              <DigestSettingsForm
                orgId={orgId}
                settings={digest[0]}
                kind={digestKindFor(role)}
                inPlan={digest[1]}
                stoppedText={digest[0].stoppedByLinkAt ? formatDateTime(digest[0].stoppedByLinkAt) : null}
                quiet={notificationSettings.quiet}
              />
            </section>
          ) : null}
          {notifyEmailKinds ? (
            <section aria-labelledby="account-notify-email" className="space-y-3 border-t border-line pt-4">
              <h3 id="account-notify-email" className="text-md font-semibold">
                התראות במייל
              </h3>
              <NotifyEmailForm orgId={orgId} kinds={notifyEmailKinds} />
            </section>
          ) : null}
          {replyForward ? (
            <section aria-labelledby="account-email-replies" className="space-y-3 border-t border-line pt-4">
              <h3 id="account-email-replies" className="text-md font-semibold">
                {EMAIL_REPLY_PERSONAL_TEXTS.title}
              </h3>
              <EmailReplyForwardOffForm orgId={orgId} businessOn={replyForward[0]} off={replyForward[1]} />
            </section>
          ) : null}
        </CardBody>
      </Card>

      {bcc ? <BccAddressCard orgId={orgId} bcc={bcc} domain={inboundEmailDomain()} ready={inboundEmailReady()} canWrite={canWrite} /> : null}

      {calendarFeed ? (
        <Card aria-labelledby="account-calendar-feed" className="lg:col-span-2">
          <CardHeader id="account-calendar-feed" title="היומן שלי ב-Google, ב-Outlook ובטלפון" />
          <CardBody>
            <CalendarFeedCard
              orgId={orgId}
              active={calendarFeed.active}
              createdText={formatDateTime(calendarFeed.createdAt)}
              lastUsedText={formatDateTime(calendarFeed.lastUsedAt)}
            />
          </CardBody>
        </Card>
      ) : null}

      {externalCalendars ? (
        <Card aria-labelledby="account-external-calendars" className="lg:col-span-2">
          <CardHeader id="account-external-calendars" title="יומנים חיצוניים" />
          <CardBody>
            <ExternalCalendarsCard
              orgId={orgId}
              calendars={externalCalendars.map((calendar) => {
                // owner (874) ב: after 7 days without a good read the busy time stops counting; the card says since when
                const stale = staleSince(calendar, new Date());
                return { ...calendar, lastOkText: calendar.lastOkAt ? formatDateTime(calendar.lastOkAt) : null, staleText: stale ? formatDate(stale) : null };
              })}
              ready={icsSecretsReady()}
              canWrite={canWrite}
              viewer={role === "viewer"}
            />
          </CardBody>
        </Card>
      ) : null}

      {/* USR-13: the person's own open sessions; one can be signed out, or all the others */}
      <Card aria-labelledby="account-sessions" className="lg:col-span-2">
        <CardHeader
          id="account-sessions"
          title="מכשירים מחוברים"
          action={
            sessions.length > 1 ? (
              <ActionButton action={signOutOthersAction.bind(null, orgId)} pendingText="מנתקים…" variant="danger-ghost" confirm="לנתק את כל המכשירים האחרים?">
                ניתוק כל המכשירים האחרים
              </ActionButton>
            ) : null
          }
        />
        <ul className="divide-y divide-line">
          {sessions.map((s) => {
            const name = describeDevice(s.label, s.userAgent);
            return (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
                <span className="min-w-0">
                  <span className="font-medium">{name}</span>
                  {s.isCurrent ? <span className="ms-2 rounded-md bg-accent-soft px-2 py-0.5 text-sm text-accent-strong">המכשיר הזה</span> : null}
                  <span className="block text-sm text-ink-soft">
                    נכנס {formatDateTime(s.createdAt)} · פעיל לאחרונה {formatDateTime(s.lastActiveAt)}
                  </span>
                </span>
                {s.isCurrent ? null : (
                  <ActionButton
                    action={signOutDeviceAction.bind(null, orgId, s.id)}
                    pendingText="מנתקים…"
                    variant="danger-ghost"
                    confirm="לנתק את המכשיר הזה? מי שמשתמש בו יצטרך להתחבר שוב."
                    confirmLabel="ניתוק"
                    srLabel={name}
                  >
                    ניתוק
                  </ActionButton>
                )}
              </li>
            );
          })}
        </ul>
        {!sessionsResult.ok && sessionsResult.reason === "support" ? (
          <p className="px-4 py-5 text-ink-soft sm:px-5">בזמן כניסת תמיכה לא מנהלים מכשירים מחוברים.</p>
        ) : !sessionsResult.ok ? (
          <p className="px-4 py-5 text-ink-soft sm:px-5">
            כדי לראות את המכשירים המחוברים צריך להשלים את האימות הדו-שלבי בכניסה הזו.{" "}
            <Link href={`${paths.loginMfa}?next=${encodeURIComponent(paths.settingsAccount(orgId))}`} className="text-accent-strong underline underline-offset-4">
              לאימות
            </Link>
          </p>
        ) : sessions.length === 0 ? (
          <p className="px-4 py-5 text-ink-soft sm:px-5">אין מידע על מכשירים.</p>
        ) : null}
      </Card>
    </div>
  );
}
