import type { CustomerLocale } from "@/features/customer-locale/locale";

// RET-03 follow-up (owner (923) א): the survey page's fixed words, in the customer's language (HEB-07: Hebrew and English;
// another language reads Hebrew). DRAFT wording.

export type NpsTexts = {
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

const he: NpsTexts = {
  title: "סקר המלצה",
  question: (business) => `כמה סביר שתמליצו על ${business} לחבר או לקולגה?`,
  scaleLow: "0 = בכלל לא סביר",
  scaleHigh: "10 = סביר מאוד",
  scoreLegend: "הציון שלכם, מ-0 עד 10",
  commentLabel: "רוצים להוסיף כמה מילים? (לא חובה)",
  commentHint: (max) => `עד ${max} תווים.`,
  submit: "שליחה",
  pending: "שולחים…",
  thanks: "תודה! התשובה שלכם נשלחה לעסק.",
  answered: "כבר ענית על הסקר הזה. תודה!",
  chooseScore: "יש לבחור ציון מ-0 עד 10.",
  commentTooLong: (max) => `ההערה ארוכה מ-${max} תווים.`,
  notFound: "הקישור אינו זמין. ייתכן שפג תוקפו.",
  notConfigured: "הדף אינו זמין כרגע.",
  error: "משהו השתבש. נסו שוב בעוד רגע.",
};

const en: NpsTexts = {
  title: "Recommendation survey",
  question: (business) => `How likely are you to recommend ${business} to a friend or colleague?`,
  scaleLow: "0 = not at all likely",
  scaleHigh: "10 = extremely likely",
  scoreLegend: "Your score, from 0 to 10",
  commentLabel: "Would you like to add a few words? (optional)",
  commentHint: (max) => `Up to ${max} characters.`,
  submit: "Send",
  pending: "Sending…",
  thanks: "Thank you! Your answer was sent to the business.",
  answered: "You have already answered this survey. Thank you!",
  chooseScore: "Please choose a score from 0 to 10.",
  commentTooLong: (max) => `The comment is longer than ${max} characters.`,
  notFound: "This link is not available. It may have expired.",
  notConfigured: "This page is not available right now.",
  error: "Something went wrong. Please try again in a moment.",
};

export const npsTexts = (locale: CustomerLocale): NpsTexts => (locale === "en" ? en : he);

/** The link's preview, the same for everyone (WAB-05): it never names the business or the person. */
export const NPS_PREVIEW = {
  what: "סקר קצר",
  description: "שאלה אחת קצרה, בקישור אישי.",
} as const;
