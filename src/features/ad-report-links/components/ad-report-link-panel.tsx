"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError } from "@/components/ui/feedback";
import { Input, Label, SelectField } from "@/components/ui/field";

import { createAdReportLinkAction, revokeAdReportLinkAction } from "../actions";
import { AD_REPORT_LINK_DAYS, AD_REPORT_LINK_DEFAULT_DAYS, AD_REPORT_LINK_REASONS, type AdReportLink, type AdReportLinkDays } from "../public";

type Props = {
  orgId: string;
  // the report's period on screen (UTC instants), the snapshot's period
  range: { from: string; to: string };
  // already formatted for the screen
  periodText: string;
  links: Array<AdReportLink & { periodText: string; createdText: string; expiresText: string }> | null;
  max: number;
  // FLD-10: the business's word for leads (plural)
  leadsWord: string;
  // owner (798) ב: the snapshot carries costs when the person making it may see costs (the database judges it again)
  costsShared: boolean;
};

/**
 * ADS-06: "שיתוף קישור" on the ad performance report. A link to a stored snapshot of this period's numbers, for whoever runs
 * the ads; shown once, right after it is made (only its hash is kept). The list shows the links that are not turned off.
 */
export function AdReportLinkPanel({ orgId, range, periodText, links, max, leadsWord, costsShared }: Props) {
  const router = useRouter();
  const inputId = useId();
  const [days, setDays] = useState<AdReportLinkDays>(AD_REPORT_LINK_DEFAULT_DAYS);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const live = (links ?? []).filter((l) => l.reason !== "expired").length;

  async function create() {
    setBusy(true);
    setError(null);
    setCopied(false);
    const result = await createAdReportLinkAction(orgId, range, days);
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

  return (
    <div className="space-y-4">
      <p className="text-sm">
        קישור לקריאה בלבד שאפשר לשלוח למי שמנהל את הפרסום. הוא מציג תמונה שמורה של המספרים לתקופה {periodText}: לפי קמפיין ומודעה,
        כמה {leadsWord}, כמה רלוונטיים, כמה נסגרו ובכמה כסף
        {costsShared ? ", וגם העלויות: עלות, עלות לליד, עלות לעסקה שנסגרה והחזר על ההשקעה" : ""}. בלי שמות, טלפונים או פרטי לקוחות
        {costsShared ? "" : ", ובלי עלויות"}. שמות הקמפיינים והמודעות מוצגים כפי שהגיעו עם הלידים, עד 80 תווים.
      </p>
      {url ? (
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
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <SelectField
            label="תוקף הקישור"
            value={String(days)}
            onChange={(event) => setDays(Number(event.currentTarget.value) as AdReportLinkDays)}
            className="w-40"
          >
            {AD_REPORT_LINK_DAYS.map((d) => (
              <option key={d} value={d}>
                {d} יום
              </option>
            ))}
          </SelectField>
          <Button size="sm" variant="secondary" disabled={busy || live >= max} onClick={() => void create()}>
            {busy ? "יוצרים קישור..." : "יצירת קישור לתקופה הזו"}
          </Button>
        </div>
      )}
      {live >= max && !url ? <p className="text-sm text-ink-soft">יש כבר {max} קישורים פעילים. בטלו קישור כדי ליצור חדש.</p> : null}
      <FormError message={error} />
      {links === null ? (
        <p className="text-sm text-ink-soft">לא הצלחנו לטעון את רשימת הקישורים.</p>
      ) : links.length > 0 ? (
        <ul className="divide-y divide-line rounded-md border border-line" aria-label="קישורים ששותפו">
          {links.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm font-medium">תקופה: {l.periodText}</p>
                <p className="text-caption text-ink-soft">
                  נוצר {l.createdText} · {l.reason === "expired" ? "פג" : "בתוקף עד"} {l.expiresText}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {l.usable ? <Badge tone="success">פעיל</Badge> : <Badge tone="warning">{l.reason ? AD_REPORT_LINK_REASONS[l.reason] : "לא פעיל"}</Badge>}
                <ConfirmButton
                  size="sm"
                  title="לבטל את הקישור?"
                  description="מי שקיבל את הקישור לא יוכל לפתוח את הדוח."
                  confirmLabel="ביטול הקישור"
                  action={revokeAdReportLinkAction.bind(null, orgId, l.id)}
                  onDone={() => router.refresh()}
                >
                  ביטול
                </ConfirmButton>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
