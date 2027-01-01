// CMP-06: the landing page templates, a closed list (the check of public.landing_pages.template; tests/unit/landing-pages.test.ts
// reads the migration and compares). A template only arranges the page; its wording is a DRAFT the person edits before
// switching the page on. Pure.

export type LandingTemplateKey = "classic" | "benefits" | "offer" | "event";

export type LandingBlock = { title?: string; body: string };

export type LandingTemplate = {
  key: LandingTemplateKey;
  label: string;
  /** what the template looks like, one line for the picker */
  description: string;
  /** the DRAFT texts a new page starts with */
  draft: { headline: string; subheadline: string | null; blocks: LandingBlock[]; buttonLabel: string; thanks: string | null };
};

export const LANDING_TEMPLATES: readonly LandingTemplate[] = [
  {
    key: "classic",
    label: "קלאסי",
    description: "כותרת, כמה פסקאות וטופס בסוף הדף.",
    draft: {
      headline: "כותרת שמסבירה מה אתם מציעים",
      subheadline: "משפט אחד שאומר למי זה מתאים ולמה כדאי להשאיר פרטים.",
      blocks: [
        { title: "מה מקבלים", body: "כתבו כאן בכמה משפטים מה הלקוח מקבל." },
        { title: "איך זה עובד", body: "משאירים פרטים, ואנחנו חוזרים אליכם בהקדם." },
      ],
      buttonLabel: "שלחו פרטים",
      thanks: "תודה! נחזור אליכם בהקדם.",
    },
  },
  {
    key: "benefits",
    label: "יתרונות",
    description: "כותרת ורשימת יתרונות בכרטיסים, והטופס אחריהם.",
    draft: {
      headline: "למה לבחור בנו",
      subheadline: "שלוש סיבות טובות להתחיל היום.",
      blocks: [
        { title: "יתרון ראשון", body: "משפט קצר על היתרון." },
        { title: "יתרון שני", body: "משפט קצר על היתרון." },
        { title: "יתרון שלישי", body: "משפט קצר על היתרון." },
      ],
      buttonLabel: "אני רוצה פרטים",
      thanks: "תודה! נחזור אליכם בהקדם.",
    },
  },
  {
    key: "offer",
    label: "מבצע",
    description: "כותרת גדולה והטופס מיד אחריה, הפרטים מתחת.",
    draft: {
      headline: "ההצעה שלכם לחודש הזה",
      subheadline: "כתבו כאן את ההצעה ואת התאריך שבו היא מסתיימת.",
      blocks: [{ title: "תנאי ההצעה", body: "כתבו כאן את התנאים המלאים של ההצעה." }],
      buttonLabel: "שמרו לי את ההצעה",
      thanks: "תודה! נחזור אליכם עם כל הפרטים.",
    },
  },
  {
    key: "event",
    label: "אירוע",
    description: "פרטי האירוע בשורות (מתי, איפה, למי) וטופס הרשמה.",
    draft: {
      headline: "שם האירוע",
      subheadline: "משפט אחד על האירוע.",
      blocks: [
        { title: "מתי", body: "התאריך והשעה." },
        { title: "איפה", body: "הכתובת, או קישור אם האירוע מקוון." },
        { title: "למי זה מתאים", body: "כתבו כאן למי האירוע מתאים." },
      ],
      buttonLabel: "להרשמה",
      thanks: "נרשמתם! נשלח לכם את כל הפרטים.",
    },
  },
];

export const LANDING_TEMPLATE_KEYS: readonly LandingTemplateKey[] = LANDING_TEMPLATES.map((t) => t.key);

export function isLandingTemplate(value: unknown): value is LandingTemplateKey {
  return typeof value === "string" && (LANDING_TEMPLATE_KEYS as readonly string[]).includes(value);
}

export function landingTemplate(key: string): LandingTemplate {
  return LANDING_TEMPLATES.find((t) => t.key === key) ?? LANDING_TEMPLATES[0];
}
