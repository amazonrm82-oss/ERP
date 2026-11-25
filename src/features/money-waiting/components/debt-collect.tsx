"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { CollectionWhatsapp } from "@/features/collection/components/collection-whatsapp";
import { CreateForm } from "@/features/payment-links/components/payment-link-forms";
import { PaymentLinkShare } from "@/features/payment-links/components/payment-link-share";
import { paymentLinkPageAction, type PaymentLinkPage } from "@/features/payment-links/share-actions";
import type { WhatsappListContext } from "@/features/whatsapp/templates";

import type { CollectTools } from "../row-actions";

export type DebtCollectTarget = {
  // the accounting document with a balance (a tax invoice, a proforma or an opening balance)
  documentId: string;
  // "חשבונית מס 1042"
  title: string;
  // the open balance with VAT, in agorot, as "1,170.00" for the link's amount field
  balanceInput: string;
  balanceText: string;
  tools: CollectTools;
  // the business's today and the link's default and last allowed day (LNK-02)
  today: string;
  defaultLastDay: string;
  lastDayMax: string;
  whatsapp: WhatsappListContext;
};

/**
 * MNY-02 (wave 3): the window of a debt row's "שליחת תזכורת או קישור תשלום". (א) the collection reminder by WhatsApp: the
 * collection template filled with the document, its balance and its due day (COL-04's button, by the document); (ב) a
 * payment link for the balance (LNK-02's own form and action), then its page copied or sent by WhatsApp (LNK-06) once the
 * provider made it. Everything with the user's session; the database decides again.
 */
export function DebtCollect({ orgId, target, onClose }: { orgId: string; target: DebtCollectTarget; onClose: () => void }) {
  const [linkId, setLinkId] = useState<string | null>(null);
  const [linkFormOpen, setLinkFormOpen] = useState(!target.tools.reminder);

  return (
    <div className="space-y-5">
      {target.tools.reminder ? (
        <section aria-labelledby="debt-collect-reminder" className="space-y-2">
          <h3 id="debt-collect-reminder" className="font-medium">
            תזכורת ב-<span dir="ltr">WhatsApp</span>
          </h3>
          <p className="text-sm text-ink-soft">ההודעה נפתחת עם תבנית תזכורת הגבייה, הסכום ומועד התשלום. היא נשלחת מה-WhatsApp שלכם ונרשמת ביומן של הלקוח.</p>
          <CollectionWhatsapp orgId={orgId} documentId={target.documentId} context={target.whatsapp} />
        </section>
      ) : null}
      {target.tools.link ? (
        <section aria-labelledby="debt-collect-link" className="space-y-2">
          <h3 id="debt-collect-link" className="font-medium">
            קישור תשלום
          </h3>
          {linkId ? (
            <LinkReady orgId={orgId} documentId={target.documentId} linkId={linkId} />
          ) : linkFormOpen ? (
            <>
              <p className="text-sm text-ink-soft">הלקוח משלם בדף של ספק הסליקה. פרטי הכרטיס לא עוברים דרכנו ולא נשמרים אצלנו.</p>
              <CreateForm
                orgId={orgId}
                source={{ kind: "document", id: target.documentId }}
                defaultAmount={target.balanceInput}
                defaultLastDay={target.defaultLastDay}
                today={target.today}
                lastDayMax={target.lastDayMax}
                amountHint={`היתרה הפתוחה של ${target.title}, כולל מע״מ: ${target.balanceText}. אפשר גם חלק ממנה.`}
                picks={[]}
                onDone={(id) => (id ? setLinkId(id) : onClose())}
                onCancel={() => (target.tools.reminder ? setLinkFormOpen(false) : onClose())}
              />
            </>
          ) : (
            <Button variant="secondary" size="sm" onClick={() => setLinkFormOpen(true)}>
              יצירת קישור תשלום על היתרה
            </Button>
          )}
        </section>
      ) : null}
    </div>
  );
}

/** The link that was just made: its page once the worker got it from the provider, else a line and a check again. */
function LinkReady({ orgId, documentId, linkId }: { orgId: string; documentId: string; linkId: string }) {
  const [page, setPage] = useState<PaymentLinkPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, start] = useTransition();

  function check() {
    setError(null);
    start(async () => {
      const answer = await paymentLinkPageAction(orgId, { kind: "document", id: documentId }, linkId);
      if (answer.ok && answer.data) setPage(answer.data);
      else setError(answer.ok ? null : answer.message);
    });
  }

  return (
    <div className="space-y-2" aria-live="polite">
      <p className="text-sm font-medium text-success">קישור התשלום נוצר.</p>
      {page?.url ? (
        <div className="flex flex-wrap items-center gap-2">
          {page.recipient ? (
            <PaymentLinkShare orgId={orgId} url={page.url} amountText={page.amountText} businessName={page.businessName} recipient={page.recipient} />
          ) : null}
          <a href={page.url} target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-accent-strong underline-offset-4 hover:underline">
            לדף התשלום
            <span className="sr-only"> (נפתח בחלון חדש)</span>
          </a>
        </div>
      ) : (
        <>
          <p className="text-sm text-ink-soft">
            {page && page.status !== "pending"
              ? "הקישור כבר לא ממתין לתשלום. אפשר לראות אותו במסמכים החשבונאיים."
              : "דף התשלום נוצר אצל ספק הסליקה, בדרך כלל תוך דקה. אחר כך אפשר להעתיק אותו או לשלוח ב-WhatsApp."}
          </p>
          {!page || page.status === "pending" ? (
            <Button variant="secondary" size="sm" onClick={check} disabled={loading} aria-busy={loading || undefined}>
              {loading ? "בודקים…" : "בדיקה אם הדף מוכן"}
            </Button>
          ) : null}
        </>
      )}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
