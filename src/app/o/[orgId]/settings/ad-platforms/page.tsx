import type { Metadata } from "next";
import Link from "next/link";

import { ActionButton } from "@/components/action-button";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { deleteAdAccountAction, deleteAdMappingAction, setAdMappingActiveAction } from "@/features/ad-platforms/actions";
import { AdMappingForm } from "@/features/ad-platforms/components/mapping-form";
import { AdSwitchForm } from "@/features/ad-platforms/components/ad-switch-form";
import { RelevantStatusesForm } from "@/features/ad-platforms/components/relevant-statuses-form";
import { ConnectAdAccountForm } from "@/features/ad-platforms/components/connect-account-form";
import { AD_PLATFORM_LABELS, AD_STATE_LABELS, AD_TRIGGER_LABELS, adCodeLabel } from "@/features/ad-platforms/model";
import { adsProvider } from "@/features/ad-platforms/providers/select";
import { AD_PLATFORMS } from "@/features/ad-platforms/providers/types";
import { getAdPlatformSettings, getAdSummary, listAdAccounts, listAdMappings, listAdTargets, type AdAccount } from "@/features/ad-platforms/queries";
import { currentSecretKey } from "@/features/integrations/keys-server";
import { isAdminRole } from "@/features/settings/permissions";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "פלטפורמות פרסום" };

type Props = { params: Promise<{ orgId: string }> };

const STATUS: Record<AdAccount["status"], { label: string; tone: BadgeTone }> = {
  connected: { label: "מחובר", tone: "success" },
  pending: { label: "ממתין לטוקן", tone: "neutral" },
  disconnected: { label: "מנותק", tone: "neutral" },
  error: { label: "הפלטפורמה לא מקבלת את הטוקן", tone: "danger" },
};

/**
 * ADS-02 .. ADS-06 (owner (526) א, (781) א): the business reports its lead and deal moves to Meta and Google, and pulls its
 * daily ad spend for the ad report. Owners and admins only; both switches start off. Against a fake provider until Meta and
 * Google approve; the consent topic waits for the lawyer (spec 17.4).
 */
export default async function AdPlatformsSettingsPage({ params }: Props) {
  const { orgId } = await params;
  const { role, canWrite } = await getOrgContext(orgId);
  if (!isAdminRole(role)) {
    return (
      <Card aria-labelledby="ads-title">
        <CardHeader id="ads-title" title="פלטפורמות פרסום" />
        <CardBody>
          <p className="text-md text-ink-soft">את הדיווח לפלטפורמות הפרסום מנהלים בעלי העסק ומנהלי המערכת.</p>
        </CardBody>
      </Card>
    );
  }
  const [inPlan, settings, accounts, mappings, targets, summary] = await Promise.all([
    orgHasFeature(orgId, "ad_platforms"),
    getAdPlatformSettings(orgId),
    listAdAccounts(orgId),
    listAdMappings(orgId),
    listAdTargets(orgId),
    getAdSummary(orgId),
  ]);
  const ready = adsProvider() !== null && currentSecretKey() !== null;
  const editable = canWrite && inPlan;
  const free = AD_PLATFORMS.filter((p) => !accounts.some((a) => a.platform === p));
  const statusName = new Map(targets.statuses.map((s) => [s.id, s.name]));
  const stageName = new Map(targets.stages.map((s) => [s.id, s.name]));

  return (
    <div className="space-y-6">
      <Card aria-labelledby="ads-title">
        <CardHeader id="ads-title" title="פלטפורמות פרסום" />
        <CardBody className="space-y-4">
          <p className="text-md text-ink-soft">
            כשליד מתקדם במכירה, המערכת יכולה לדווח על כך ל-Meta ול-Google, כדי שהפרסום ילמד מי באמת קונה. אפשר גם למשוך כל יום את הוצאות הפרסום
            לפי קמפיין, ולראות בדוח עלות לליד, לליד רלוונטי ולעסקה.
          </p>
          <p role="note" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
            הדיווח שולח לפלטפורמת הפרסום את מזהה הפרסום של הליד ואת האימייל והטלפון שלו בצורה מגובבת (hash), בלי שם. לפני ההפעלה צריך אישור של עורך
            הדין לנושא ההסכמה, ועדכון של מדיניות הפרטיות של העסק. לקוח שביקש לא לקבל פניות לא מדווח.
          </p>
          {!inPlan ? (
            <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
              דיווח לפלטפורמות הפרסום אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב&quot;הגדרות &gt; חבילה ושימוש&quot;, ושם גם איך מגדילים את החבילה.
            </p>
          ) : !ready ? (
            <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
              החיבור לפלטפורמות הפרסום עוד לא הופעל במערכת. נעדכן כשיהיה אפשר לחבר חשבון.
            </p>
          ) : null}
          {!canWrite ? <p className="text-md text-ink-soft">העסק במצב קריאה בלבד, ולכן אי אפשר לשנות כאן דבר.</p> : null}
          <Link href={paths.report(orgId, "ad_performance")} className="inline-block font-medium text-accent underline underline-offset-4 hover:text-accent-strong">
            לדוח הפרסום ואיכות הלידים
          </Link>
        </CardBody>
      </Card>

      <Card aria-labelledby="ads-switches">
        <CardHeader id="ads-switches" title="מה פועל" />
        <CardBody className="space-y-5">
          <div className="space-y-2">
            <p className="text-md text-ink">
              דיווח המרות: <Badge tone={settings.conversionsOn ? "success" : "neutral"}>{settings.conversionsOn ? "פועל" : "כבוי"}</Badge>
            </p>
            <p className="text-sm text-ink-soft">
              כל מעבר שממופה למטה נשלח פעם אחת לכל ליד או עסקה, רק עם מזהה הליד של Meta או מזהה ההקלקה של Google, בלי אימייל או טלפון. נשלח רק על מי שיש לו הסכמה רשומה לדיוור.
            </p>
            {canWrite && (inPlan || settings.conversionsOn) ? (
              <AdSwitchForm orgId={orgId} which="conversions" on={settings.conversionsOn} onText="הפעלת דיווח המרות" offText="כיבוי דיווח המרות" />
            ) : null}
          </div>
          <div className="space-y-2">
            <p className="text-md text-ink">
              משיכת הוצאות פרסום: <Badge tone={settings.spendOn ? "success" : "neutral"}>{settings.spendOn ? "פועל" : "כבוי"}</Badge>
            </p>
            <p className="text-sm text-ink-soft">כל יום נמשכות הוצאות שלושת הימים האחרונים לפי קמפיין, לפני מע&quot;מ, מכל חשבון מחובר. יום שלא נמשך נמשך שוב עד 7 ימים אחורה.</p>
            {canWrite && (inPlan || settings.spendOn) ? (
              <AdSwitchForm orgId={orgId} which="spend" on={settings.spendOn} onText="הפעלת משיכת הוצאות" offText="כיבוי משיכת הוצאות" />
            ) : null}
          </div>
        </CardBody>
      </Card>

      <Card aria-labelledby="ads-accounts">
        <CardHeader id="ads-accounts" title="חשבונות מודעות" />
        <CardBody className="space-y-4">
          {accounts.length === 0 ? <p className="text-md text-ink-soft">עוד לא חובר חשבון.</p> : null}
          <ul className="space-y-3">
            {accounts.map((account) => (
              <li key={account.id} className="flex flex-wrap items-center gap-2 text-md">
                <span className="font-medium text-ink">{account.name}</span>
                <span className="text-sm text-ink-soft">{AD_PLATFORM_LABELS[account.platform]}</span>
                <span className="text-sm text-ink-soft" dir="ltr">
                  {account.accountId}
                </span>
                <Badge tone={STATUS[account.status].tone}>{STATUS[account.status].label}</Badge>
                {account.takenElsewhere ? <Badge tone="warning">החשבון מחובר לעסק אחר במקסוז, ולכן לא נשלח ממנו דבר</Badge> : null}
                {canWrite ? (
                  <ActionButton
                    action={deleteAdAccountAction.bind(null, orgId, account.id)}
                    pendingText="מוחקים…"
                    variant="danger-ghost"
                    srLabel={account.name}
                    confirm="למחוק את החיבור? הטוקן השמור יימחק. הוצאות שכבר נמשכו נשארות."
                    confirmLabel="מחיקת החיבור"
                  >
                    מחיקה
                  </ActionButton>
                ) : null}
              </li>
            ))}
          </ul>
          {editable && ready && free.length > 0 ? <ConnectAdAccountForm orgId={orgId} platforms={free} /> : null}
        </CardBody>
      </Card>

      <Card aria-labelledby="ads-mappings">
        <CardHeader id="ads-mappings" title="מה מדווחים" />
        <CardBody className="space-y-4">
          {mappings.length === 0 ? <p className="text-md text-ink-soft">עוד לא הוגדר מיפוי. בלי מיפוי לא נשלח שום אירוע.</p> : null}
          <ul className="space-y-3">
            {mappings.map((m) => {
              const target =
                m.triggerKind === "lead_status" ? statusName.get(m.statusId ?? "") : m.triggerKind === "deal_stage" ? stageName.get(m.stageId ?? "") : null;
              const removed = (m.triggerKind === "lead_status" || m.triggerKind === "deal_stage") && !target;
              return (
                <li key={m.id} className="flex flex-wrap items-center gap-2 text-md">
                  <span className="text-ink">{AD_PLATFORM_LABELS[m.platform]}</span>
                  <span className="text-ink-soft">
                    {AD_TRIGGER_LABELS[m.triggerKind]}
                    {target ? ` "${target}"` : ""}
                  </span>
                  <span className="text-ink-soft">נשלח בשם</span>
                  <span dir="ltr" className="font-medium text-ink">
                    {m.eventName}
                  </span>
                  {removed ? <Badge tone="warning">הסטטוס או השלב נמחק</Badge> : null}
                  {!m.isActive ? <Badge tone="neutral">כבוי</Badge> : null}
                  {canWrite ? (
                    <>
                      {m.isActive || inPlan ? (
                        <ActionButton action={setAdMappingActiveAction.bind(null, orgId, m.id, !m.isActive)} pendingText="שומרים…" variant="ghost" srLabel={m.eventName}>
                          {m.isActive ? "כיבוי" : "הפעלה"}
                        </ActionButton>
                      ) : null}
                      <ActionButton
                        action={deleteAdMappingAction.bind(null, orgId, m.id)}
                        pendingText="מוחקים…"
                        variant="danger-ghost"
                        srLabel={m.eventName}
                        confirm="למחוק את המיפוי? אירועים שכבר נשלחו לא יבוטלו."
                        confirmLabel="מחיקת המיפוי"
                      >
                        מחיקה
                      </ActionButton>
                    </>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {editable ? <AdMappingForm orgId={orgId} platforms={[...AD_PLATFORMS]} statuses={targets.statuses} stages={targets.stages} /> : null}
        </CardBody>
      </Card>

      <Card aria-labelledby="ads-relevant">
        <CardHeader id="ads-relevant" title="מה נחשב ליד רלוונטי בדוח" />
        <CardBody className="space-y-3">
          <p className="text-sm text-ink-soft">
            כשלא נבחר סטטוס, ליד רלוונטי הוא ליד שלא סומן כלא רלוונטי ושכבר דיברו איתו או שהומר. אפשר לבחור במקום זה את הסטטוסים שנחשבים רלוונטיים בעסק.
          </p>
          {canWrite ? (
            <RelevantStatusesForm orgId={orgId} statuses={targets.statuses} chosen={settings.relevantStatusIds} />
          ) : (
            <p className="text-md text-ink">
              {settings.relevantStatusIds.length === 0
                ? "לפי ברירת המחדל"
                : targets.statuses.filter((s) => settings.relevantStatusIds.includes(s.id)).map((s) => s.name).join(", ")}
            </p>
          )}
        </CardBody>
      </Card>

      <Card aria-labelledby="ads-log">
        <CardHeader id="ads-log" title="מה נשלח ב-30 הימים האחרונים" />
        <CardBody className="space-y-3 text-md">
          {summary === null ? (
            <p className="text-ink-soft">לא הצלחנו לקרוא את הנתונים כרגע.</p>
          ) : summary.events.length === 0 && summary.pulls.length === 0 ? (
            <p className="text-ink-soft">עוד לא נשלח דבר.</p>
          ) : (
            <>
              <ul className="space-y-1">
                {summary.events.map((e) => (
                  <li key={`${e.platform}-${e.state}`}>
                    {AD_PLATFORM_LABELS[e.platform === "google" ? "google" : "meta"]}: {AD_STATE_LABELS[e.state] ?? e.state} {e.count}
                  </li>
                ))}
              </ul>
              {summary.refusals.length > 0 ? (
                <ul className="space-y-1 text-sm text-ink-soft">
                  {summary.refusals.map((r) => (
                    <li key={`${r.platform}-${r.code}`}>
                      לא נשלחו ({adCodeLabel(r.code)}): {r.count}
                    </li>
                  ))}
                </ul>
              ) : null}
              <ul className="space-y-1 text-sm text-ink-soft">
                {summary.pulls.map((p) => (
                  <li key={p.platform}>
                    משיכת הוצאות אחרונה, {AD_PLATFORM_LABELS[p.platform === "google" ? "google" : "meta"]}: {p.day}, {AD_STATE_LABELS[p.state] ?? p.state}
                    {p.code ? ` (${adCodeLabel(p.code)})` : ""}
                  </li>
                ))}
              </ul>
            </>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
