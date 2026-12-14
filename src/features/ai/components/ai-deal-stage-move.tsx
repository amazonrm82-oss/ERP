"use client";

import { useState, type ReactNode } from "react";

import { isMoveRefusal } from "@/features/custom-fields/required-move";
import { RequiredFieldsDialog, type RequiredAsk } from "@/features/custom-fields/components/required-fields-dialog";
import type { LossReasonOption } from "@/features/deal-loss-reasons/queries";
import { entersWon, type CloseWindowSetup } from "@/features/deals/close-window";
import { DealLossDialog, type LossTarget } from "@/features/deals/components/deal-loss-dialog";
import { DealWonDialog, type WonTarget } from "@/features/deals/components/deal-won-dialog";
import { moveRecordAction } from "@/features/record-move/actions";
import type { TermForms } from "@/features/terminology/terms";
import type { StageKind } from "@/lib/database.types";
import { parseMoneyToAgorot } from "@/lib/format";

import { applyExtractedFieldsAction } from "../extract-actions";
import { AI_EXTRACT_TEXTS, type AiExtractKind, type ExtractProposal, type StageTarget } from "../extract-ai";

/** The deal page's facts a stage move needs (the close window opens on a move into a won stage, the loss question on a lost one). */
export type AiDealContext = {
  name: string;
  amountAgorot: number;
  ownerId: string | null;
  stageKind: StageKind | null;
  closeWindow: CloseWindowSetup | null;
  // DEAL-03: the active loss reasons and the deal's answers today (the loss question's defaults)
  lossReasons: LossReasonOption[];
  competitor: string | null;
  lossReason: LossReasonOption | null;
  // FLD-10: the business's word for a deal
  term: TermForms;
};

// waiting: a window opened (the close window or the required fields); the move counts only when that window saves
export type ApplyOutcome = { ok: true; message: string | null; waiting?: boolean } | { ok: false; message: string };

/** A stage move: `onSaved` runs once the move really happened (at once, or when its window saved). */
export type StageMove = (stage: StageTarget, amountAgorot: number | null, onSaved?: () => void) => Promise<ApplyOutcome>;

/**
 * Owner (737) ב: a deal's stage proposed by the AI moves only through the path a person's move takes: a won stage opens
 * the close window (DEAL-04), any other goes through moveRecordAction (FLD-09's required fields, DEAL-05); a refusal that
 * asks for fields opens RequiredFieldsDialog, any other is shown as is. A move into a lost stage then asks why and to
 * whom (DEAL-03, the board's DealLossDialog; both answers optional). Without the deal page's facts nothing moves (review:
 * a won stage must never skip the close window).
 */
export function useAiDealStageMove(orgId: string, dealId: string, deal: AiDealContext | undefined) {
  const [won, setWon] = useState<{ target: WonTarget; onSaved?: () => void } | null>(null);
  const [ask, setAsk] = useState<RequiredAsk | null>(null);
  const [loss, setLoss] = useState<LossTarget | null>(null);
  const [moved, setMoved] = useState<string | null>(null);

  const movedText = (name: string) => AI_EXTRACT_TEXTS.stageMoved(name, deal?.term);

  const move: StageMove = async (stage, amountAgorot, onSaved) => {
    if (!deal) return { ok: false, message: AI_EXTRACT_TEXTS.stageWonNoWindow() };
    if (entersWon(deal.stageKind, stage.kind)) {
      if (!deal.closeWindow) return { ok: false, message: AI_EXTRACT_TEXTS.stageWonNoWindow(deal.term) };
      setWon({
        target: { dealId, dealName: deal.name, stageId: stage.id, stageName: stage.name, amountAgorot: amountAgorot ?? deal.amountAgorot, ownerId: deal.ownerId },
        onSaved,
      });
      return { ok: true, message: null, waiting: true };
    }
    // DEAL-03: the loss question comes after the move, as on the board
    // fromWindow: the move saved in the required-fields window, later than this call; its notice is shown apart
    const afterMove = (fromWindow: boolean) => {
      if (fromWindow) setMoved(movedText(stage.name));
      onSaved?.();
      if (stage.kind === "lost") setLoss({ dealId, dealName: deal.name, competitor: deal.competitor, lossReason: deal.lossReason });
    };
    const result = await moveRecordAction(orgId, "deal", dealId, stage.id, null, null);
    if (isMoveRefusal(result)) {
      setAsk({
        object: "deal",
        description: AI_EXTRACT_TEXTS.stageMoving(deal.name, stage.name, deal.term),
        fields: result.missing,
        save: (formData) => moveRecordAction(orgId, "deal", dealId, stage.id, null, formData),
        onSaved: () => afterMove(true),
      });
      return { ok: true, message: null, waiting: true };
    }
    if (!result.ok) return { ok: false, message: result.message };
    afterMove(false);
    return { ok: true, message: movedText(stage.name) };
  };

  const dialogs: ReactNode = (
    <>
      {won && deal?.closeWindow ? (
        <DealWonDialog
          orgId={orgId}
          target={won.target}
          setup={deal.closeWindow}
          onClose={() => setWon(null)}
          onDone={(target) => {
            setMoved(movedText(target.stageName));
            won.onSaved?.();
          }}
        />
      ) : null}
      <RequiredFieldsDialog ask={ask} onClose={() => setAsk(null)} />
      {deal ? <DealLossDialog orgId={orgId} target={loss} reasons={deal.lossReasons} onClose={() => setLoss(null)} /> : null}
    </>
  );

  // a new proposal or a new save starts without the last move's notice
  const clearMoved = () => setMoved(null);

  return { move: deal ? move : null, dialogs, moved, clearMoved };
}

/**
 * What a save did: the proposal keys now saved, the keys whose window is open (saved only when it saves: `onLaterSaved`
 * then gets the key), and a message (an error when not ok).
 */
export type ProposalsSaved = { ok: boolean; message: string | null; saved: string[]; waiting: string[] };

/**
 * The ticked proposals saved: the field values first through AI-05's apply action (so a stage that requires them finds
 * them filled), then a deal's stage through `move`. Nothing ticked = nothing sent. A stage whose move opened a window
 * is not counted as saved: cancelling the window keeps the proposal.
 */
export async function applyAiProposals(
  orgId: string,
  kind: AiExtractKind,
  recordId: string,
  proposals: ExtractProposal[],
  picked: Set<string>,
  move: StageMove | null,
  onLaterSaved?: (key: string) => void,
): Promise<ProposalsSaved> {
  const chosen = proposals.filter((p) => picked.has(p.key));
  const stageProposal = kind === "deal" && move ? chosen.find((p) => p.stage) : undefined;
  const plain = chosen.filter((p) => !p.stage);
  const values = Object.fromEntries(plain.map((p) => [p.key, p.proposed]));
  const saved: string[] = [];
  const waiting: string[] = [];
  const messages: string[] = [];
  if (plain.length > 0) {
    const result = await applyExtractedFieldsAction(orgId, kind, recordId, values);
    if (!result.ok) return { ok: false, message: result.message, saved, waiting };
    saved.push(...plain.map((p) => p.key));
    messages.push(result.message ?? AI_EXTRACT_TEXTS.saved);
  }
  if (stageProposal?.stage && move) {
    const amount = typeof values.amount === "string" ? parseMoneyToAgorot(values.amount) : null;
    const key = stageProposal.key;
    let done = false;
    let returned = false;
    const moved = await move(stageProposal.stage, amount, () => {
      done = true;
      if (returned) onLaterSaved?.(key);
    });
    returned = true;
    if (!moved.ok) return { ok: false, message: [...messages, moved.message].join(" "), saved, waiting };
    if (done) saved.push(key);
    else if (moved.waiting) waiting.push(key);
    if (moved.message) messages.push(moved.message);
  }
  return { ok: true, message: messages.join(" ") || null, saved, waiting };
}
