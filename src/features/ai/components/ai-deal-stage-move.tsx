"use client";

import { useState, type ReactNode } from "react";

import { isMoveRefusal } from "@/features/custom-fields/required-move";
import { RequiredFieldsDialog, type RequiredAsk } from "@/features/custom-fields/components/required-fields-dialog";
import { entersWon, type CloseWindowSetup } from "@/features/deals/close-window";
import { DealWonDialog, type WonTarget } from "@/features/deals/components/deal-won-dialog";
import { moveRecordAction } from "@/features/record-move/actions";
import type { StageKind } from "@/lib/database.types";
import { parseMoneyToAgorot } from "@/lib/format";

import { applyExtractedFieldsAction } from "../extract-actions";
import { AI_EXTRACT_TEXTS, type AiExtractKind, type ExtractProposal, type StageTarget } from "../extract-ai";

/** The deal page's facts a stage move needs (the close window opens on a move into a won stage). */
export type AiDealContext = {
  name: string;
  amountAgorot: number;
  ownerId: string | null;
  stageKind: StageKind | null;
  closeWindow: CloseWindowSetup | null;
};

export type ApplyOutcome = { ok: true; message: string | null } | { ok: false; message: string };

/**
 * Owner (737) ב: a deal's stage proposed by the AI moves only through the path a person's move takes: a won stage opens
 * the close window (DEAL-04), any other goes through moveRecordAction (FLD-09's required fields, DEAL-05, the loss
 * reason, which stays optional); a refusal that asks for fields opens RequiredFieldsDialog, any other is shown as is.
 */
export function useAiDealStageMove(orgId: string, dealId: string, deal: AiDealContext | undefined) {
  const [won, setWon] = useState<WonTarget | null>(null);
  const [ask, setAsk] = useState<RequiredAsk | null>(null);
  const [moved, setMoved] = useState<string | null>(null);

  async function move(stage: StageTarget, amountAgorot: number | null): Promise<ApplyOutcome> {
    if (deal && entersWon(deal.stageKind, stage.kind)) {
      if (!deal.closeWindow) return { ok: false, message: AI_EXTRACT_TEXTS.stageWonNoWindow };
      setWon({ dealId, dealName: deal.name, stageId: stage.id, stageName: stage.name, amountAgorot: amountAgorot ?? deal.amountAgorot, ownerId: deal.ownerId });
      return { ok: true, message: null };
    }
    const result = await moveRecordAction(orgId, "deal", dealId, stage.id, null, null);
    if (isMoveRefusal(result)) {
      setAsk({
        object: "deal",
        description: `העסקה ${deal?.name ?? ""} עוברת לשלב ${stage.name}`.replace(/\s+/g, " "),
        fields: result.missing,
        save: (formData) => moveRecordAction(orgId, "deal", dealId, stage.id, null, formData),
        onSaved: () => setMoved(AI_EXTRACT_TEXTS.stageMoved(stage.name)),
      });
      return { ok: true, message: null };
    }
    return result.ok ? { ok: true, message: AI_EXTRACT_TEXTS.stageMoved(stage.name) } : { ok: false, message: result.message };
  }

  const dialogs: ReactNode = (
    <>
      {won && deal?.closeWindow ? (
        <DealWonDialog orgId={orgId} target={won} setup={deal.closeWindow} onClose={() => setWon(null)} onDone={(target) => setMoved(AI_EXTRACT_TEXTS.stageMoved(target.stageName))} />
      ) : null}
      <RequiredFieldsDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );

  return { move, dialogs, moved };
}

/** What a save did: the proposal keys now saved (or handed to a window), and a message (an error when not ok). */
export type ProposalsSaved = { ok: boolean; message: string | null; saved: string[] };

/**
 * The ticked proposals saved: the field values first through AI-05's apply action (so a stage that requires them finds
 * them filled), then a deal's stage through `move`. Nothing ticked = nothing sent.
 */
export async function applyAiProposals(
  orgId: string,
  kind: AiExtractKind,
  recordId: string,
  proposals: ExtractProposal[],
  picked: Set<string>,
  move: ((stage: StageTarget, amountAgorot: number | null) => Promise<ApplyOutcome>) | null,
): Promise<ProposalsSaved> {
  const chosen = proposals.filter((p) => picked.has(p.key));
  const stageProposal = kind === "deal" && move ? chosen.find((p) => p.stage) : undefined;
  const plain = chosen.filter((p) => !p.stage);
  const values = Object.fromEntries(plain.map((p) => [p.key, p.proposed]));
  const saved: string[] = [];
  const messages: string[] = [];
  if (plain.length > 0) {
    const result = await applyExtractedFieldsAction(orgId, kind, recordId, values);
    if (!result.ok) return { ok: false, message: result.message, saved };
    saved.push(...plain.map((p) => p.key));
    messages.push(result.message ?? AI_EXTRACT_TEXTS.saved);
  }
  if (stageProposal?.stage && move) {
    const amount = typeof values.amount === "string" ? parseMoneyToAgorot(values.amount) : null;
    const moved = await move(stageProposal.stage, amount);
    if (!moved.ok) return { ok: false, message: [...messages, moved.message].join(" "), saved };
    saved.push(stageProposal.key);
    if (moved.message) messages.push(moved.message);
  }
  return { ok: true, message: messages.join(" ") || null, saved };
}
