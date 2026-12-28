"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError } from "@/components/ui/feedback";
import { SelectField } from "@/components/ui/field";

import { createAgencyReportAction, discardAgencyReportAction, revokeAgencyReportAction } from "../actions";
import { AGENCY_REPORT_MAX, agencyReportPath, agencyReportStateText, monthText, type AgencyReportRow } from "../public";

type Props = {
  orgId: string;
  // "YYYY-MM-01", newest first
  months: string[];
  rows: Array<AgencyReportRow & { periodText: string; createdText: string; expiresText: string | null }> | null;
};

/**
 * CHN-02: "דוח חודשי ללקוח". A draft is a stored snapshot of a month's numbers; it goes out only after an owner or admin checks
 * and approves it on its own page, and only then gets a link.
 */
export function AgencyReportsPanel({ orgId, months, rows }: Props) {
  const router = useRouter();
  const [month, setMonth] = useState(months[1] ?? months[0] ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const live = (rows ?? []).filter((r) => r.status === "draft" || r.usable).length;

  async function create() {
    setBusy(true);
    setError(null);
    const result = await createAgencyReportAction(orgId, month);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    if (result.data?.id) router.push(agencyReportPath(orgId, result.data.id));
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <SelectField label="חודש" value={month} onChange={(event) => setMonth(event.currentTarget.value)} className="w-48">
          {months.map((m, i) => (
            <option key={m} value={m}>
              {monthText(m)}
              {i === 0 ? " (עד היום)" : ""}
            </option>
          ))}
        </SelectField>
        <Button size="sm" variant="secondary" disabled={busy || live >= AGENCY_REPORT_MAX || !month} onClick={() => void create()}>
          {busy ? "מכינים..." : "הכנת טיוטה לחודש הזה"}
        </Button>
      </div>
      {live >= AGENCY_REPORT_MAX ? <p className="text-sm text-ink-soft">יש כבר {AGENCY_REPORT_MAX} דוחות פתוחים. בטלו טיוטה או קישור כדי להכין חדש.</p> : null}
      <FormError message={error} />
      {rows === null ? (
        <p className="text-sm text-ink-soft">לא הצלחנו לטעון את רשימת הדוחות.</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-ink-soft">עוד לא הוכנו דוחות.</p>
      ) : (
        <ul className="divide-y divide-line rounded-md border border-line" aria-label="דוחות חודשיים">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm font-medium">
                  <Link href={agencyReportPath(orgId, r.id)} className="underline-offset-2 hover:underline">
                    {monthText(r.month)}
                  </Link>
                </p>
                <p className="text-caption text-ink-soft">
                  {r.periodText} · הוכן {r.createdText}
                  {r.expiresText ? ` · ${r.reason === "expired" ? "פג" : "בתוקף עד"} ${r.expiresText}` : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={r.status === "draft" ? "neutral" : r.usable ? "success" : "warning"}>{agencyReportStateText(r)}</Badge>
                {r.status === "draft" ? (
                  <ConfirmButton
                    size="sm"
                    title="לבטל את הטיוטה?"
                    description="הטיוטה לא תישלח ולא תופיע ברשימה."
                    confirmLabel="ביטול הטיוטה"
                    action={discardAgencyReportAction.bind(null, orgId, r.id)}
                    onDone={() => router.refresh()}
                  >
                    ביטול
                  </ConfirmButton>
                ) : !r.revoked ? (
                  <ConfirmButton
                    size="sm"
                    title="לבטל את הקישור?"
                    description="מי שקיבל את הקישור לא יוכל לפתוח את הדוח."
                    confirmLabel="ביטול הקישור"
                    action={revokeAgencyReportAction.bind(null, orgId, r.id)}
                    onDone={() => router.refresh()}
                  >
                    ביטול הקישור
                  </ConfirmButton>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
