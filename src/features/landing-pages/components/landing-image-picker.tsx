"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";

import { ConfirmButton } from "@/components/ui/confirm-button";
import { LOGO_TYPES, LOGOS_BUCKET, logoFileProblem } from "@/features/branding/logo";
import { createClient } from "@/lib/supabase/client";

import { setLandingImageAction } from "../actions";

type Props = { orgId: string; pageId: string; url: string | null; alt: string };

/**
 * CMP-06 (owner (1156) ב): one image for a landing page, through the logo's upload path: the browser uploads to the business's
 * own folder of the public bucket org-logos with the person's session (the bucket's policies: owners and admins only; PNG,
 * JPG or WebP up to 1 MB), then the server action points the page at it and the database checks the object again.
 */
export function LandingImagePicker({ orgId, pageId, url, alt }: Props) {
  const router = useRouter();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    setStatus(null);
    const problem = logoFileProblem(file);
    if (problem) {
      setError(problem.replace("לוגו", "תמונה"));
      return;
    }
    setBusy(true);
    const supabase = createClient();
    const path = `${orgId}/${crypto.randomUUID()}`;
    const { error: uploadError } = await supabase.storage.from(LOGOS_BUCKET).upload(path, file, { contentType: file.type, upsert: false });
    if (uploadError) {
      setBusy(false);
      setError("ההעלאה נכשלה. נסו שוב.");
      return;
    }
    const result = await setLandingImageAction(orgId, pageId, path);
    if (!result.ok) {
      await supabase.storage.from(LOGOS_BUCKET).remove([path]);
      setError(result.message);
    } else {
      setStatus("התמונה עודכנה.");
    }
    setBusy(false);
    if (inputRef.current) inputRef.current.value = "";
    router.refresh();
  }

  return (
    <section aria-labelledby={`${inputId}-title`} className="space-y-2">
      <h3 id={`${inputId}-title`} className="text-sm font-medium">
        תמונה
      </h3>
      <div className="flex flex-wrap items-center gap-4">
        <span className="flex h-24 w-40 shrink-0 items-center justify-center overflow-hidden rounded-md border border-line bg-paper">
          {url ? (
            // eslint-disable-next-line @next/next/no-img-element -- a customer's image from Storage, any size
            <img src={url} alt={alt} className="h-full w-full object-cover" />
          ) : (
            <span className="text-sm text-ink-soft">אין תמונה</span>
          )}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <label
            htmlFor={inputId}
            className={`inline-flex min-h-9 cursor-pointer items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-medium hover:bg-canvas has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${busy ? "pointer-events-none opacity-60" : ""}`}
          >
            {busy ? "מעלים…" : url ? "החלפת תמונה" : "העלאת תמונה"}
            <input
              ref={inputRef}
              id={inputId}
              type="file"
              accept={LOGO_TYPES.join(",")}
              disabled={busy}
              aria-describedby={`${inputId}-hint`}
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void upload(file);
              }}
            />
          </label>
          {url ? (
            <ConfirmButton
              title="להסיר את התמונה?"
              description="התמונה תוסר מדף הנחיתה."
              confirmLabel="הסרה"
              action={setLandingImageAction.bind(null, orgId, pageId, null)}
              onDone={() => router.refresh()}
              disabled={busy}
            >
              הסרת התמונה
            </ConfirmButton>
          ) : null}
        </div>
      </div>
      <p id={`${inputId}-hint`} className="text-sm text-ink-soft">
        תמונה אחת לדף: PNG, JPG או WebP, עד 1 MB. היא מופיעה מתחת לכותרת, וכל מי שפותח את הדף רואה אותה.
      </p>
      <p role="status" className="text-sm text-ink-soft">
        {status}
      </p>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
