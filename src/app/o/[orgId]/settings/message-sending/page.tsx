import type { Metadata } from "next";

import { Detail, DetailList } from "@/components/detail-list";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { MarketingSmsDetailsNotice } from "@/features/message-sending/components/marketing-sms-details-notice";
import { CampaignClickLinksForm } from "@/features/message-sending/components/campaign-click-links-form";
import { EmailReplyForwardForm } from "@/features/message-sending/components/email-reply-forward-form";
import { EmailTrackingForm } from "@/features/message-sending/components/email-tracking-form";
import { EMAIL_REPLY_FORWARD_TEXTS } from "@/features/message-sending/email-reply-forward";
import { MeetingMessagesForm } from "@/features/message-sending/components/meeting-messages-form";
import { MessageCapsForm } from "@/features/message-sending/components/message-caps-form";
import { MessageUsageCard } from "@/features/message-sending/components/message-usage-card";
import { SendingHoursForm } from "@/features/message-sending/components/sending-hours-form";
import { SmsSenderForm } from "@/features/message-sending/components/sms-sender-form";
import { RATE_PER_MINUTE, SHORT_DAY_UNTIL, windowText } from "@/features/message-sending/hours";
import { MEETING_MESSAGE_TEXTS, MEETING_REMINDERS_FEATURE } from "@/features/message-sending/meeting-messages";
import { EMAIL_TRACKING_FEATURE, EMAIL_TRACKING_TEXTS } from "@/features/message-sending/email-tracking";
import { getCampaignClickLinks, getEmailReplyForward, getEmailTracking, getMarketingSmsMissing, getMeetingMessages, getMessageCaps, getMessageUsage, getSendingHours, getSmsSender } from "@/features/message-sending/queries";
import { CHANNEL_LABELS, MESSAGE_CHANNELS } from "@/features/message-sending/usage";
import { isAdminRole } from "@/features/settings/permissions";
import { orgHasFeature } from "@/features/settings/queries";
import { SmsBalanceCard } from "@/features/sms-balance/components/sms-balance-card";
import { getSmsBalance } from "@/features/sms-balance/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatNumber } from "@/lib/format";

export const metadata: Metadata = { title: "שעות ותקרות שליחה" };

type Props = { params: Promise<{ orgId: string }> };

// CAL-12: the meeting messages to the customer (all off by default; owners and admins switch them).
// MSG-06: when messages go out to customers (owner 4 November 2026, answers (119)-(121)); MSG-05: the monthly caps of marketing
// messages and this month's usage (answers (122)-(125)). Everyone reads the hours; owners and admins see the usage and caps.
export default async function MessageSendingSettingsPage({ params }: Props) {
  const { orgId } = await params;
  const { role, canWrite } = await getOrgContext(orgId);
  const admin = isAdminRole(role);
  const editable = admin && canWrite;
  const [hours, caps, meetingMessages, meetingRemindersInPlan, usage, smsSender, smsInPlan, smsMissing, smsBalance, emailTracking, emailTrackingInPlan, emailReplyForward, campaignsInPlan, campaignClicks] = await Promise.all([
    getSendingHours(orgId),
    getMessageCaps(orgId),
    getMeetingMessages(orgId),
    orgHasFeature(orgId, MEETING_REMINDERS_FEATURE),
    admin ? getMessageUsage(orgId) : Promise.resolve({ allowed: false } as const),
    getSmsSender(orgId),
    orgHasFeature(orgId, "sms"),
    getMarketingSmsMissing(orgId),
    admin ? getSmsBalance(orgId) : Promise.resolve(null),
    getEmailTracking(orgId),
    // owner (810) ב: open counts from the basic plan up
    orgHasFeature(orgId, EMAIL_TRACKING_FEATURE),
    // owner (817) ב: customers' email replies also forwarded to the rep (on by default)
    getEmailReplyForward(orgId),
    // CMP-03 (1028) א: the links whose clicks campaign emails count (shown while the plan holds campaigns and open counts)
    orgHasFeature(orgId, "campaigns"),
    admin ? getCampaignClickLinks(orgId) : Promise.resolve({ site: false, links: [] as string[] }),
  ]);
  // RVW-89: a marketing SMS without the business's address or phone is refused by the composer; say so first
  const smsDetails = smsInPlan ? <MarketingSmsDetailsNotice orgId={orgId} missing={smsMissing} /> : null;

  const rules = (
    <Card aria-labelledby="sending-rules-title">
      <CardHeader id="sending-rules-title" title="איך זה עובד" />
      <CardBody className="space-y-3 text-sm">
        <p>
          הודעה ללקוח (אימייל, SMS או WhatsApp) שמגיע זמנה מחוץ לשעות השליחה מחכה, ויוצאת כשהשעות נפתחות. היא לא מבוטלת, אלא אם זמן האירוע שלה (למשל
          הפגישה) עבר בינתיים.
        </p>
        <p>
          תמיד נשלחים מיד: קוד אימות, ותזכורת לפגישה שמתחילה לפני שהשעות נפתחות. תזכורת גבייה, הצעת מחיר, מסמך שהלקוח ביקש והודעות שיווק מחכות לשעות
          השליחה.
        </p>
        <p>
          כשהודעות השיווק מגיעות ל-80% מהתקרה החודשית, הבעלים ומנהלי המערכת מקבלים התראה. כשהתקרה מלאה הם מקבלים התראה, ושוב פעם ביום (לפי לוח השנה) כל עוד יש הודעות שמחכות.
        </p>
        <p>
          {/* SMS-06 (owner, 18 November 2026): every SMS to a customer is paid from the prepaid balance; a verification code never */}
          כל הודעת SMS ללקוח (מהכרטיס, מאוטומציות, אישורי ותזכורות פגישה והודעות כרטיסייה) נספרת מיתרת ה-SMS של העסק, לפי מקטעים: עד 70 תווים
          בעברית (160 באנגלית) הם מקטע אחד. כשהיתרה נגמרת, הודעות שיווק מחכות עד 24 שעות ואז מתבטלות, והודעות שירות יוצאות עד 50 מקטעים במינוס. הודעה
          שהספק דיווח שנכשלה חוזרת ליתרה. קוד אימות של מספר השולח לא נספר, ואפשר לשלוח עד 3 כאלה ביום.
        </p>
        <p className="text-ink-soft">
          קצב קבוע לכל עסק: עד {RATE_PER_MINUTE.email} אימיילים, {RATE_PER_MINUTE.sms} הודעות SMS ו-{RATE_PER_MINUTE.whatsapp} הודעות WhatsApp בדקה. מה
          שמעבר לכך יוצא בדקה הבאה. גם במערכת כולה יש קצב לכל ערוץ, ובעומס חריג הודעה יכולה לחכות דקה. קוד אימות יוצא תמיד מיד.
        </p>
      </CardBody>
    </Card>
  );

  const usageCard = usage.allowed ? <MessageUsageCard orgId={orgId} month={usage.month} channels={usage.channels} /> : null;
  const smsBalanceCard = smsBalance ? <SmsBalanceCard balance={smsBalance} id="sending-sms-balance-title" /> : null;

  if (editable) {
    return (
      <div className="space-y-5">
        {smsDetails}
        <SendingHoursForm orgId={orgId} hours={hours} />
        {usageCard}
        {smsBalanceCard}
        <MessageCapsForm orgId={orgId} caps={caps} />
        <MeetingMessagesForm orgId={orgId} settings={meetingMessages} available={meetingRemindersInPlan} />
        <SmsSenderForm orgId={orgId} sender={smsSender} smsInPlan={smsInPlan} />
        <EmailTrackingForm orgId={orgId} enabled={emailTracking} available={emailTrackingInPlan} />
        {campaignsInPlan && emailTrackingInPlan ? (
          <CampaignClickLinksForm orgId={orgId} site={campaignClicks.site} links={campaignClicks.links} trackingOn={emailTracking} />
        ) : null}
        <EmailReplyForwardForm orgId={orgId} enabled={emailReplyForward} />
        {rules}
      </div>
    );
  }
  return (
    <div className="space-y-5">
      {smsDetails}
      <Card aria-labelledby="sending-hours-view-title">
        <CardHeader id="sending-hours-view-title" title="שעות שליחה" />
        <CardBody>
          <DetailList>
            <Detail label="שעות" value={windowText(hours)} />
            <Detail label="ימי מנוחה וחגים" value={hours.skipRestDays ? `לא שולחים; ביום מקוצר עד ${SHORT_DAY_UNTIL}` : "שולחים כרגיל"} />
            <Detail label={MEETING_MESSAGE_TEXTS.confirm} value={meetingMessages.confirm ? "פעיל" : "כבוי"} />
            <Detail label={MEETING_MESSAGE_TEXTS.day} value={meetingMessages.day ? "פעיל" : "כבוי"} />
            <Detail label={MEETING_MESSAGE_TEXTS.hour} value={meetingMessages.hour ? "פעיל" : "כבוי"} />
            <Detail label="שם השולח ב-SMS" value={smsSender.effective ?? "שם השולח הכללי של המערכת"} />
            <Detail label={EMAIL_REPLY_FORWARD_TEXTS.label} value={emailReplyForward ? "פעיל" : "כבוי"} />
            <Detail label={EMAIL_TRACKING_TEXTS.title} value={emailTracking && emailTrackingInPlan ? "פעיל" : emailTrackingInPlan ? "כבוי" : EMAIL_TRACKING_TEXTS.notInPlan} />
            {admin
              ? MESSAGE_CHANNELS.map((channel) => {
                  const cap = caps[channel];
                  return <Detail key={channel} label={`תקרת שיווק חודשית, ${CHANNEL_LABELS[channel]}`} value={cap === null ? "בלי תקרה" : formatNumber(cap)} />;
                })
              : null}
          </DetailList>
          <p className="mt-4 text-sm text-ink-soft">{admin ? "העסק במצב קריאה בלבד, ולכן אי אפשר לשנות כרגע." : "רק בעלים ומנהלי מערכת יכולים לשנות."}</p>
        </CardBody>
      </Card>
      {usageCard}
      {smsBalanceCard}
      {rules}
    </div>
  );
}
