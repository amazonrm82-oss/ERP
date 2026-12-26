// AI-07: the lists that offer free-language filtering (the record lists; quotes, documents, payments and products keep the
// plain advanced filter), and the panel's texts. Shared by the server action and the panel (no server or model code here).
export const AI_FILTER_OBJECTS = ["lead", "contact", "company", "deal", "task"] as const;
export type AiFilterObject = (typeof AI_FILTER_OBJECTS)[number];

/** The longest sentence a person may send. */
export const AI_FILTER_SENTENCE_MAX = 300;

export const AI_FILTER_TEXTS = {
  empty: "כתבו במשפט אחד מה לסנן.",
  tooLong: `המשפט ארוך מדי (עד ${AI_FILTER_SENTENCE_MAX} תווים).`,
  notOffered: "סינון בשפה חופשית לא זמין כאן.",
  noFilter: "לא הצלחנו להפוך את המשפט לסינון. נסו לנסח אחרת, או לבנות את הסינון ידנית.",
  ready: "הסינון מוכן: בדקו אותו, שנו אם צריך ולחצו על \"החלת הסינון\".",
} as const;

export function droppedText(count: number): string | null {
  if (count <= 0) return null;
  return count === 1 ? "חלק אחד מהמשפט לא התאים לשום שדה ולא נכנס לסינון." : `${count} חלקים מהמשפט לא התאימו לשום שדה ולא נכנסו לסינון.`;
}

