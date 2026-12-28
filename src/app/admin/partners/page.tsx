import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Checkbox, TextField } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { partnerLinkPath } from "@/features/landing/measure";
import { PlatformForm } from "@/features/platform/components/platform-form";
import { canDo } from "@/features/platform/labels";
import { addPartnerAction, setPartnerUserAction, updatePartnerAction } from "@/features/platform/partner-actions";
import { listPartnerOrgs, listPartners } from "@/features/platform/partner-queries";
import { PARTNER_DAYS_MAX, PARTNER_LABEL_MAX, partnerOrgStateText, type Partner } from "@/features/platform/partners";
import { platformReady } from "@/features/platform/queries";
import { formatDate } from "@/lib/format";
import { isUuid, paths } from "@/lib/paths";
import { siteOrigin } from "@/lib/site-origin";

export const metadata: Metadata = { title: "שותפים" };

type Props = { searchParams: Promise<{ partner?: string | string[] }> };

function PartnerFields({ partner }: { partner?: Partner }) {
  return (
    <>
      {partner ? <input type="hidden" name="id" value={partner.id} /> : null}
      <TextField label="שם לזיהוי" name="label" maxLength={PARTNER_LABEL_MAX} required defaultValue={partner?.label} hint="כך הצוות מזהה את השותף. לא מוצג לעסקים." />
      <TextField
        label="ימי ניסיון נוספים לעסק שהופנה"
        name="trial_extra_days"
        inputMode="numeric"
        dir="ltr"
        defaultValue={String(partner?.trialExtraDays ?? 0)}
        hint={`0 עד ${PARTNER_DAYS_MAX}, מעבר ל-14 הימים. עסקים שכבר הופנו שומרים את מה שקיבלו.`}
      />
      {partner ? (
        <Checkbox name="active" defaultChecked={partner.active} label="פעיל" hint="קישור של שותף לא פעיל לא נספר ולא נותן הטבה." />
      ) : (
        <TextField label="חשבון המשתמש של השותף (אימייל)" name="user_email" type="email" dir="ltr" hint="לא חובה. עסק שהשותף עצמו פותח לא נספר כהפניה." />
      )}
    </>
  );
}

// CHN-04: partners who refer businesses to Mexuz. Every platform role sees the list and the businesses each referred (the
// read of a partner's businesses is logged); only the platform owner adds and changes partners. The recurring commission is
// BIL-15 (not built).
export default async function AdminPartnersPage({ searchParams }: Props) {
  const me = await platformReady();
  if (!me) return null;
  const params = await searchParams;
  const selected = typeof params.partner === "string" && isUuid(params.partner) ? params.partner : null;
  const [partners, origin] = await Promise.all([listPartners(), siteOrigin()]);
  const current = selected ? (partners ?? []).find((p) => p.id === selected) ?? null : null;
  const orgs = current ? await listPartnerOrgs(current.id) : null;
  const canEdit = canDo(me.role, []);

  return (
    <>
      <PageHeader
        title="שותפים"
        description="מי שמפנה עסקים ל-Mexuz: קישור אישי לכל שותף, העסקים שנרשמו דרכו ומצבם, וימי ניסיון נוספים לעסק שהופנה. תשלום עמלה עדיין לא בנוי."
      />
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="space-y-5">
          <Card aria-labelledby="partners-list">
            <CardHeader id="partners-list" title="השותפים" />
            {partners === null ? (
              <p className="px-4 py-5 text-ink-soft sm:px-5">לא הצלחנו לטעון את רשימת השותפים.</p>
            ) : partners.length === 0 ? (
              <p className="px-4 py-5 text-ink-soft sm:px-5">עוד אין שותפים.</p>
            ) : (
              <ul className="divide-y divide-line">
                {partners.map((p) => (
                  <li key={p.id} className="space-y-2 px-4 py-3 sm:px-5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="min-w-0 flex-1 font-medium break-words">
                        <Link href={`${paths.adminPartners}?partner=${p.id}`} className="underline-offset-4 hover:underline">
                          {p.label}
                        </Link>
                      </p>
                      <Badge tone={p.active ? "success" : "neutral"}>{p.active ? "פעיל" : "לא פעיל"}</Badge>
                    </div>
                    <p className="text-sm break-all text-ink-soft" dir="ltr">
                      {origin}
                      {partnerLinkPath(p.code)}
                    </p>
                    <p className="text-sm text-ink-soft">
                      {p.orgs.toLocaleString("he-IL")} עסקים · בניסיון {p.trial.toLocaleString("he-IL")} · פעילים {p.activeOrgs.toLocaleString("he-IL")} ·
                      סגורים {p.closed.toLocaleString("he-IL")} · {p.trialExtraDays > 0 ? `${p.trialExtraDays} ימי ניסיון נוספים` : "בלי הטבה"}
                      {p.hasUser ? " · מחובר לחשבון משתמש" : ""}
                    </p>
                    {canEdit ? (
                      <details>
                        <summary className="cursor-pointer text-sm text-accent-strong underline underline-offset-4">עריכה</summary>
                        <div className="pt-3">
                          <PlatformForm action={updatePartnerAction} submitLabel="שמירת השינויים">
                            <PartnerFields partner={p} />
                          </PlatformForm>
                          {/* CHN-04 (1005) ב: the account the partner signs in with sees its own link and referred businesses */}
                          <div className="mt-4 border-t border-line pt-4">
                            <PlatformForm action={setPartnerUserAction} submitLabel="שמירת החשבון">
                              <input type="hidden" name="id" value={p.id} />
                              <TextField
                                label="חשבון המשתמש של השותף (אימייל)"
                                name="user_email"
                                type="email"
                                dir="ltr"
                                hint="השותף רואה בחשבון הזה את הקישור שלו ואת העסקים שנרשמו דרכו. ריק = לנתק."
                              />
                            </PlatformForm>
                          </div>
                        </div>
                      </details>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {current ? (
            <Card aria-labelledby="partner-orgs">
              <CardHeader id="partner-orgs" title={`עסקים שהגיעו דרך ${current.label}`} />
              <CardBody>
                {orgs === null ? (
                  <p className="text-ink-soft">לא הצלחנו לטעון את העסקים.</p>
                ) : orgs.length === 0 ? (
                  <p className="text-ink-soft">עוד לא נרשמו עסקים דרך הקישור.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {orgs.map((o) => (
                      <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <span className="min-w-0 break-words">
                          <Link href={paths.adminOrg(o.id)} className="underline-offset-4 hover:underline">
                            {o.name}
                          </Link>
                          <span className="text-sm text-ink-soft">
                            {" "}
                            · נרשם {formatDate(o.createdAt)}
                            {o.status === "trial" && o.trialEndsAt ? ` · הניסיון עד ${formatDate(o.trialEndsAt)}` : ""}
                            {o.trialExtraDays ? ` · ${o.trialExtraDays} ימים נוספים` : ""}
                          </span>
                        </span>
                        <Badge tone={o.deleted || o.status === "cancelled" || o.status === "suspended" ? "neutral" : o.status === "trial" ? "accent" : "success"}>
                          {partnerOrgStateText(o)}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </CardBody>
            </Card>
          ) : null}
        </div>
        {canEdit ? (
          <Card aria-labelledby="partner-new">
            <CardHeader id="partner-new" title="שותף חדש" />
            <CardBody>
              <PlatformForm action={addPartnerAction} submitLabel="הוספה">
                <PartnerFields />
              </PlatformForm>
            </CardBody>
          </Card>
        ) : null}
      </div>
    </>
  );
}
