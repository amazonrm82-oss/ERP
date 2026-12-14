import Link from "next/link";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import type { MembershipRole } from "@/lib/database.types";
import { isAdminRole } from "@/features/settings/permissions";
import { serverLog } from "@/lib/log-server";

import { listExtractNotes } from "../extract-server";

import { aiSettingsPath } from "../paths";
import { getAiAvailability, getAiEnabled } from "../queries";
import type { AiRecordKind } from "../record-ai";
import { AI_RECORD_TEXTS, aiNotYetText } from "../texts";

import { AiCallNotesPanel } from "./ai-call-notes-panel";
import type { AiDealContext } from "./ai-deal-stage-move";
import { AiExtractPanel } from "./ai-extract-panel";
import { AiSummaryButton } from "./ai-summary-button";

type Props = {
  orgId: string;
  kind: AiRecordKind;
  recordId: string;
  role: MembershipRole;
  canWrite: boolean;
  // AI-05: whose private notes may be offered as a source
  userId: string;
  // AI-05 (review L5): the extraction panel shows only to someone who may edit the record (the database decides again)
  canEdit?: boolean;
  // review L8: the note labels' dates in the business's zone
  timeZone: string;
  // owner (737) ב: the deal page's facts for a proposed stage move (the close window, the current stage's kind)
  deal?: AiDealContext;
};

const linkClass = "font-medium text-accent underline underline-offset-4 hover:text-accent-strong";

/**
 * AI-03 / AI-05 / AIX-07: the record's AI helper card (lead, contact, deal; field extraction on all three since (737) ב). Nothing for a viewer or a person who cannot write (the
 * database refuses them a credit anyway); while AI is off it shows only to owners and admins, with the way to switch it
 * on. Every action runs with the person's own session and nothing it answers is saved by itself.
 */
export async function AiRecordCard({ orgId, kind, recordId, role, canWrite, userId, canEdit = false, timeZone, deal }: Props) {
  if (!canWrite || role === "viewer") return null;
  const enabled = await getAiEnabled(orgId);
  if (!enabled) {
    if (!isAdminRole(role)) return null;
    return (
      <Card aria-labelledby="ai-card-title" className="print:hidden">
        <CardHeader id="ai-card-title" title={AI_RECORD_TEXTS.cardTitle} />
        <CardBody className="space-y-2 text-sm text-ink-soft">
          <p>{AI_RECORD_TEXTS.offForAdmin}</p>
          <Link href={aiSettingsPath(orgId)} className={linkClass}>
            {AI_RECORD_TEXTS.offLink}
          </Link>
        </CardBody>
      </Card>
    );
  }
  // (714) ב: until the AI subprocessor entry is in force the card says when AI opens instead of failing on a press
  const availability = await safeAvailability(orgId);
  if (availability && !availability.inForce) {
    return (
      <Card aria-labelledby="ai-card-title" className="print:hidden">
        <CardHeader id="ai-card-title" title={AI_RECORD_TEXTS.cardTitle} />
        <CardBody className="text-sm text-ink-soft">
          <p role="status">{aiNotYetText(availability.opensOn)}</p>
        </CardBody>
      </Card>
    );
  }
  return (
    <Card aria-labelledby="ai-card-title" className="print:hidden">
      <CardHeader id="ai-card-title" title={AI_RECORD_TEXTS.cardTitle} />
      <CardBody className="space-y-5">
        <AiSummaryButton orgId={orgId} kind={kind} recordId={recordId} />
        {/* AI-05: field values from a message or a note (leads, contacts and, since (737) ב, deals) */}
        {canEdit ? <AiExtractPanel orgId={orgId} kind={kind} recordId={recordId} notes={await safeNotes(orgId, kind, recordId, userId, timeZone)} deal={deal} /> : null}
        {/* AIX-07 (722) ב: a call or meeting pasted or dictated, turned into a summary, tasks and field values to approve */}
        <AiCallNotesPanel orgId={orgId} kind={kind} recordId={recordId} canEdit={canEdit} deal={deal} />
      </CardBody>
    </Card>
  );
}

// review L6: a failed read of the notes never breaks the page; the panel then offers only the pasted text
async function safeNotes(orgId: string, kind: AiRecordKind, recordId: string, userId: string, timeZone: string) {
  try {
    return await listExtractNotes(orgId, kind, recordId, userId, timeZone);
  } catch {
    await serverLog("warn", "ai.extract_notes_failed", { org_id: orgId });
    return [];
  }
}

// a failed read never breaks the page; the card then shows as before (the database refuses a credit anyway)
async function safeAvailability(orgId: string) {
  try {
    return await getAiAvailability();
  } catch {
    await serverLog("warn", "ai.availability_failed", { org_id: orgId });
    return null;
  }
}
