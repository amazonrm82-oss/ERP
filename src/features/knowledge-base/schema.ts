import { z } from "zod";

import { sanitizeNote } from "@/features/activities/markdown";
import { mentionIds } from "@/features/mentions/token";
import { checkbox, optionalId, requiredText } from "@/lib/validation";

// TKT-04: an article of the internal knowledge base as its form sends it. The body is REC-04's cleaned Markdown, shown
// only through NoteText; the database keeps title 1..200 and body 1..20,000.

export const KB_ARTICLE_FIELDS = ["title", "body", "category_id", "is_published"] as const;

export const kbArticleSchema = z.object({
  title: requiredText(200, "יש לתת כותרת למאמר.", "הכותרת ארוכה מדי (עד 200 תווים)."),
  body: requiredText(20000, "יש לכתוב את תוכן המאמר.", "התוכן ארוך מדי (עד 20,000 תווים).")
    .transform((value) => sanitizeNote(value).trim())
    .refine((value) => value.length > 0, { error: "יש לכתוב את תוכן המאמר." })
    .refine((value) => mentionIds(value).length === 0, { error: "אי אפשר לתייג אנשי צוות במאמר." }),
  category_id: optionalId,
  is_published: checkbox,
});

export const kbCategorySchema = z.object({
  name: requiredText(60, "יש לתת שם לקטגוריה.", "השם ארוך מדי (עד 60 תווים)."),
});
