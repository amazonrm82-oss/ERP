import { formatDate } from "@/lib/format";

// AI-01 / AI-02: the screen's texts. The explanation of where the text goes is a DRAFT until the lawyer edits it.
export const AI_TEXTS = {
  explainDraft:
    "כשמישהו בעסק מפעיל פעולת AI (למשל סיכום רשומה או ניסוח הודעה), הטקסט של הרשומות שהוא עובד עליהן נשלח ל-Anthropic בארצות הברית, רק לצורך הבקשה הזו. Anthropic לא שומרת אותו לאימון מודלים, ונתוני העסק לא משמשים הקשר לעסק אחר. עד 3,000 מילים בכל פעולה; מטקסט ארוך נשלח החלק החדש ביותר. כל פעולה עולה קרדיט אחד ממכסת החודש. (טיוטה)",
  adminsOnly: "רק בעלים ומנהלי מערכת מפעילים או מכבים AI.",
  turnedOn: "AI הופעל בעסק.",
  turnedOff: "AI כובה בעסק. אף פעולת AI לא תרוץ עד שיופעל שוב.",
  failed: "לא הצלחנו לשמור. נסו שוב.",
  readOnlyOrAdmins: "אי אפשר להפעיל AI: רק בעלים ומנהלי מערכת מפעילים אותו, ורק כשהעסק אינו במצב קריאה בלבד.",
  // what runAiAction answers a person
  off: "AI כבוי בעסק. בעלים ומנהלי מערכת מפעילים אותו בהגדרות.",
  unavailable: "AI לא זמין כרגע. נסו שוב מאוחר יותר.",
  refused: "המודל לא ענה על הבקשה הזו.",
  providerFailed: "לא קיבלנו תשובה מה-AI. הקרדיט של הפעולה נספר.",
  notSent: "הבקשה לא הגיעה ל-AI. הקרדיט הוחזר. נסו שוב.",
  empty: "אין טקסט לשלוח.",
  // (714) ב: AI waits for its subprocessor entry to be in force
  notYetUnknown: "יכולות ה-AI עוד לא זמינות.",
  // review M1: the answer stopped at the provider's length cap
  cut: "התשובה נקטעה באמצע. אפשר לקצר את הטקסט ולנסות שוב.",
  // AI-04: the tone of message drafts
  toneTitle: "הטון של הודעות שה-AI מנסח (ברירת המחדל; הנציג יכול לבחור אחר בכל ניסוח)",
  toneHint: "ה-AI מנסח טיוטה בלבד. הנציג קורא, מתקן ושולח בעצמו.",
  toneNone: "בלי העדפה (מקצועי ונעים)",
  toneSave: "שמירת הטון והקול",
  toneSaved: "הטון והקול נשמרו.",
  // (698) ג: the business's own voice
  toneNoteTitle: "הקול של העסק (לא חובה)",
  toneNoteHint: "תיאור חופשי של הסגנון, אפשר בכמה שורות, עד 300 תווים, שנוסף לכל ניסוח. למשל: פונים בשם פרטי, בלי סימני קריאה, חותמים \"צוות הסטודיו\".",
  toneNoteNone: "לא נכתב",
  // AIX-05 (1141 ב): what reply drafts may answer from
  knowledgeTitle: "מידע לטיוטות תשובה (לא חובה)",
  knowledgeHint:
    "מה ה-AI יכול לכתוב ללקוחות בטיוטות תשובה ב-WhatsApp: שעות פתיחה, שירותים, כתובת, שאלות נפוצות. עד 2,000 תווים. מחיר או מבצע ייכתבו בטיוטה רק אם הם כתובים כאן. הנציג תמיד קורא ומאשר לפני שליחה.",
  knowledgeNone: "לא נכתב",
  knowledgeInvalid: "המידע ארוך מ-2,000 תווים או מכיל תווים שאי אפשר לשמור.",
  knowledgeSave: "שמירת המידע",
  knowledgeSaved: "המידע לטיוטות התשובה נשמר.",
  knowledgeAdminsOnly: "רק בעלים ומנהלי מערכת משנים את המידע לטיוטות התשובה.",
  toneNoteInvalid: "הקול של העסק ארוך מ-300 תווים או מכיל תווים שאי אפשר לשמור.",
  toneAdminsOnly: "רק בעלים ומנהלי מערכת קובעים את הטון, ורק כשהעסק אינו במצב קריאה בלבד.",
} as const;

// AI-03: the record's AI card and its summary
export const AI_RECORD_TEXTS = {
  cardTitle: "עוזר AI",
  offForAdmin: "AI כבוי בעסק. אפשר להפעיל אותו בהגדרות.",
  offLink: "להגדרות AI",
  summaryButton: "סיכום AI",
  summaryPending: "מסכמים…",
  summaryNote: "נוצר ב-AI מהנתונים שיש לכם הרשאה לראות. לא נשמר אלא אם תשמרו אותו כהערה. כדאי לבדוק לפני שמסתמכים עליו.",
  // owner's answer (702) ב: saved only when the person presses
  saveAsNote: "שמירה כהערה",
  savingNote: "שומרים…",
  savedNote: "הסיכום נשמר כהערה בציר הזמן, עם הכותרת \"סיכום AI\".",
  summaryNoteEmpty: "אין סיכום לשמור.",
  // review H2: who sees the saved summary
  privateNote: "הערה פרטית",
  privateWhy: "הסיכום נכתב גם מהערות פרטיות שלכם, ממשימות או מפגישה, שאולי לא כולם רואים.",
  privateSeenBy: "הערה פרטית מוצגת רק לכם ולמנהלי המערכת של העסק.",
  publicSeenBy: "הערה שאינה פרטית מוצגת לכל מי שרואה את הרשומה.",
  summaryNoteFailed: "לא הצלחנו לשמור את הסיכום כהערה. נסו שוב.",
  trimmedNote: "ההיסטוריה ארוכה, ולכן נשלח רק החלק החדש שלה.",
} as const;

/** (714) ב: the line shown while the AI subprocessor entry is not in force yet ("" date or none = no date known). */
export function aiNotYetText(opensOn: string | null): string {
  const day = opensOn ? formatDate(opensOn) : "";
  return day ? `יכולות ה-AI ייפתחו ב-${day}.` : AI_TEXTS.notYetUnknown;
}
