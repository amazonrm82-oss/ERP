"use client";

import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/feedback";
import { Input, Label } from "@/components/ui/field";

/** API-04: the signing secret, shown once right after it is made or replaced (the database keeps only its envelope). */
export function SecretReveal({ secret, onDone }: { secret: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const id = useId();

  async function copy() {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      setCopyError(false);
    } catch {
      setCopyError(true);
    }
  }

  return (
    <div className="space-y-3 rounded-md border border-line p-4">
      <Label htmlFor={id}>סוד החתימה</Label>
      <Input id={id} dir="ltr" readOnly value={secret} onFocus={(event) => event.currentTarget.select()} className="font-mono text-sm" />
      <p className="text-md text-ink">
        העתיקו את הסוד ושמרו אותו במערכת שמקבלת את האירועים: הוא לא יוצג שוב. בעזרתו היא בודקת שכל אירוע באמת נשלח ממקסוז.
      </p>
      <FormError message={copyError ? "ההעתקה לא הצליחה. סמנו את הסוד והעתיקו ידנית." : null} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={() => void copy()}>
          {copied ? "הועתק" : "העתקת הסוד"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          שמרתי, סיום
        </Button>
      </div>
    </div>
  );
}
