"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";

import { ACCEPT, FILES_BUCKET } from "@/features/files/types";
import { createClient } from "@/lib/supabase/client";

import { finishProjectFileAction, prepareProjectFileAction } from "../file-actions";

/** PRJ-02, owner (936) ב: picks files for the project; each one is a row on the server, then a direct upload to Storage. */
export function ProjectFileUploader({ orgId, projectId }: { orgId: string; projectId: string }) {
  const router = useRouter();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  async function upload(list: FileList) {
    const files = Array.from(list);
    if (files.length === 0) return;
    setBusy(true);
    setErrors([]);
    const problems: string[] = [];
    const supabase = createClient();
    for (const [index, file] of files.entries()) {
      setStatus(`מעלה ${index + 1} מתוך ${files.length}: ${file.name}`);
      const prepared = await prepareProjectFileAction(orgId, projectId, { name: file.name, size: file.size, type: file.type || "application/octet-stream" });
      if (!prepared.ok) {
        problems.push(prepared.message);
        continue;
      }
      const { error } = await supabase.storage.from(FILES_BUCKET).upload(prepared.path, file, { contentType: file.type, upsert: false });
      const finished = await finishProjectFileAction(orgId, projectId, prepared.id, !error);
      if (error) problems.push(`ההעלאה של ${file.name} נכשלה. נסו שוב.`);
      else if (!finished.ok) problems.push(`${file.name}: ${finished.message}`);
    }
    setBusy(false);
    setStatus(problems.length === files.length ? null : "הקבצים הועלו.");
    setErrors(problems);
    if (inputRef.current) inputRef.current.value = "";
    router.refresh();
  }

  return (
    <div>
      <label
        htmlFor={inputId}
        className={`inline-flex min-h-10 cursor-pointer items-center rounded-md border border-line-strong bg-surface px-4 text-md font-medium hover:bg-canvas focus-within:outline-2 ${busy ? "pointer-events-none opacity-60" : ""}`}
      >
        צירוף קבצים לפרויקט
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          multiple
          accept={ACCEPT}
          disabled={busy}
          className="sr-only"
          onChange={(e) => e.target.files && void upload(e.target.files)}
        />
      </label>
      <p className="mt-1 text-xs text-ink-soft">עד 25 MB לקובץ. PDF, תמונות, Word, Excel, PowerPoint, טקסט, CSV, ZIP, שמע ווידאו.</p>
      <p role="status" className="mt-2 text-sm text-ink-soft">
        {status}
      </p>
      {errors.length ? (
        <ul role="alert" className="mt-1 space-y-1 text-sm text-danger">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
