import { cn } from "@/lib/cn";

// AI-06, owner's answer (706) ג (11 December 2026): no dictation button of ours and no new provider. On a touch screen
// (a phone or tablet: a coarse pointer), one short line next to the note box says the keyboard's microphone dictates
// into it; on a computer it is not shown. The dictation is between the person and their keyboard's maker.
export const DICTATION_HINT = "אפשר להכתיב: לחצו על המיקרופון במקלדת של הטלפון.";

export function DictationHint({ className }: { className?: string }) {
  return <p className={cn("hidden text-sm text-ink-soft pointer-coarse:block print:hidden", className)}>{DICTATION_HINT}</p>;
}
