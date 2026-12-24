"use client";

import { useEffect, useRef, useState, useTransition, type ComponentProps } from "react";

import { Button, buttonClasses } from "@/components/ui/button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { BoltIcon, FormIcon, UploadIcon } from "@/components/ui/icons";
import { ContactForm } from "@/features/contacts/components/contact-form";
import { LeadForm } from "@/features/leads/components/lead-form";

import { scanCardAction, scanDocumentAction } from "../card-scan-actions";
import {
  CARD_SCAN_JPEG_QUALITIES,
  CARD_SCAN_MAX_BYTES,
  CARD_SCAN_MAX_EDGE,
  CARD_SCAN_TEXTS,
  DOCUMENT_SCAN_TEXTS,
  cardScanPrefill,
  mergeTypedPrefill,
  scaledSize,
  scanTexts,
  type CardScanKind,
  type CardScanProposal,
  type ScanMode,
} from "../card-scan-ai";

/**
 * BIZ-06: the photo drawn to a canvas and sent as a JPEG (so a HEIC photo the browser can show is sent as JPEG too), its
 * long edge at most CARD_SCAN_MAX_EDGE, the quality lowered until it fits CARD_SCAN_MAX_BYTES, then the edge halved once.
 * The image stays in the browser's memory: nothing is stored. Null when the browser cannot read the photo.
 */
async function preparePhoto(file: File): Promise<Blob | null> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    for (const edge of [CARD_SCAN_MAX_EDGE, CARD_SCAN_MAX_EDGE / 2]) {
      const size = scaledSize(image.naturalWidth, image.naturalHeight, edge);
      if (size.width === 0) return null;
      const canvas = document.createElement("canvas");
      canvas.width = size.width;
      canvas.height = size.height;
      const context = canvas.getContext("2d");
      if (!context) return null;
      // a transparent PNG reads better on white
      context.fillStyle = "#fff";
      context.fillRect(0, 0, size.width, size.height);
      context.drawImage(image, 0, 0, size.width, size.height);
      for (const quality of CARD_SCAN_JPEG_QUALITIES) {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
        if (blob && blob.size <= CARD_SCAN_MAX_BYTES) return blob;
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

type PanelProps = {
  orgId: string;
  kind: CardScanKind;
  mode: ScanMode;
  onFill: (prefill: Record<string, string>) => void;
  onClose: () => void;
};

/**
 * BIZ-06: "סריקת כרטיס" / "סריקת מסמך". Take or pick a photo (the phone opens its camera), see it, read it with one AI
 * action, review the proposed fields (all ticked) and fill the create form with the ticked ones. Nothing is saved here.
 */
function ScanPanel({ orgId, kind, mode, onFill, onClose }: PanelProps) {
  const texts = scanTexts(mode);
  const titleId = `scan-title-${mode}`;
  // the photo and its preview address; the address lives only while it is shown (revoked when replaced or unmounted)
  const [photo, setPhotoState] = useState<{ blob: Blob; url: string } | null>(null);
  const [proposals, setProposals] = useState<CardScanProposal[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [preparing, startPreparing] = useTransition();
  const [reading, startReading] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const shownUrl = useRef<string | null>(null);

  function setPhoto(blob: Blob | null) {
    if (shownUrl.current) URL.revokeObjectURL(shownUrl.current);
    const url = blob ? URL.createObjectURL(blob) : null;
    shownUrl.current = url;
    setPhotoState(blob && url ? { blob, url } : null);
  }

  useEffect(
    () => () => {
      if (shownUrl.current) URL.revokeObjectURL(shownUrl.current);
    },
    [],
  );

  function reset() {
    setPhoto(null);
    setProposals(null);
    setPicked(new Set());
    setError(null);
    if (input.current) input.current.value = "";
  }

  function choose(file: File | undefined) {
    setProposals(null);
    setError(null);
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setPhoto(null);
      setError(texts.badType);
      return;
    }
    startPreparing(async () => {
      const prepared = await preparePhoto(file);
      setPhoto(prepared);
      if (!prepared) setError(texts.unreadable);
    });
  }

  function read() {
    if (!photo) return;
    setError(null);
    startReading(async () => {
      const form = new FormData();
      form.set("image", new File([photo.blob], mode === "document" ? "document.jpg" : "card.jpg", { type: "image/jpeg" }));
      const result = await (mode === "document" ? scanDocumentAction : scanCardAction)(orgId, kind, form);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      const found = result.data?.proposals ?? [];
      setProposals(found);
      setPicked(new Set(found.map((p) => p.key)));
    });
  }

  function fill() {
    if (!proposals) return;
    if (picked.size === 0) {
      setError(texts.nothingPicked);
      return;
    }
    onFill(cardScanPrefill(proposals, picked));
    reset();
    onClose();
  }

  return (
    <section aria-labelledby={titleId} className="space-y-3 rounded-md border border-line bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <h2 id={titleId} className="text-md font-semibold text-ink">
          {texts.title}
        </h2>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            reset();
            onClose();
          }}
        >
          {texts.close}
        </Button>
      </div>
      <p className="text-sm text-ink-soft">{texts.intro}</p>
      <div className="flex flex-wrap items-center gap-2">
        <label className={buttonClasses("secondary", "md", "cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent")}>
          <UploadIcon className="size-4" aria-hidden />
          {photo ? texts.repick : texts.pick}
          <input
            ref={input}
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            onChange={(event) => choose(event.target.files?.[0])}
          />
        </label>
        {photo ? (
          <Button onClick={read} loading={reading} disabled={reading || preparing}>
            {reading ? texts.reading : texts.read}
          </Button>
        ) : null}
      </div>
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element -- a local preview of the photo (a blob address), never stored
        <img src={photo.url} alt={texts.preview} className="max-h-48 max-w-full rounded-md border border-line object-contain" />
      ) : null}
      <FormError message={error} />
      {proposals && proposals.length > 0 ? (
        <fieldset className="space-y-3">
          <legend className="mb-2 text-sm text-ink-soft">{texts.replaces}</legend>
          {proposals.map((p) => (
            // the row of the ui Checkbox, with the value shown left to right for a phone or an email (review L4)
            <label key={p.key} className="flex items-start gap-3">
              <input
                type="checkbox"
                className="mt-0.5 size-5 shrink-0 rounded-sm border-line-control accent-[var(--color-accent)]"
                checked={picked.has(p.key)}
                onChange={(event) => {
                  const next = new Set(picked);
                  if (event.target.checked) next.add(p.key);
                  else next.delete(p.key);
                  setPicked(next);
                }}
              />
              <span className="min-w-0">
                <span className="block text-md text-ink">{p.label}</span>
                <span className="block text-sm break-words text-ink-soft" dir={p.ltr ? "ltr" : undefined}>
                  {p.value}
                </span>
              </span>
            </label>
          ))}
          <Button onClick={fill}>{texts.fill}</Button>
        </fieldset>
      ) : null}
    </section>
  );
}

type ScanPanelsProps = {
  orgId: string;
  kind: CardScanKind;
  onFill: (prefill: Record<string, string>) => void;
  /** BIZ-06 (746 ב): opened from the "+" menu, that scan starts open */
  startOpen?: ScanMode | null;
};

/**
 * BIZ-06: the two scan buttons ("סריקת כרטיס", "סריקת מסמך") side by side; one panel open at a time, the other button
 * hidden while it is open. A fresh panel each time it opens (nothing kept from an earlier photo).
 */
export function ScanPanels({ orgId, kind, onFill, startOpen = null }: ScanPanelsProps) {
  const [open, setOpen] = useState<ScanMode | null>(startOpen);
  if (open) return <ScanPanel key={open} orgId={orgId} kind={kind} mode={open} onFill={onFill} onClose={() => setOpen(null)} />;
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" onClick={() => setOpen("card")} aria-expanded={false}>
        <BoltIcon className="size-4" aria-hidden />
        {CARD_SCAN_TEXTS.open}
      </Button>
      <Button variant="secondary" onClick={() => setOpen("document")} aria-expanded={false}>
        <FormIcon className="size-4" aria-hidden />
        {DOCUMENT_SCAN_TEXTS.open}
      </Button>
    </div>
  );
}

type FillState = { round: number; prefill: Record<string, string> | undefined; filled: boolean };

/**
 * The scan's result filling the create form: the form is mounted again with what the person already typed in it and the
 * ticked values over it as its prefill (FormGuard then treats it as unsaved).
 */
function nextFill(frame: HTMLDivElement | null, scanned: Record<string, string>) {
  const form = frame?.querySelector("form");
  const typed = form ? [...new FormData(form).entries()] : [];
  // review L2: a checkbox the person left clear stays clear (FormData leaves it out); disabled ones (a hidden conditional
  // field) are not the person's
  const boxes = form ? [...form.querySelectorAll<HTMLInputElement>('input[type="checkbox"][name]')].filter((box) => !box.disabled) : [];
  const ticked = new Set(boxes.filter((box) => box.checked).map((box) => box.name));
  const unchecked = [...new Set(boxes.filter((box) => !ticked.has(box.name)).map((box) => box.name))];
  const prefill = mergeTypedPrefill(typed, scanned, unchecked);
  return (s: FillState): FillState => ({ round: s.round + 1, prefill, filled: true });
}

const NO_FILL: FillState = { round: 0, prefill: undefined, filled: false };

type LeadProps = ComponentProps<typeof LeadForm> & { scan: boolean; scanOpen?: ScanMode | null };

/** BIZ-06: the new-lead form with "סריקת כרטיס" and "סריקת מסמך" above it (`scan` = AI is on and open in the business). */
export function ScannableLeadForm({ scan, scanOpen = null, ...props }: LeadProps) {
  const frame = useRef<HTMLDivElement>(null);
  const [fill, setFill] = useState<FillState>(NO_FILL);
  return (
    <div className="space-y-4">
      {scan ? <ScanPanels orgId={props.orgId} kind="lead" startOpen={scanOpen} onFill={(scanned) => setFill(nextFill(frame.current, scanned))} /> : null}
      {fill.filled ? <FormNotice message={CARD_SCAN_TEXTS.filled} /> : null}
      <div ref={frame}>
        <LeadForm key={fill.round} {...props} prefill={fill.prefill ?? props.prefill} />
      </div>
    </div>
  );
}

type ContactProps = ComponentProps<typeof ContactForm> & { scan: boolean; scanOpen?: ScanMode | null };

/** BIZ-06: the new-contact form with "סריקת כרטיס" and "סריקת מסמך" above it. */
export function ScannableContactForm({ scan, scanOpen = null, ...props }: ContactProps) {
  const frame = useRef<HTMLDivElement>(null);
  const [fill, setFill] = useState<FillState>(NO_FILL);
  return (
    <div className="space-y-4">
      {scan ? <ScanPanels orgId={props.orgId} kind="contact" startOpen={scanOpen} onFill={(scanned) => setFill(nextFill(frame.current, scanned))} /> : null}
      {fill.filled ? <FormNotice message={CARD_SCAN_TEXTS.filled} /> : null}
      <div ref={frame}>
        <ContactForm key={fill.round} {...props} prefill={fill.prefill ?? props.prefill} />
      </div>
    </div>
  );
}
