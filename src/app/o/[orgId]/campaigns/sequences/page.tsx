import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ForwardIcon, MailIcon } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/page-header";
import { canReadCampaigns, canWriteCampaigns } from "@/features/campaigns/model";
import { campaignsPath } from "@/features/campaigns/paths";
import { campaignTemplateOptions } from "@/features/campaigns/queries";
import { SequenceForm } from "@/features/sequences/components/sequence-form";
import { SEQUENCE_STATUS_LABELS, SEQUENCE_STATUS_TONES, SEQUENCES_NOT_IN_PLAN } from "@/features/sequences/model";
import { sequencePath } from "@/features/sequences/paths";
import { listSequences } from "@/features/sequences/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { getMyDeniedPermissions } from "@/features/custom-roles/queries";
import { getMyPermissions } from "@/features/permissions/queries";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { formatDate } from "@/lib/format";
import { recordTypeNames } from "@/lib/record-types";

export const metadata: Metadata = { title: "רצפים" };

type Props = { params: Promise<{ orgId: string }> };

/** CMP-04: the business's sequences. Owners, admins and managers read and draft them; owners and admins start them. */
export default async function SequencesPage({ params }: Props) {
  const { orgId } = await params;
  const [{ role, canWrite }, granted, denied] = await Promise.all([getOrgContext(orgId), getMyPermissions(orgId), getMyDeniedPermissions(orgId)]);
  if (!canReadCampaigns(role, granted, denied)) {
    return (
      <>
        <PageHeader title="רצפים" />
        <EmptyState icon={<MailIcon />} title="אין גישה לרצפים" description={denied.includes("mass_send") ? "התפקיד המותאם שלכם בעסק לא כולל שליחה המונית." : "רצפים רואים בעלי העסק, מנהלי מערכת, מנהלים ומי שקיבל הרשאת שליחה המונית."} />
      </>
    );
  }
  const [sequences, inPlan, terms] = await Promise.all([listSequences(orgId), orgHasFeature(orgId, "campaigns"), getOrgTerms(orgId)]);
  const writer = canWriteCampaigns(role, canWrite, granted, denied) && inPlan;
  const templates = writer ? await campaignTemplateOptions(orgId) : [];
  const objectLabels = { lead: recordTypeNames("lead", terms).plural, contact: recordTypeNames("contact", terms).plural };

  return (
    <>
      <PageHeader
        title="רצפים"
        back={{ href: campaignsPath(orgId), label: "קמפיינים" }}
        description="סדרת הודעות, משימות והמתנות לפי ימים, שנעצרת כשהלקוח עונה או כשהסטטוס משתנה."
      />
      <div className="space-y-5">
        {!inPlan ? (
          <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
            {SEQUENCES_NOT_IN_PLAN}
          </p>
        ) : null}
        <Card aria-labelledby="sequences-list">
          <CardHeader id="sequences-list" title="הרצפים של העסק" />
          {sequences.length > 0 ? (
            <ul className="border-t border-line">
              {sequences.map((s) => (
                <li key={s.id} className="border-b border-line last:border-b-0">
                  <Link href={sequencePath(orgId, s.id)} className="flex min-h-14 items-center gap-3 px-4 py-3 hover:bg-canvas sm:px-5">
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium break-words text-ink">{s.name}</span>
                      <span className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-soft">
                        <Badge tone={SEQUENCE_STATUS_TONES[s.status]}>{SEQUENCE_STATUS_LABELS[s.status]}</Badge>
                        <span>{objectLabels[s.objectType]}</span>
                        <span>{s.steps.length} שלבים</span>
                        <span>{formatDate(s.createdAt)}</span>
                      </span>
                    </span>
                    <ForwardIcon className="size-4 shrink-0 text-ink-soft" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState compact icon={<MailIcon />} title="עוד אין רצפים" description="רצף שולח הודעות ומשימות לפי ימים לרשומות שנרשמו אליו." className="border-t border-line" />
          )}
        </Card>
        {writer ? (
          <Card aria-labelledby="sequence-new">
            <CardHeader id="sequence-new" title="רצף חדש" />
            <CardBody>
              <SequenceForm orgId={orgId} templates={templates} objectLabels={objectLabels} />
            </CardBody>
          </Card>
        ) : null}
      </div>
    </>
  );
}
