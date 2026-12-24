"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ComponentProps } from "react";

import { Button, ButtonLink, buttonClasses } from "@/components/ui/button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox } from "@/components/ui/field";
import { BoltIcon, FormIcon, UploadIcon } from "@/components/ui/icons";
import { addNoteAction } from "@/features/activities/actions";
import { ContactForm } from "@/features/contacts/components/contact-form";
import { uploadFiles } from "@/features/files/upload-client";
import { LeadForm } from "@/features/leads/components/lead-form";
import { paths } from "@/lib/paths";

import { scanCardAction, scanDocumentAction } from "../card-scan-actions";
import {
  CARD_SCAN_JPEG_QUALITIES,
  CARD_SCAN_MAX_BYTES,
  CARD_SCAN_MAX_EDGE,
  AFTER_SAVE_TEXTS,
  CARD_SCAN_TEXTS,
  DOCUMENT_SCAN_TEXTS,
  cardScanNote,
  cardScanPrefill,
  scanNoteBody,
  mergeTypedPrefill,
  scaledSize,
  scanTexts,
  type CardScanKind,
  type CardScanProposal,
  type ScanMode,
} from "../card-scan-ai";
import { DOCUMENT_SCAN_PAGE_MAX_BYTES, DOCUMENT_SCAN_PDF_MAX_BYTES } from "../pdf-limits";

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
  onFill: (prefill: Record<string, string>, after: AfterSave) => void;
  onClose: () => void;
};

/** BIZ-06 completion: what may be done right after the save: a contact's inquiry note (868 ב), the scanned file (867 ב). */
export type AfterSave = { note: string | null; file: File | null };

/**
 * (867) ב: a PDF chosen in the browser (up to 10 MB) is cut here to a one-page PDF of its first page (pdf-lib, loaded only
 * now); that page is what is sent. Null when it cannot be read.
 */
async function preparePdf(file: File): Promise<{ page: Blob; pages: number } | "too_large" | "page_too_large" | null> {
  if (file.size > DOCUMENT_SCAN_PDF_MAX_BYTES) return "too_large";
  // pdf-lib is loaded only now, so the create page does not carry it
  const { firstPagePdf } = await import("../pdf-first-page");
  const cut = await firstPagePdf(new Uint8Array(await file.arrayBuffer()));
  if (!cut) return null;
  if (cut.bytes.length > DOCUMENT_SCAN_PAGE_MAX_BYTES) return "page_too_large";
  return { page: new Blob([cut.bytes as Uint8Array<ArrayBuffer>], { type: "application/pdf" }), pages: cut.pages };
}

/**
 * BIZ-06: "סריקת כרטיס" / "סריקת מסמך". Take or pick a photo (the phone opens its camera), see it, read it with one AI
 * action, review the proposed fields (all ticked) and fill the create form with the ticked ones. Nothing is saved here.
 */
function ScanPanel({ orgId, kind, mode, onFill, onClose }: PanelProps) {
  const texts = scanTexts(mode);
  const titleId = `scan-title-${mode}`;
  // the photo and its preview address; the address lives only while it is shown (revoked when replaced or unmounted)
  const [photo, setPhotoState] = useState<{ blob: Blob; url: string } | null>(null);
  // BIZ-06 completion: a PDF's first page (no preview), the person's original file (only attached if they choose), and
  // whether only page 1 of several was read
  const [pdf, setPdf] = useState<{ page: Blob; name: string; pages: number } | null>(null);
  const [original, setOriginal] = useState<File | null>(null);
  const [partial, setPartial] = useState(false);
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
    setPdf(null);
    setOriginal(null);
    setPartial(false);
    setProposals(null);
    setPicked(new Set());
    setError(null);
    if (input.current) input.current.value = "";
  }

  function choose(file: File | undefined) {
    setProposals(null);
    setPartial(false);
    setError(null);
    setPdf(null);
    setOriginal(null);
    if (!file) return;
    if (mode === "document" && file.type === "application/pdf") {
      setPhoto(null);
      startPreparing(async () => {
        const prepared = await preparePdf(file).catch(() => null);
        if (prepared === "too_large") return setError(DOCUMENT_SCAN_TEXTS.pdfTooLarge);
        if (prepared === "page_too_large") return setError(DOCUMENT_SCAN_TEXTS.pageTooLarge);
        if (!prepared) return setError(texts.unreadable);
        setPdf({ page: prepared.page, name: file.name, pages: prepared.pages });
        setOriginal(file);
      });
      return;
    }
    if (!file.type.startsWith("image/")) {
      setPhoto(null);
      setError(texts.badType);
      return;
    }
    startPreparing(async () => {
      const prepared = await preparePhoto(file);
      setPhoto(prepared);
      if (prepared && mode === "document") setOriginal(file);
      if (!prepared) setError(texts.unreadable);
    });
  }

  function read() {
    if (!photo && !pdf) return;
    setError(null);
    startReading(async () => {
      const form = new FormData();
      form.set(
        "image",
        pdf
          ? new File([pdf.page], "document.pdf", { type: "application/pdf" })
          : new File([photo!.blob], mode === "document" ? "document.jpg" : "card.jpg", { type: "image/jpeg" }),
      );
      const result = await (mode === "document" ? scanDocumentAction : scanCardAction)(orgId, kind, form);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      const found = result.data?.proposals ?? [];
      setPartial(result.data?.partial === true);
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
    onFill(cardScanPrefill(proposals, picked, kind), { note: cardScanNote(proposals, picked, kind), file: original });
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
          {photo || pdf ? texts.repick : texts.pick}
          <input
            ref={input}
            type="file"
            accept={mode === "document" ? "image/*,application/pdf" : "image/*"}
            // the document scan also picks files (a PDF), so the camera is offered, not forced
            capture={mode === "document" ? undefined : "environment"}
            className="sr-only"
            onChange={(event) => choose(event.target.files?.[0])}
          />
        </label>
        {photo || pdf ? (
          <Button onClick={read} loading={reading} disabled={reading || preparing}>
            {reading ? texts.reading : texts.read}
          </Button>
        ) : null}
      </div>
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element -- a local preview of the photo (a blob address), never stored
        <img src={photo.url} alt={texts.preview} className="max-h-48 max-w-full rounded-md border border-line object-contain" />
      ) : null}
      {pdf ? (
        <p className="text-sm text-ink-soft">
          {DOCUMENT_SCAN_TEXTS.pdfChosen} <span dir="auto">{pdf.name}</span>
          {pdf.pages > 1 ? ` ${DOCUMENT_SCAN_TEXTS.firstPage}` : null}
        </p>
      ) : null}
      <FormError message={error} />
      {proposals && partial ? <p className="text-sm text-ink-soft">{CARD_SCAN_TEXTS.partial}</p> : null}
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
  onFill: (prefill: Record<string, string>, after: AfterSave) => void;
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

type FillState = { round: number; prefill: Record<string, string> | undefined; filled: boolean; after: AfterSave };

/**
 * The scan's result filling the create form: the form is mounted again with what the person already typed in it and the
 * ticked values over it as its prefill (FormGuard then treats it as unsaved).
 */
function nextFill(frame: HTMLDivElement | null, scanned: Record<string, string>, after: AfterSave) {
  const form = frame?.querySelector("form");
  const typed = form ? [...new FormData(form).entries()] : [];
  // review L2: a checkbox the person left clear stays clear (FormData leaves it out); disabled ones (a hidden conditional
  // field) are not the person's
  const boxes = form ? [...form.querySelectorAll<HTMLInputElement>('input[type="checkbox"][name]')].filter((box) => !box.disabled) : [];
  const ticked = new Set(boxes.filter((box) => box.checked).map((box) => box.name));
  const unchecked = [...new Set(boxes.filter((box) => !ticked.has(box.name)).map((box) => box.name))];
  const prefill = mergeTypedPrefill(typed, scanned, unchecked);
  return (s: FillState): FillState => ({ round: s.round + 1, prefill, filled: true, after: { note: after.note ?? s.after.note, file: after.file ?? s.after.file } });
}

const NO_FILL: FillState = { round: 0, prefill: undefined, filled: false, after: { note: null, file: null } };

/**
 * BIZ-06 completion: the choices for right after the save. (868) ב a contact's inquiry text as a note, ticked by default;
 * (867) ב the scanned file attached to the record only when the person ticks it (unticked by default: it is never stored
 * otherwise). Both run with the person's own session through the ordinary note insert and upload path, then the record
 * opens; a failure keeps the person here with a link to the saved record.
 */
function useAfterSave(orgId: string, kind: CardScanKind, after: AfterSave) {
  const router = useRouter();
  const [noteOn, setNoteOn] = useState(true);
  const [fileOn, setFileOn] = useState(false);
  const [problems, setProblems] = useState<{ messages: string[]; href: string } | null>(null);
  const pending = after.note !== null || after.file !== null;

  async function created(id: string, query = "") {
    const subject = { kind, id } as const;
    const href = `${kind === "lead" ? paths.lead(orgId, id) : paths.contact(orgId, id)}${query}`;
    const messages: string[] = [];
    if (after.note !== null && noteOn) {
      const form = new FormData();
      form.set("type", "note");
      form.set("body", scanNoteBody(after.note));
      const saved = await addNoteAction(orgId, subject, null, form).catch(() => null);
      if (!saved || !saved.ok) messages.push(saved && !saved.ok ? saved.message : AFTER_SAVE_TEXTS.noteFailed);
    }
    if (after.file !== null && fileOn) {
      messages.push(...(await uploadFiles(orgId, subject, [after.file]).catch(() => [AFTER_SAVE_TEXTS.failed])));
    }
    if (messages.length > 0) setProblems({ messages, href });
    else router.push(href);
  }

  const panel = pending ? (
    <div className="space-y-2 rounded-md border border-line bg-surface p-3">
      {after.note !== null ? (
        <div className="space-y-1">
          <Checkbox label={AFTER_SAVE_TEXTS.note} checked={noteOn} onChange={(event) => setNoteOn(event.target.checked)} />
          <p className="ps-8 text-sm break-words text-ink-soft">{after.note}</p>
        </div>
      ) : null}
      {after.file !== null ? (
        <Checkbox
          label={AFTER_SAVE_TEXTS.attach}
          hint={after.file.name}
          checked={fileOn}
          onChange={(event) => setFileOn(event.target.checked)}
        />
      ) : null}
    </div>
  ) : null;

  const failure = problems ? (
    <div className="space-y-2">
      <FormError message={`${AFTER_SAVE_TEXTS.failed} ${problems.messages.join(" ")}`} />
      <ButtonLink href={problems.href} variant="secondary">
        {AFTER_SAVE_TEXTS.open}
      </ButtonLink>
    </div>
  ) : null;

  return { pending, panel, failure, created };
}

type LeadProps = ComponentProps<typeof LeadForm> & { scan: boolean; scanOpen?: ScanMode | null };

/** BIZ-06: the new-lead form with "סריקת כרטיס" and "סריקת מסמך" above it (`scan` = AI is on and open in the business). */
export function ScannableLeadForm({ scan, scanOpen = null, ...props }: LeadProps) {
  const frame = useRef<HTMLDivElement>(null);
  const [fill, setFill] = useState<FillState>(NO_FILL);
  const afterSave = useAfterSave(props.orgId, "lead", fill.after);
  return (
    <div className="space-y-4">
      {scan ? <ScanPanels orgId={props.orgId} kind="lead" startOpen={scanOpen} onFill={(scanned, after) => setFill(nextFill(frame.current, scanned, after))} /> : null}
      {fill.filled ? <FormNotice message={CARD_SCAN_TEXTS.filled} /> : null}
      {afterSave.panel}
      {afterSave.failure}
      <div ref={frame}>
        <LeadForm
          key={fill.round}
          {...props}
          prefill={fill.prefill ?? props.prefill}
          onCreated={afterSave.pending ? (id) => void afterSave.created(id) : props.onCreated}
        />
      </div>
    </div>
  );
}

type ContactProps = ComponentProps<typeof ContactForm> & { scan: boolean; scanOpen?: ScanMode | null };

/** BIZ-06: the new-contact form with "סריקת כרטיס" and "סריקת מסמך" above it. */
export function ScannableContactForm({ scan, scanOpen = null, ...props }: ContactProps) {
  const frame = useRef<HTMLDivElement>(null);
  const [fill, setFill] = useState<FillState>(NO_FILL);
  const afterSave = useAfterSave(props.orgId, "contact", fill.after);
  return (
    <div className="space-y-4">
      {scan ? <ScanPanels orgId={props.orgId} kind="contact" startOpen={scanOpen} onFill={(scanned, after) => setFill(nextFill(frame.current, scanned, after))} /> : null}
      {fill.filled ? <FormNotice message={CARD_SCAN_TEXTS.filled} /> : null}
      {afterSave.panel}
      {afterSave.failure}
      <div ref={frame}>
        <ContactForm
          key={fill.round}
          {...props}
          prefill={fill.prefill ?? props.prefill}
          onCreated={afterSave.pending ? ({ id, channelsFailed }) => void afterSave.created(id, channelsFailed ? "?channels=failed" : "") : props.onCreated}
        />
      </div>
    </div>
  );
}
