import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { canApproveCampaigns, canReadCampaigns, canWriteCampaigns } from "@/features/campaigns/model";
import { campaignTemplateOptions } from "@/features/campaigns/queries";
import { listSegments } from "@/features/segments/queries";
import { SequenceControls, UnenrollButton } from "@/features/sequences/components/sequence-controls";
import { SequenceForm } from "@/features/sequences/components/sequence-form";
import {
  SEQUENCE_ENROLLMENT_LABELS,
  SEQUENCE_STATUS_LABELS,
  SEQUENCE_STATUS_TONES,
  SEQUENCE_STOP_LABELS,
  stepSummary,
} from "@/features/sequences/model";
import { sequencesPath } from "@/features/sequences/paths";
import { getSequence, listEnrollments } from "@/features/sequences/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { getMyDeniedPermissions } from "@/features/custom-roles/queries";
import { getMyPermissions } from "@/features/permissions/queries";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { formatDateTime } from "@/lib/format";
import { isUuid } from "@/lib/paths";
import { recordTypeNames } from "@/lib/record-types";

export const metadata: Metadata = { title: "רצף" };

type Props = { params: Promise<{ orgId: string; sequenceId: string }> };

/** CMP-04: one sequence: its steps, its state, enrolling records, and who is in it. */
export default async function SequencePage({ params }: Props) {
  const { orgId, sequenceId } = await params;
  if (!isUuid(sequenceId)) notFound();
  const [context, granted, denied] = await Promise.all([getOrgContext(orgId), getMyPermissions(orgId), getMyDeniedPermissions(orgId)]);
  if (!canReadCampaigns(context.role, granted, denied)) notFound();
  const sequence = await getSequence(orgId, sequenceId);
  if (!sequence) notFound();
  const [inPlan, terms] = await Promise.all([orgHasFeature(orgId, "campaigns"), getOrgTerms(orgId)]);
  const writer = canWriteCampaigns(context.role, context.canWrite, granted, denied) && inPlan;
  const manager = canApproveCampaigns(context.role) && context.canWrite;
  const draft = sequence.status === "draft";
  const [templates, segments, enrollments] = await Promise.all([
    campaignTemplateOptions(orgId),
    writer && sequence.status === "active" ? listSegments(orgId) : Promise.resolve([]),
    listEnrollments(orgId, sequence),
  ]);
  const templateName = (id: string) => templates.find((t) => t.value === id)?.label ?? "תבנית שאינה זמינה";
  const objectLabels = { lead: recordTypeNames("lead", terms).plural, contact: recordTypeNames("contact", terms).plural };

  return (
    <>
      <PageHeader title={sequence.name} back={{ href: sequencesPath(orgId), label: "רצפים" }} description={objectLabels[sequence.objectType]} />
      <div className="space-y-5">
        <Card aria-labelledby="sequence-state">
          <CardHeader id="sequence-state" title="מצב" />
          <CardBody className="space-y-3">
            <p className="flex flex-wrap items-center gap-2 text-md">
              <Badge tone={SEQUENCE_STATUS_TONES[sequence.status]}>{SEQUENCE_STATUS_LABELS[sequence.status]}</Badge>
              {sequence.activatedAt ? <span className="text-ink-soft">הופעל: {formatDateTime(sequence.activatedAt)}</span> : null}
              <span className="text-ink-soft">
                פעילים {enrollments.counts.active.toLocaleString("he-IL")} · הסתיימו {enrollments.counts.completed.toLocaleString("he-IL")} · נעצרו{" "}
                {enrollments.counts.stopped.toLocaleString("he-IL")}
              </span>
            </p>
            {!draft ? (
              <ol className="list-decimal space-y-1 ps-5 text-md text-ink">
                {sequence.steps.map((step, i) => (
                  <li key={i}>{stepSummary(step, templateName)}</li>
                ))}
              </ol>
            ) : null}
            <SequenceControls
              orgId={orgId}
              sequenceId={sequenceId}
              status={sequence.status}
              objectType={sequence.objectType}
              canWrite={writer}
              canManage={manager && inPlan}
              canEnroll={writer}
              segments={segments.filter((s) => s.objectType === sequence.objectType).map((s) => ({ value: s.id, label: s.name }))}
            />
          </CardBody>
        </Card>
        {draft && writer ? (
          <Card aria-labelledby="sequence-edit">
            <CardHeader id="sequence-edit" title="פרטי הרצף" />
            <CardBody>
              <SequenceForm
                orgId={orgId}
                sequenceId={sequenceId}
                templates={templates}
                objectLabels={objectLabels}
                initial={{ name: sequence.name, objectType: sequence.objectType, stopOnReply: sequence.stopOnReply, stopOnStatus: sequence.stopOnStatus, steps: sequence.steps }}
              />
            </CardBody>
          </Card>
        ) : null}
        {!draft ? (
          <Card aria-labelledby="sequence-enrollments">
            <CardHeader id="sequence-enrollments" title="רשומות ברצף" />
            {enrollments.rows.length > 0 ? (
              <ul className="border-t border-line">
                {enrollments.rows.map((e) => (
                  <li key={e.id} className="flex min-h-12 flex-wrap items-center gap-3 border-b border-line px-4 py-2 last:border-b-0 sm:px-5">
                    <span className="min-w-0 flex-1 break-words text-ink">{e.recordName}</span>
                    <span className="text-sm text-ink-soft">
                      {SEQUENCE_ENROLLMENT_LABELS[e.status] ?? e.status}
                      {e.status === "stopped" && e.stopReason ? `: ${SEQUENCE_STOP_LABELS[e.stopReason] ?? e.stopReason}` : ""}
                      {e.status === "active" ? ` · שלב ${Math.min(e.stepIndex + 1, sequence.steps.length)} מתוך ${sequence.steps.length}` : ""}
                    </span>
                    {e.status === "active" && writer ? <UnenrollButton orgId={orgId} sequenceId={sequenceId} enrollmentId={e.id} name={e.recordName} /> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="border-t border-line px-4 py-3 text-sm text-ink-soft sm:px-5">עוד לא נרשמו רשומות לרצף.</p>
            )}
          </Card>
        ) : null}
      </div>
    </>
  );
}
