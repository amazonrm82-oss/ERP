import { Badge, type BadgeTone } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import type { DocumentRecordType } from "@/features/document-templates/fields";
import { SIGNER_OUTCOME_LABELS, type SignerFilledValue } from "@/features/document-templates/signer-fields";
import { isAdminRole } from "@/features/settings/permissions";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { formatDate, zoneDate } from "@/lib/format";
import { paths } from "@/lib/paths";
import { recordTypeNames } from "@/lib/record-types";

import { signatureDocAnchor } from "../paths";
import { signatureDayText } from "../public";
import { getContractRenewalDays, listRecordSignatureDocuments, listSendableTemplates, listSignerFilledValues } from "../queries";
import { convertedLeadsNote, fromLeadLine } from "../record-filter";
import { awaitsSignature, SIGNATURE_STATE_LABELS, shownSignatureState, signatureDatesLine, TEXT_ERASED_LINE, type ShownSignatureState } from "../states";
import { contractExpired, endsSoon, validityLine } from "../validity";
import { SignatureDocActions } from "./signature-doc-actions";
import { SignatureSendPanel } from "./signature-send-panel";
import { SignatureValidityForm } from "./validity-form";

type Props = {
  orgId: string;
  kind: DocumentRecordType;
  recordId: string;
  // the person may edit the record (the database decides again)
  canEdit: boolean;
  // the customer's number for the WhatsApp message (E.164), if any
  phoneE164?: string | null;
};

const TONES: Record<ShownSignatureState, BadgeTone> = {
  sent: "accent",
  viewed: "accent",
  signed: "success",
  cancelled: "neutral",
  expired: "warning",
};

/**
 * SGN-02: "מסמכים לחתימה" on a lead, contact, company or deal: the documents sent from this record with their state, and
 * "מסמך לחתימה" for whoever may edit it while the plan holds `signatures`. A signed document's PDF (kept in the record's files
 * by the server) is read by owners and admins only, as a signed quote's (owner (37) ב's safe side).
 */
export async function RecordSignaturesCard({ orgId, kind, recordId, canEdit, phoneE164 = null }: Props) {
  const [inPlan, listed, context, terms] = await Promise.all([
    orgHasFeature(orgId, "signatures"),
    listRecordSignatureDocuments(orgId, kind, recordId),
    getOrgContext(orgId),
    kind === "contact" ? getOrgTerms(orgId) : null,
  ]);
  const { docs, moreConvertedLeads } = listed;
  const leadSingular = terms ? recordTypeNames("lead", terms).singular : "";
  const canSend = inPlan && canEdit && context.canWrite;
  const templates = canSend ? await listSendableTemplates(orgId, kind) : [];
  if (docs.length === 0 && !canSend) return null;
  const isAdmin = isAdminRole(context.role);
  // SGN-04: the alert's lead time, for the "ending soon" mark (read only when a signed document has a last day)
  const renewalDays = docs.some((doc) => doc.validUntil) ? await getContractRenewalDays(orgId) : 0;
  // SGN-05 (538) ב: what the signer filled in, for the sender and owners/admins (the database decides who)
  const filled = await listSignerFilledValues(
    orgId,
    docs.filter((doc) => doc.status === "signed" && !doc.erased).map((doc) => doc.id),
  );
  const today = zoneDate(new Date(), context.org.timeZone);
  const titleId = `signatures-${recordId}`;
  return (
    // issue #32 1.4: data-has-content tells a collapsed section around the card (the lead card) to show it open
    <Card aria-labelledby={titleId} className="print:hidden" data-has-content={docs.length > 0 ? "" : undefined}>
      <CardHeader id={titleId} title="מסמכים לחתימה" />
      <CardBody className="space-y-3">
        {docs.length > 0 ? (
          <ul className="divide-y divide-line">
            {docs.map((doc) => {
              const state = shownSignatureState(doc);
              return (
                <li key={doc.id} id={signatureDocAnchor(doc.id)} className="scroll-mt-20 py-2 first:pt-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-ink">
                      <bdi>{doc.title}</bdi>
                    </span>
                    <Badge tone={TONES[state]}>{SIGNATURE_STATE_LABELS[state]}</Badge>
                  </div>
                  <p className="text-sm text-ink-soft">
                    {signatureDatesLine(doc, state, formatDate, (iso) => signatureDayText(iso, context.org.timeZone))}
                  </p>
                  {doc.fromLead ? <p className="text-sm text-ink-soft">{fromLeadLine(leadSingular)}</p> : null}
                  {doc.textErased ? <p className="text-sm text-ink-soft">{TEXT_ERASED_LINE}</p> : null}
                  {filled.get(doc.id)?.length ? <SignerValuesList values={filled.get(doc.id) ?? []} /> : null}
                  {state === "signed" && validityLine(doc.validUntil, doc.renewalOn) ? (
                    <p className="flex flex-wrap items-center gap-2 text-sm text-ink">
                      <span>{validityLine(doc.validUntil, doc.renewalOn)}</span>
                      {contractExpired(doc.validUntil, today) ? (
                        <Badge tone="danger">פג תוקף החוזה</Badge>
                      ) : endsSoon(doc.validUntil, doc.renewalOn, today, renewalDays) ? (
                        <Badge tone="warning">מסתיים בקרוב</Badge>
                      ) : null}
                    </p>
                  ) : null}
                  {doc.fileId ? (
                    <a href={paths.file(orgId, doc.fileId)} className={`${buttonClasses("secondary", "sm")} mt-2`}>
                      הורדת PDF חתום
                    </a>
                  ) : null}
                  {isAdmin && state === "signed" && !doc.fileId && !doc.erased ? (
                    <p className="mt-1 text-sm text-ink-soft">
                      ה-PDF החתום עוד לא נשמר. אם האחסון של העסק מלא, הוא לא יישמר עד שמפנים מקום או משדרגים את החבילה.
                    </p>
                  ) : null}
                  {/* RVW-83 review: a document shown from a converted lead is read-only here */}
                  {canSend && !doc.fromLead && state === "signed" && !doc.emptied ? (
                    <SignatureValidityForm
                      orgId={orgId}
                      kind={kind}
                      recordId={recordId}
                      docId={doc.id}
                      title={doc.title}
                      validUntil={doc.validUntil}
                      renewalOn={doc.renewalOn}
                      signedDay={doc.signedAt ? zoneDate(new Date(doc.signedAt), context.org.timeZone) : null}
                      timeZone={context.org.timeZone}
                    />
                  ) : null}
                  {canSend && !doc.fromLead ? (
                    <SignatureDocActions
                      orgId={orgId}
                      kind={kind}
                      recordId={recordId}
                      docId={doc.id}
                      title={doc.title}
                      waiting={awaitsSignature(doc)}
                      canMakePdf={isAdmin && state === "signed" && !doc.fileId && !doc.erased}
                      businessName={context.org.name}
                      phoneE164={phoneE164}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-ink-soft">מסמך מתבנית, עם הפרטים של הרשומה, נשלח ללקוח בקישור. הלקוח קורא וחותם מהטלפון, וה-PDF החתום נשמר כאן.</p>
        )}
        {moreConvertedLeads && terms ? <p className="text-sm text-ink-soft">{convertedLeadsNote(terms.lead, terms.contact)}</p> : null}
        {docs.some((doc) => doc.status === "signed") && !isAdmin ? (
          <p className="text-sm text-ink-soft">את ה-PDF החתום רואים בעלים ומנהלי מערכת.</p>
        ) : null}
        {canSend ? (
          templates.length > 0 ? (
            <SignatureSendPanel orgId={orgId} kind={kind} recordId={recordId} templates={templates} businessName={context.org.name} phoneE164={phoneE164} />
          ) : (
            <p className="text-sm text-ink-soft">אין תבנית מסמך פעילה לסוג הרשומה הזה. בעלים ומנהלי מערכת מוסיפים תבניות בהגדרות.</p>
          )
        ) : null}
      </CardBody>
    </Card>
  );
}

/** SGN-05 (538) ב: the signer's values as signed, and what became of each on the record (labels and values only). */
function SignerValuesList({ values }: { values: SignerFilledValue[] }) {
  return (
    <dl className="mt-1.5 space-y-0.5 text-sm" aria-label="מה החותם מילא">
      {values.map((item) => (
        <div key={item.key} className="flex flex-wrap gap-x-1.5">
          <dt className="text-ink-soft">{item.label}:</dt>
          <dd className="text-ink">
            <bdi>{item.value ?? "לא מולא"}</bdi>
            {SIGNER_OUTCOME_LABELS[item.outcome] ? <span className="text-ink-soft"> · {SIGNER_OUTCOME_LABELS[item.outcome]}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}
