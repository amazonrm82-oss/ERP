import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { CampaignAbCard } from "@/features/campaigns/components/campaign-ab-card";
import { CampaignControls, EstimateView } from "@/features/campaigns/components/campaign-controls";
import { CampaignForm } from "@/features/campaigns/components/campaign-form";
import { CampaignReportCard } from "@/features/campaigns/components/campaign-report";
import { CAMPAIGN_CHANNEL_LABELS, CAMPAIGN_STATUS_LABELS, canApproveCampaigns, canReadCampaigns, canWriteCampaigns, STATUS_TONES } from "@/features/campaigns/model";
import { campaignsPath } from "@/features/campaigns/paths";
import { campaignTemplateOptions, getCampaign, getCampaignAbStatus, getCampaignReport } from "@/features/campaigns/queries";
import { SEGMENT_OBJECT_LABELS } from "@/features/segments/model";
import { listSegments } from "@/features/segments/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { getMyDeniedPermissions } from "@/features/custom-roles/queries";
import { getMyPermissions } from "@/features/permissions/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatDateTime, zoneDate, zoneTime } from "@/lib/format";
import { isUuid } from "@/lib/paths";

export const metadata: Metadata = { title: "קמפיין" };

type Props = { params: Promise<{ orgId: string; campaignId: string }> };

/** CMP-01: one campaign: its draft, the preparation and estimate, the approval and the cancel; CMP-03: its report. */
export default async function CampaignPage({ params }: Props) {
  const { orgId, campaignId } = await params;
  if (!isUuid(campaignId)) notFound();
  const [context, granted, denied] = await Promise.all([getOrgContext(orgId), getMyPermissions(orgId), getMyDeniedPermissions(orgId)]);
  if (!canReadCampaigns(context.role, granted, denied)) notFound();
  const campaign = await getCampaign(orgId, campaignId);
  if (!campaign) notFound();
  const inPlan = await orgHasFeature(orgId, "campaigns");
  const writer = canWriteCampaigns(context.role, context.canWrite, granted, denied) && inPlan;
  const approver = canApproveCampaigns(context.role) && context.canWrite && inPlan;
  const draft = campaign.status === "draft";
  const [segments, templates] = draft && writer ? await Promise.all([listSegments(orgId), campaignTemplateOptions(orgId)]) : [[], []];
  const report = draft ? null : await getCampaignReport(orgId, campaignId);
  const abStatus = !draft && campaign.subjectB ? await getCampaignAbStatus(orgId, campaignId) : null;
  const zone = context.org.timeZone;
  const scheduledLocal = campaign.scheduledAt
    ? `${zoneDate(new Date(campaign.scheduledAt), zone)}T${zoneTime(new Date(campaign.scheduledAt), zone)}`
    : "";

  return (
    <>
      <PageHeader title={campaign.name} back={{ href: campaignsPath(orgId), label: "קמפיינים" }} description={`${CAMPAIGN_CHANNEL_LABELS[campaign.channel]}`} />
      <div className="space-y-5">
        <Card aria-labelledby="campaign-state">
          <CardHeader id="campaign-state" title="מצב" />
          <CardBody className="space-y-3">
            <p className="flex flex-wrap items-center gap-2 text-md">
              <Badge tone={STATUS_TONES[campaign.status]}>{CAMPAIGN_STATUS_LABELS[campaign.status]}</Badge>
              {campaign.scheduledAt ? <span className="text-ink-soft">מועד שליחה: {formatDateTime(campaign.scheduledAt)}</span> : null}
              {campaign.approvedAt ? <span className="text-ink-soft">אושר: {formatDateTime(campaign.approvedAt)}</span> : null}
              {campaign.cancelledAt ? <span className="text-ink-soft">בוטל: {formatDateTime(campaign.cancelledAt)}</span> : null}
            </p>
            {draft ? (
              <CampaignControls
                orgId={orgId}
                campaignId={campaignId}
                status={campaign.status}
                canWrite={writer}
                canApprove={approver}
                estimate={campaign.recipientsPreparedAt ? campaign.estimate : null}
              />
            ) : (
              <>
                {campaign.estimate ? <EstimateView estimate={campaign.estimate} /> : null}
                <CampaignControls orgId={orgId} campaignId={campaignId} status={campaign.status} canWrite={writer} canApprove={canApproveCampaigns(context.role)} estimate={null} />
              </>
            )}
          </CardBody>
        </Card>
        {abStatus?.test ? <CampaignAbCard orgId={orgId} campaignId={campaignId} status={abStatus} canPick={approver} /> : null}
        {report ? <CampaignReportCard report={report} limited={!canApproveCampaigns(context.role)} /> : null}
        {draft && writer ? (
          <Card aria-labelledby="campaign-edit">
            <CardHeader id="campaign-edit" title="פרטי הקמפיין" />
            <CardBody>
              <CampaignForm
                orgId={orgId}
                campaignId={campaignId}
                initial={{
                  name: campaign.name,
                  channel: campaign.channel,
                  segmentId: campaign.segmentId,
                  templateId: campaign.channel === "whatsapp" ? campaign.whatsappTemplateId : campaign.messageTemplateId,
                  scheduledAt: scheduledLocal,
                  attributionDays: campaign.attributionDays,
                  whatsappFields: campaign.whatsappFields,
                  subjectB: campaign.subjectB,
                  abShare: campaign.abShare,
                  abWaitHours: campaign.abWaitHours,
                }}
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
