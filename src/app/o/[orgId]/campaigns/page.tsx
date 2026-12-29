import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ForwardIcon, MailIcon } from "@/components/ui/icons";
import { LockedState } from "@/components/ui/locked-state";
import { PageHeader } from "@/components/ui/page-header";
import { CampaignForm } from "@/features/campaigns/components/campaign-form";
import {
  CAMPAIGN_CHANNEL_LABELS,
  CAMPAIGN_STATUS_LABELS,
  CAMPAIGNS_NOT_IN_PLAN,
  canReadCampaigns,
  canWriteCampaigns,
  STATUS_TONES,
} from "@/features/campaigns/model";
import { campaignPath } from "@/features/campaigns/paths";
import { campaignTemplateOptions, listCampaigns } from "@/features/campaigns/queries";
import { SEGMENT_OBJECT_LABELS } from "@/features/segments/model";
import { listSegments } from "@/features/segments/queries";
import { sequencesPath } from "@/features/sequences/paths";
import { orgHasFeature } from "@/features/settings/queries";
import { getMyDeniedPermissions } from "@/features/custom-roles/queries";
import { getMyPermissions } from "@/features/permissions/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatDate } from "@/lib/format";

export const metadata: Metadata = { title: "קמפיינים" };

type Props = { params: Promise<{ orgId: string }> };

/** CMP-01: the business's campaigns. Owners, admins and managers read and draft them; owners and admins approve. */
export default async function CampaignsPage({ params }: Props) {
  const { orgId } = await params;
  const [{ role, canWrite }, granted, denied] = await Promise.all([getOrgContext(orgId), getMyPermissions(orgId), getMyDeniedPermissions(orgId)]);
  if (!canReadCampaigns(role, granted, denied)) {
    return (
      <>
        <PageHeader title="קמפיינים" />
        <LockedState title="אין גישה לקמפיינים" description={denied.includes("mass_send") ? "התפקיד המותאם שלכם בעסק לא כולל שליחה המונית." : "קמפיינים רואים בעלי העסק, מנהלי מערכת, מנהלים ומי שקיבל הרשאת שליחה המונית."} />
      </>
    );
  }
  const [campaigns, inPlan] = await Promise.all([listCampaigns(orgId), orgHasFeature(orgId, "campaigns")]);
  const writer = canWriteCampaigns(role, canWrite, granted, denied) && inPlan;
  const [segments, templates] = writer ? await Promise.all([listSegments(orgId), campaignTemplateOptions(orgId)]) : [[], []];

  return (
    <>
      <PageHeader
        title="קמפיינים"
        description="הודעת שיווק לסגמנט באימייל, SMS או WhatsApp: רק למי שנתן הסכמה, עם הערכת עלות ואישור לפני השליחה."
        actions={
          <ButtonLink variant="secondary" href={sequencesPath(orgId)}>
            רצפים
          </ButtonLink>
        }
      />
      <div className="space-y-5">
        {!inPlan ? (
          <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
            {CAMPAIGNS_NOT_IN_PLAN}
          </p>
        ) : null}
        <Card aria-labelledby="campaigns-list">
          <CardHeader id="campaigns-list" title="הקמפיינים של העסק" />
          {campaigns.length > 0 ? (
            <ul className="border-t border-line">
              {campaigns.map((c) => (
                <li key={c.id} className="border-b border-line last:border-b-0">
                  <Link href={campaignPath(orgId, c.id)} className="flex min-h-14 items-center gap-3 px-4 py-3 hover:bg-canvas sm:px-5">
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium break-words text-ink">{c.name}</span>
                      <span className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-soft">
                        <Badge tone={STATUS_TONES[c.status]}>{CAMPAIGN_STATUS_LABELS[c.status]}</Badge>
                        <span>{CAMPAIGN_CHANNEL_LABELS[c.channel]}</span>
                        <span>{formatDate(c.createdAt)}</span>
                      </span>
                    </span>
                    <ForwardIcon className="size-4 shrink-0 text-ink-soft" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState compact icon={<MailIcon />} title="עוד אין קמפיינים" description="קמפיין שולח הודעת שיווק לסגמנט, דרך תור השליחה של המערכת." className="border-t border-line" />
          )}
        </Card>
        {writer ? (
          <Card aria-labelledby="campaign-new">
            <CardHeader id="campaign-new" title="קמפיין חדש" />
            <CardBody>
              <CampaignForm
                orgId={orgId}
                segments={segments.map((s) => ({ value: s.id, label: `${s.name} (${SEGMENT_OBJECT_LABELS[s.objectType]})` }))}
                templates={templates}
              />
            </CardBody>
          </Card>
        ) : null}
      </div>
    </>
  );
}
