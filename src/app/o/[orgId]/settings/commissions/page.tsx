import type { Metadata } from "next";

import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { UsersIcon } from "@/components/ui/icons";
import { TextLink } from "@/components/ui/text-link";
import { deleteCommissionPlanAction, deleteCommissionRuleAction, setCommissionPlanActiveAction } from "@/features/commissions/actions";
import { PlanForm } from "@/features/commissions/components/plan-form";
import { MemberPlanForm, RuleForm } from "@/features/commissions/components/small-forms";
import { BASIS_LABELS, KIND_LABELS, PLANS_MAX, bpText, planTakesRules } from "@/features/commissions/model";
import { commissionsPath } from "@/features/commissions/paths";
import { listCommissionPlans, listRuleTargets } from "@/features/commissions/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { listMembers, orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatMoney } from "@/lib/format";

export const metadata: Metadata = { title: "עמלות" };

type Props = { params: Promise<{ orgId: string }> };

/**
 * CMS-01 / CMS-02: commission plans (basis and kind, rates per product or category) and who is on which plan. Owners and
 * admins only (a plan's rate, with an amount, would give a profit away); with the plan key `commissions`.
 */
export default async function CommissionSettingsPage({ params }: Props) {
  const { orgId } = await params;
  const [context, inPlan] = await Promise.all([getOrgContext(orgId), orgHasFeature(orgId, "commissions")]);
  const admin = isAdminRole(context.role);
  if (!admin) {
    return (
      <Card>
        <CardBody>
          <p className="text-md text-ink-soft">
            תוכניות העמלה מנוהלות בידי בעלי העסק ומנהלי מערכת. את העמלות שלך אפשר לראות ב<TextLink href={commissionsPath(orgId)}>דף העמלות</TextLink>.
          </p>
        </CardBody>
      </Card>
    );
  }
  const [plans, members, targets] = await Promise.all([listCommissionPlans(orgId), listMembers(orgId), inPlan ? listRuleTargets(orgId) : Promise.resolve([])]);
  const editable = context.canWrite && inPlan;
  const sellers = members.filter((m) => m.status === "active" && m.role !== "viewer");
  const planOf = new Map(plans.flatMap((p) => p.memberIds.map((id) => [id, p.id] as const)));
  const planChoices = plans.filter((p) => p.isActive).map((p) => ({ value: p.id, label: p.name }));
  const targetLabel = new Map(targets.map((t) => [t.value, t.label]));

  return (
    <div className="space-y-4">
      <Card aria-labelledby="cms-title">
        <CardHeader id="cms-title" title="עמלות" />
        <CardBody className="space-y-2 text-md text-ink-soft">
          <p>
            לכל נציג תוכנית אחת. העמלה מחושבת לפי חודש: על עסקאות שנסגרו בהצלחה, על חשבוניות שהופקו או על תשלומים שהתקבלו. חשבונית זיכוי והחזר תשלום מקזזים את
            העמלה בחודש שבו קרו.
          </p>
          <p>
            הדף החודשי של כל נציג נמצא ב<TextLink href={commissionsPath(orgId)}>דף העמלות</TextLink>. נציג רואה רק את שלו, מנהל צוות את של הצוות, ובעלים ומנהלי
            מערכת את כולם.
          </p>
          {!inPlan ? <p className="text-ink">עמלות אינן כלולות בחבילה הנוכחית. בלי החבילה אפשר רק לכבות ולמחוק תוכניות.</p> : null}
          {!context.canWrite ? <p className="text-ink">העסק במצב קריאה בלבד, ולכן אי אפשר לשנות כרגע.</p> : null}
        </CardBody>
      </Card>

      {plans.length === 0 ? (
        <Card>
          <EmptyState compact icon={<UsersIcon />} title="עוד אין תוכניות עמלה" description="הוסיפו תוכנית ושייכו אליה נציגים." />
        </Card>
      ) : (
        <Card aria-labelledby="cms-plans">
          <CardHeader id="cms-plans" title="תוכניות" />
          <ol className="divide-y divide-line border-t border-line">
            {plans.map((plan) => (
              <li key={`${plan.id}-${plan.isActive}`} className="space-y-2 px-4 py-3 sm:px-5">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="break-words text-md font-medium text-ink">{plan.name}</p>
                  {plan.isActive ? null : <Badge>כבויה</Badge>}
                </div>
                <p className="text-sm text-ink-soft">
                  {BASIS_LABELS[plan.basis]} · {KIND_LABELS[plan.kind]}
                  {plan.rateBp !== null ? ` · ${bpText(plan.rateBp)}` : ""}
                  {plan.fixedAgorot !== null ? ` · ${formatMoney(plan.fixedAgorot)}` : ""}
                  {plan.kind === "tiers" ? ` · ${plan.tiers.map((t) => `מ-${formatMoney(t.from_agorot)}: ${bpText(t.rate_bp)}`).join(", ")}` : ""}
                  {` · ${plan.memberIds.length === 1 ? "נציג אחד" : `${plan.memberIds.length} נציגים`}`}
                </p>
                {plan.rules.length > 0 ? (
                  <ul className="space-y-1 text-sm text-ink-soft">
                    {plan.rules.map((rule) => {
                      const key = rule.productId ? `product:${rule.productId}` : `category:${rule.categoryId}`;
                      return (
                        <li key={rule.id} className="flex flex-wrap items-center gap-2">
                          <span>
                            {targetLabel.get(key) ?? (rule.productId ? "מוצר שאינו זמין" : "קטגוריה")}: {bpText(rule.rateBp)}
                          </span>
                          {context.canWrite ? (
                            <ActionButton action={deleteCommissionRuleAction.bind(null, orgId, rule.id)} pendingText="מוחקים…" variant="danger-ghost" srLabel={targetLabel.get(key)}>
                              מחיקה
                            </ActionButton>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
                {context.canWrite ? (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    {plan.isActive || inPlan ? (
                      <ActionButton action={setCommissionPlanActiveAction.bind(null, orgId, plan.id, !plan.isActive)} pendingText="מעדכנים…" variant="ghost" srLabel={plan.name}>
                        {plan.isActive ? "כיבוי" : "הפעלה"}
                      </ActionButton>
                    ) : null}
                    <ActionButton
                      action={deleteCommissionPlanAction.bind(null, orgId, plan.id)}
                      pendingText="מוחקים…"
                      variant="danger-ghost"
                      srLabel={plan.name}
                      confirm="למחוק את התוכנית? הנציגים שלה יישארו בלי תוכנית. דפים חודשיים שכבר אושרו לא משתנים."
                    >
                      מחיקה
                    </ActionButton>
                  </div>
                ) : null}
                {editable ? (
                  <details className="rounded-md border border-line">
                    <summary className="cursor-pointer px-3 py-2 text-sm text-accent-strong">עריכת התוכנית</summary>
                    <div className="space-y-4 border-t border-line p-3">
                      <PlanForm orgId={orgId} plan={plan} />
                      {planTakesRules(plan.kind, plan.basis) ? (
                        <div className="space-y-2 border-t border-line pt-3">
                          <p className="text-sm text-ink-soft">תעריף לפי מוצר או קטגוריה גובר על האחוז של התוכנית בשורות העסקה (מוצר לפני קטגוריה, קטגוריה לפני קטגוריית האב).</p>
                          <RuleForm orgId={orgId} planId={plan.id} targets={targets} />
                        </div>
                      ) : null}
                    </div>
                  </details>
                ) : null}
              </li>
            ))}
          </ol>
        </Card>
      )}

      {editable && plans.length < PLANS_MAX ? (
        <Card aria-labelledby="cms-new">
          <CardHeader id="cms-new" title="תוכנית חדשה" />
          <CardBody>
            <PlanForm orgId={orgId} />
          </CardBody>
        </Card>
      ) : null}

      {editable && planChoices.length > 0 && sellers.length > 0 ? (
        <Card aria-labelledby="cms-members">
          <CardHeader id="cms-members" title="תוכנית לכל נציג" />
          <CardBody className="space-y-4">
            {sellers.map((member) => (
              <MemberPlanForm key={member.userId} orgId={orgId} userId={member.userId} name={member.name} value={planOf.get(member.userId) ?? ""} plans={planChoices} />
            ))}
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
