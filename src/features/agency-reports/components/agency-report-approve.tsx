"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/feedback";
import { Input, Label, SelectField } from "@/components/ui/field";

import { approveAgencyReportAction } from "../actions";
import { AGENCY_REPORT_DAYS, AGENCY_REPORT_DEFAULT_DAYS, type AgencyReportDays } from "../public";

/** CHN-02: the approval of a draft. The link is made now and shown once (only its hash is kept). */
export function AgencyReportApprove({ orgId, reportId }: { orgId: string; reportId: string }) {
  const router = useRouter();
  const inputId = useId();
  const [days, setDays] = useState<AgencyReportDays>(AGENCY_REPORT_DEFAULT_DAYS);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  async function approve() {
    setBusy(true);
    setError(null);
    const result = await approveAgencyReportAction(orgId, reportId, days);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setUrl(result.data?.url ?? null);
  }

  async function copy(text: string) {
    setError(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setError("ההעתקה לא הצליחה. סמנו את הקישור והעתיקו ידנית.");
    }
  }

  if (url) {
    return (
      <div className="space-y-3">
        <Label htmlFor={inputId}>הקישור לדוח</Label>
        <Input id={inputId} dir="ltr" readOnly value={url} onFocus={(event) => event.currentTarget.select()} className="font-mono text-sm" />
        <p className="text-sm text-ink-soft">הקישור מוצג רק עכשיו. מי שיש לו את הקישור רואה את המספרים של הדוח.</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => void copy(url)}>
            {copied ? "הועתק" : "העתקת הקישור"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setUrl(null);
              router.refresh();
            }}
          >
            סיום
          </Button>
        </div>
        <FormError message={error} />
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-sm">בדקו את המספרים למטה. אחרי האישור נוצר קישור לקריאה בלבד שאפשר לשלוח ללקוח. המספרים לא ישתנו אחרי האישור.</p>
      <div className="flex flex-wrap items-end gap-3">
        <SelectField label="תוקף הקישור" value={String(days)} onChange={(event) => setDays(Number(event.currentTarget.value) as AgencyReportDays)} className="w-40">
          {AGENCY_REPORT_DAYS.map((d) => (
            <option key={d} value={d}>
              {d} יום
            </option>
          ))}
        </SelectField>
        <Button size="sm" disabled={busy} onClick={() => void approve()}>
          {busy ? "מאשרים..." : "אישור ויצירת קישור"}
        </Button>
      </div>
      <FormError message={error} />
    </div>
  );
}
