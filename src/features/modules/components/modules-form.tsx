"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { saveModulesAction } from "../actions";
import type { OrgModules } from "../modules";

// ORD-01: the orders switch shows only while the plan has the `orders` key
type Props = { orgId: string; modules: OrgModules; leadsLabel: string; ordersInPlan: boolean; expensesInPlan?: boolean; ticketsInPlan?: boolean };

/** LEAD-08: the module switches, saved together. */
export function ModulesForm({ orgId, modules, leadsLabel, ordersInPlan, expensesInPlan = false, ticketsInPlan = false }: Props) {
  const [state, formAction] = useActionState<FormState, FormData>(saveModulesAction.bind(null, orgId), null);
  const failed = state && !state.ok ? state : null;
  return (
    <form action={formAction} className="space-y-5">
      <FormError message={failed?.message ?? null} />
      <FormNotice message={state?.ok ? state.message : null} />
      <Checkbox
        name="leads_enabled"
        defaultChecked={modules.leads}
        label={`מודול ${leadsLabel}`}
        hint="לעסק שעובד ישר עם אנשי קשר ועסקאות אפשר לכבות. כשהוא כבוי, הוא יורד מהתפריט ומהמסכים."
      />
      <Checkbox
        name="companies_enabled"
        defaultChecked={modules.companies}
        label="מודול החברות"
        hint="לעסק שמוכר לאנשים פרטיים אפשר לכבות. כשהוא כבוי, החברות יורדות מהתפריט, מהמסכים ומהטפסים."
      />
      {ordersInPlan ? (
        <>
          <input type="hidden" name="orders_shown" value="1" />
          <Checkbox
            name="orders_enabled"
            defaultChecked={modules.orders}
            label="מודול ההזמנות"
            hint="הזמנה נוצרת מהצעת מחיר שאושרה, מעסקה שנסגרה בהצלחה, או ידנית, ומקבלת מספר רץ. כבוי כברירת מחדל; כיבוי מסתיר את ההזמנות ולא מוחק אותן."
          />
        </>
      ) : null}
      {expensesInPlan ? (
        <>
          <input type="hidden" name="expenses_shown" value="1" />
          <Checkbox
            name="expenses_enabled"
            defaultChecked={modules.expenses}
            label="מודול ההוצאות"
            hint="רישום הוצאות עם קבלות, רווחיות לכל עסקה וקובץ חודשי לרואה החשבון. רואים ורושמים מי שרואים עלויות. כבוי כברירת מחדל; כיבוי מסתיר את ההוצאות ולא מוחק אותן."
          />
        </>
      ) : null}
      {ticketsInPlan ? (
        <>
          <input type="hidden" name="tickets_shown" value="1" />
          <Checkbox
            name="tickets_enabled"
            defaultChecked={modules.tickets}
            label="מודול פניות השירות"
            hint="פנייה של לקוח עם נושא, עדיפות, אחראי ויעד זמן למענה ולפתרון. כבוי כברירת מחדל; כיבוי מסתיר את הפניות ולא מוחק אותן."
          />
        </>
      ) : null}
      <SubmitButton>שמירה</SubmitButton>
    </form>
  );
}
