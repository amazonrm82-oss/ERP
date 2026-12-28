import type { CustomerLocale } from "@/features/customer-locale/locale";

// TKT-05 (owner (1031) א): the ticket survey page's fixed words, in the customer's language (HEB-07: Hebrew and English;
// another language reads Hebrew). DRAFT wording (csat-draft-1) until the lawyer.

export type CsatTexts = {
  title: string;
  question: (business: string) => string;
  scaleLow: string;
  scaleHigh: string;
  scoreLegend: string;
  commentLabel: string;
  commentHint: (max: number) => string;
  submit: string;
  pending: string;
  thanks: string;
  answered: string;
  chooseScore: string;
  commentTooLong: (max: number) => string;
  notFound: string;
  notConfigured: string;
  error: string;
};

const he: CsatTexts = {
  title: "סקר שביעות רצון",
  question: (business) => `איך היה הטיפול של ${business} בפנייה שלך?`,
  scaleLow: "1 = לא מרוצה בכלל",
  scaleHigh: "5 = מרוצה מאוד",
  scoreLegend: "הדירוג שלכם, מ-1 עד 5",
  commentLabel: "רוצים להוסיף כמה מילים? (לא חובה)",
  commentHint: (max) => `עד ${max} תווים.`,
  submit: "שליחה",
  pending: "שולחים…",
  thanks: "תודה! התשובה שלכם נשלחה לעסק.",
  answered: "כבר ענית על הסקר הזה. תודה!",
  chooseScore: "יש לבחור דירוג מ-1 עד 5.",
  commentTooLong: (max) => `ההערה ארוכה מ-${max} תווים.`,
  notFound: "הקישור אינו זמין. ייתכן שפג תוקפו.",
  notConfigured: "הדף אינו זמין כרגע.",
  error: "משהו השתבש. נסו שוב בעוד רגע.",
};

const en: CsatTexts = {
  title: "Satisfaction survey",
  question: (business) => `How did ${business} handle your request?`,
  scaleLow: "1 = not satisfied at all",
  scaleHigh: "5 = very satisfied",
  scoreLegend: "Your rating, from 1 to 5",
  commentLabel: "Would you like to add a few words? (optional)",
  commentHint: (max) => `Up to ${max} characters.`,
  submit: "Send",
  pending: "Sending…",
  thanks: "Thank you! Your answer was sent to the business.",
  answered: "You have already answered this survey. Thank you!",
  chooseScore: "Please choose a rating from 1 to 5.",
  commentTooLong: (max) => `The comment is longer than ${max} characters.`,
  notFound: "This link is not available. It may have expired.",
  notConfigured: "This page is not available right now.",
  error: "Something went wrong. Please try again in a moment.",
};

export const csatTexts = (locale: CustomerLocale): CsatTexts => (locale === "en" ? en : he);

/** The link's preview, the same for everyone (WAB-05): it never names the business or the person. */
export const CSAT_PREVIEW = {
  what: "סקר קצר",
  description: "שאלה אחת קצרה, בקישור אישי.",
} as const;
