// AIX-01 / AIX-02 (review M1, delta review 1-3): the one place that says whether a text names health or medical
// information, for what an AI proposal may create (setup) and for what an import suggestion may send. The closed list
// is test 356's (VRT-01), and stems cover its plurals, other spellings, short forms and other clear health terms (lead's
// choice, the safe side: over-matching is accepted). Text is folded first: points (niqqud and other marks) and format
// characters (bidi marks, zero-width joiners, soft hyphens) removed, quote marks of every kind removed, final letters
// written as ordinary ones, case folded, separators (- _ . / \ and the like) read as spaces. A stem is found in the
// folded text, and also with every space removed ("לחץדם", "רפו-אי"). Pure.

// test 356's closed list, kept as it is there
export const MEDICAL_WORDS = [
  "אבחנה", "אבחון", "תרופה", "תרופות", "מחלה", "מחלות", "רגישות", "אלרגיה", "כאב", "תסמין", "סימפטום", "רפואי", "רפואית",
  "בריאותי", "הצהרת בריאות", "מצב בריאות", "ניתוח", "הריון", "לחץ דם", "סוכרת", "קופת חולים", "מרשם", "רופא", "היסטוריה",
  "diagnos", "medic", "allerg", "health",
] as const;

// stems (matched after folding) that catch the list's plurals, other spellings and other clear health terms
export const MEDICAL_STEMS = [
  "אבחנ", "אבחונ", "רגיש", "אלרג", "תסמינ", "סימפטומ", "תרופ", "רפוא", "בריאות", "הריונ", "היריונ", "קופח", "קופת חולימ",
  "מחלת", "מחלות", "כאבי", "לחצ דמ", "סוכרת", "מרשמ", "רופא", "ניתוח",
  "פציע", "מגבלות פיזיות", "מגבלה פיזית", "בעיות גב", "נכות", "נכה", "חולה", "אסטמ", "הפרעת קשב", "בדיקות דמ", "בדיקת דמ",
  "symptom", "pregnan", "disease", "prescri", "diabet", "blood pressure", "doctor", "illness", "injur", "hmo", "allergy",
  "alergy", "asthma", "disabilit", "medication",
] as const;

// whole words only (common words or short forms that must not match inside another word): the health funds, ק.ח
export const MEDICAL_WHOLE_WORDS = ["מכבי", "כללית", "מאוחדת", "לאומית", "ק ח"] as const;

const FINALS: Record<string, string> = { "ך": "כ", "ם": "מ", "ן": "נ", "ף": "פ", "ץ": "צ" };

/** The text as the medical check reads it (also the key a header is compared with a field's label by). */
export function foldMedical(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/["'`״׳“”„‘’]/g, "")
    .replace(/[ךםןףץ]/g, (c) => FINALS[c])
    .toLowerCase()
    .replace(/[-_./\\|:;,·•–—()[\]{}+*#~=]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const NEEDLES = [...new Set([...MEDICAL_WORDS, ...MEDICAL_STEMS].map(foldMedical))].filter((n) => n !== "");
const BARE_NEEDLES = [...new Set(NEEDLES.map((n) => n.replace(/ /g, "")))];
const WHOLE = MEDICAL_WHOLE_WORDS.map(foldMedical);

/** True when the text names something medical (a word of the closed list, one of its stems, or a whole health word). */
export function hasMedicalWord(text: string): boolean {
  const folded = foldMedical(text);
  if (folded === "") return false;
  if (NEEDLES.some((needle) => folded.includes(needle))) return true;
  const bare = folded.replace(/ /g, "");
  if (BARE_NEEDLES.some((needle) => bare.includes(needle))) return true;
  const spaced = ` ${folded} `;
  return WHOLE.some((word) => spaced.includes(` ${word} `));
}
