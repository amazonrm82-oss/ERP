import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { MorningProbeForm } from "@/features/invoicing/probe/components/probe-form";
import { probeSandboxAllowed } from "@/features/invoicing/probe/morning-probe";
import { platformReady } from "@/features/platform/queries";

export const metadata: Metadata = { title: "בדיקת Morning (sandbox)" };

// TEMP-DOC06-PROBE (owner (500) א, 24 November 2026): a one-off sandbox probe of Morning for the platform owner. Remove after
// DOC-06 sandbox checks are verified. It IS in the admin menu (every platform role sees the entry), but only the platform
// owner (aal2) sees it run, and only against the sandbox; other roles get one line.
export default async function AdminMorningProbePage() {
  const me = await platformReady();
  if (!me) return null;
  if (me.role !== "owner") return <p className="text-md text-ink-soft">רק בעלי הפלטפורמה מריצים את הבדיקה הזו.</p>;
  const sandbox = probeSandboxAllowed();

  return (
    <>
      <PageHeader
        title="בדיקת Morning (sandbox)"
        description={
          "דף זמני. יוצר ב-sandbox לקוח בדיקה, חשבונית מס של 1 ש\"ח לפני מע\"מ וקבלה בצ'ק, קורא אותם בחזרה, מוריד את ה-PDF ומוחק או משבית את לקוח הבדיקה. מוצגים רק קוד HTTP והשדות הרלוונטיים; המפתח והטוקן לא מוצגים ולא נרשמים."
        }
      />
      {sandbox ? (
        <MorningProbeForm />
      ) : (
        <p className="text-md text-ink-soft">
          הבדיקה כבויה בסביבה הזו: היא רצה רק כש-MORNING_API_BASE מוגדר לכתובת ה-sandbox של Morning.
        </p>
      )}
    </>
  );
}
