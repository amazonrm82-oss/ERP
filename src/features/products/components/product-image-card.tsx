"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError } from "@/components/ui/feedback";
import { FILES_BUCKET } from "@/features/files/types";
import { createClient } from "@/lib/supabase/client";

import { PRODUCT_IMAGE_ACCEPT, type ProductImage } from "../image";
import { finishProductImageAction, prepareProductImageAction, removeProductImageAction } from "../image-actions";

/** Uploads a product's image: a row on the server, the object straight to Storage, then the server checks what arrived. */
async function uploadProductImage(orgId: string, productId: string, file: File): Promise<string | null> {
  const prepared = await prepareProductImageAction(orgId, productId, { name: file.name, size: file.size, type: file.type || "application/octet-stream" });
  if (!prepared.ok) return prepared.message;
  const { error } = await createClient().storage.from(FILES_BUCKET).upload(prepared.path, file, { contentType: file.type, upsert: false });
  const finished = await finishProductImageAction(orgId, productId, prepared.id, !error);
  if (error) return `ההעלאה של ${file.name} נכשלה. נסו שוב.`;
  return finished.ok ? null : finished.message;
}

type Props = {
  orgId: string;
  productId: string;
  name: string;
  image: ProductImage | null;
  // catalog editors of a writable business (the database decides again)
  canEdit: boolean;
};

/** PRD-01 follow-up: the product's image on its page. Everyone sees it; catalog editors add, replace and remove it. */
export function ProductImageCard({ orgId, productId, name, image, canEdit }: Props) {
  const router = useRouter();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!image && !canEdit) return null;

  async function upload(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    setError(await uploadProductImage(orgId, productId, file));
    setUploading(false);
    if (inputRef.current) inputRef.current.value = "";
    router.refresh();
  }

  return (
    <Card aria-labelledby="product-image-title">
      <CardHeader id="product-image-title" title="תמונה" />
      <CardBody className="space-y-3">
        {image ? (
          // eslint-disable-next-line @next/next/no-img-element -- a one-minute signed link of the private bucket, made for this page
          <img src={image.url} alt={`תמונה של ${name}`} className="max-h-64 max-w-full rounded-md border border-line object-contain" />
        ) : (
          <p className="text-sm text-ink-soft">אין תמונה למוצר.</p>
        )}
        <FormError message={error} />
        {canEdit ? (
          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor={inputId}
              className={`inline-flex min-h-10 cursor-pointer items-center rounded-md border border-line px-3 text-sm font-medium text-accent-strong hover:bg-canvas focus-within:outline-2 ${uploading ? "pointer-events-none opacity-60" : ""}`}
            >
              {uploading ? "מעלים…" : image ? "החלפת תמונה" : "העלאת תמונה"}
              <input
                ref={inputRef}
                id={inputId}
                type="file"
                accept={PRODUCT_IMAGE_ACCEPT}
                disabled={uploading}
                className="sr-only"
                onChange={(event) => void upload(event.target.files?.[0])}
              />
            </label>
            {image ? (
              <ConfirmButton
                title="להסיר את התמונה?"
                description="התמונה תוסר מהמוצר. אפשר להעלות אחרת בכל זמן."
                confirmLabel="הסרה"
                action={removeProductImageAction.bind(null, orgId, productId)}
                onDone={() => router.refresh()}
              >
                הסרת התמונה
              </ConfirmButton>
            ) : null}
            <p className="w-full text-sm text-ink-soft">PNG, JPEG או WebP, עד 25 MB. התמונה נספרת בנפח האחסון.</p>
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}
