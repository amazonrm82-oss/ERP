// AIX-01 / AIX-02 (review M1): the one place that says whether a text names health or medical information, for what an
// AI proposal may create (setup) and for what an import suggestion may send. The closed list is test 356's (VRT-01), and
// stems cover its plurals and the forms it misses. Text is folded first: NFKC, points (niqqud and other marks) removed,
// quote marks of every kind removed, final letters written as ordinary ones, case folded, spaces folded. Pure.

// test 356's closed list, kept as it is there
export const MEDICAL_WORDS = [
  "אבחנה", "אבחון", "תרופה", "תרופות", "מחלה", "מחלות", "רגישות", "אלרגיה", "כאב", "תסמין", "סימפטום", "רפואי", "רפואית",
  "בריאותי", "הצהרת בריאות", "מצב בריאות", "ניתוח", "הריון", "לחץ דם", "סוכרת", "קופת חולים", "מרשם", "רופא", "היסטוריה",
  "diagnos", "medic", "allerg", "health",
] as const;

// stems (matched after folding) that catch the list's plurals, other spellings and short forms
export const MEDICAL_STEMS = [
  "אבחנ", "אבחונ", "רגיש", "אלרג", "תסמינ", "סימפטומ", "תרופ", "רפוא", "בריאות", "הריונ", "היריונ", "קופח", "קופת חולימ",
  "מחלת", "מחלות", "כאבי", "לחצ דמ", "סוכרת", "מרשמ", "רופא", "ניתוח", "symptom", "pregnan", "disease", "prescri",
] as const;

const FINALS: Record<string, string> = { "ך": "כ", "ם": "מ", "ן": "נ", "ף": "פ", "ץ": "צ" };

/** The text as the medical check reads it. */
export function foldMedical(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .normalize("NFKC")
    .replace(/["'`״׳“”„‘’]/g, "")
    .replace(/[ךםןףץ]/g, (c) => FINALS[c])
    .toLowerCase()
    .replace(/[\s ]+/g, " ");
}

const NEEDLES = [...new Set([...MEDICAL_WORDS, ...MEDICAL_STEMS].map(foldMedical))];

/** True when the text names something medical (a word of the closed list, or one of its stems). */
export function hasMedicalWord(text: string): boolean {
  const folded = foldMedical(text);
  return NEEDLES.some((needle) => folded.includes(needle));
}
