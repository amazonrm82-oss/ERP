import type { Metadata } from "next";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { CheckSquareIcon } from "@/components/ui/icons";
import { conditionBuiltinChoices } from "@/features/custom-fields/condition-queries";
import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { FIELD_OBJECTS, type FieldObject } from "@/features/custom-fields/types";
import { isAdminRole } from "@/features/settings/permissions";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { AddValidationRuleForm } from "@/features/validation-rules/components/add-rule-form";
import { ValidationRuleList } from "@/features/validation-rules/components/rule-list";
import { listValidationRules } from "@/features/validation-rules/queries";
import { ruleFieldChoices, VALIDATION_RULES_MAX, type FieldChoice } from "@/features/validation-rules/rules";

export const metadata: Metadata = { title: "כללי אימות" };

type Props = { params: Promise<{ orgId: string }> };

/**
 * FLD-11: rules that block saving a lead, contact, company or deal, each with the business's own message. Every member
 * reads them; owners and admins of a writable business whose plan holds `validation_rules` add and switch them on;
 * without the key they may still switch one off and delete it.
 */
export default async function ValidationRulesPage({ params }: Props) {
  const { orgId } = await params;
  const [context, rules, terms, inPlan] = await Promise.all([getOrgContext(orgId), listValidationRules(orgId), getOrgTerms(orgId), orgHasFeature(orgId, "validation_rules")]);
  const lookups = await Promise.all(
    FIELD_OBJECTS.map(async (type) => {
      const [all, builtins] = await Promise.all([listFieldDefinitions(orgId, type, { includeInactive: true }), conditionBuiltinChoices(orgId, type)]);
      return { type, all, builtins };
    }),
  );
  const manageable = isAdminRole(context.role) && context.canWrite;
  const editable = manageable && inPlan;
  const typeLabels: Record<FieldObject, string> = {
    lead: terms.lead.plural,
    contact: terms.contact.plural,
    company: "חברות",
    deal: terms.deal.plural,
  };
  const choices = Object.fromEntries(
    lookups.map(({ type, all, builtins }) => [type, ruleFieldChoices(type, all.filter((field) => field.isActive), builtins)]),
  ) as Record<FieldObject, FieldChoice[]>;

  return (
    <div className="space-y-4">
      <Card aria-labelledby="validation-rules-title">
        <CardHeader id="validation-rules-title" title="כללי אימות" />
        <CardBody className="space-y-2 text-md text-ink-soft">
          <p>כלל אימות חוסם שמירה של רשומה כשכל התנאים שלו מתקיימים, ומציג את ההודעה שכתבתם. למשל: עסקה בשלב &quot;נסגר בהצלחה&quot; בלי סכום.</p>
          <p>הכלל נבדק כשאדם שומר רשומה: בטופס, בעריכה בטבלה, בגרירה בלוח, בפעולה על כמה רשומות ובייבוא מקובץ (שורה שנחסמת מופיעה ברשימת השגיאות של הייבוא, ושאר השורות נשמרות). רשומה ששמורה כבר בניגוד לכלל אפשר להמשיך לערוך, כל עוד השינוי לא גורם לכלל להתקיים. טפסים באתר ואוטומציות לא נחסמים.</p>
          {!inPlan ? <p className="text-ink">כללי אימות כלולים מחבילת Pro ומעלה. בלי החבילה הכללים לא נבדקים, ואפשר רק לכבות ולמחוק אותם.</p> : null}
        </CardBody>
      </Card>
      {lookups.map(({ type, all, builtins }) => {
        const ofType = rules.filter((rule) => rule.objectType === type);
        if (ofType.length === 0) return null;
        return (
          <Card key={type} aria-labelledby={`validation-${type}`}>
            <CardHeader id={`validation-${type}`} title={typeLabels[type]} />
            <div className="border-t border-line">
              <ValidationRuleList orgId={orgId} objectType={type} rules={ofType} definitions={all} builtins={builtins} editable={manageable} switchOn={inPlan} />
            </div>
          </Card>
        );
      })}
      {rules.length === 0 ? (
        <Card>
          <EmptyState compact icon={<CheckSquareIcon />} title="עוד אין כללי אימות" description="בלי כללים, כל שמירה עוברת כמו היום." />
        </Card>
      ) : null}
      {editable && rules.length < VALIDATION_RULES_MAX ? (
        <Card aria-labelledby="validation-new">
          <CardHeader id="validation-new" title="כלל חדש" />
          <CardBody>
            <AddValidationRuleForm orgId={orgId} choices={choices} typeLabels={typeLabels} />
          </CardBody>
        </Card>
      ) : null}
      {!editable ? (
        <Card>
          <CardBody>
            <p className="text-sm text-ink-soft">
              {!isAdminRole(context.role) ? "רק בעלים ומנהלי מערכת יכולים לשנות את הכללים." : !context.canWrite ? "העסק במצב קריאה בלבד, ולכן אי אפשר לשנות כרגע." : "כדי להוסיף כללים צריך חבילת Pro ומעלה."}
            </p>
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
