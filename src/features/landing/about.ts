/**
 * WEB-01 (owner (512) א): the texts of the public "אודות" page.
 *
 * DRAFT marketing wording (like the other landing texts, LND-02/03): the owner corrects it. Every sentence restates a fact
 * the landing page, the capability list (catalog.ts) or the FAQ already say; no number, person, address, customer or claim
 * that is not already on the public site. The page itself shows no "draft" badge (as the landing page does not).
 */
export const ABOUT_DRAFT = true;

export const ABOUT_TITLE = "אודות Mexuz";

export const ABOUT_LEAD = "Mexuz היא מערכת לניהול לידים, לקוחות ועסקאות לעסקים קטנים ובינוניים בישראל. בעברית, בטלפון ובמחשב.";

export type AboutSection = { key: string; title: string; paragraphs: string[] };

export const ABOUT_SECTIONS: AboutSection[] = [
  {
    key: "what",
    title: "מה זה Mexuz",
    paragraphs: [
      "כל פנייה נכנסת לרשימה אחת, עם מקור, סטטוס ואחראי. ליד מתאים הופך לאיש קשר ולעסקה, וכל ההיסטוריה עוברת איתו.",
      "מאותו מקום שולחים הצעת מחיר שהלקוח מאשר מהטלפון, רושמים תשלומים ורואים כמה כסף מחכה לעסק.",
    ],
  },
  {
    key: "who",
    title: "למי זה מתאים",
    paragraphs: [
      "לעסקים קטנים ובינוניים בישראל שמקבלים פניות ורוצים שאף ליד לא ילך לאיבוד: מספרות, קליניקות, קבלנים, סטודיו ואולפנים, מכוני כושר, משרדי תיווך ועוד.",
      "כל אחד בצוות רואה את מה שלו, מנהל צוות את הצוות שלו, ומנהלים את הכול.",
    ],
  },
  {
    key: "how",
    title: "איך מתחילים",
    paragraphs: [
      "נרשמים, נותנים שם לעסק, ומוסיפים את הליד הראשון. אפשר לייבא את מה שיש לכם באקסל.",
      'הצוות עובד מהטלפון: התראה על כל ליד, חיוג ו-WhatsApp בלחיצה, ו"היום שלי" לכל אחד. מתקינים מהדפדפן למסך הבית, בלי חנות אפליקציות.',
    ],
  },
  {
    key: "trust",
    title: "המידע שלכם",
    paragraphs: [
      "המידע שמור במסד נתונים באיחוד האירופי (אירלנד), עם הפרדה מלאה בין עסקים, אימות דו-שלבי ויומן של כל שינוי. אפשר לייצא הכול בכל רגע.",
    ],
  },
];
