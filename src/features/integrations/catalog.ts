/**
 * INT-01: the integrations catalog, by category. Only what the code really has is "available": Meta Lead Ads (CAP-11, a
 * business's own page connected by its page token) and WhatsApp Business (WA-02, a number connected by its access token,
 * against the fake provider until Meta approves the app). SMS goes out through one platform account (owner's answer 207), so
 * the SMS providers are shown as managed by the system, never as a business's connection. Email and payment providers are
 * not chosen yet (owner decisions): shown as coming soon, without naming a provider.
 */

export type CatalogAvailability = "available" | "platform" | "coming_soon";

export type CatalogItem = {
  key: string;
  name: string;
  description: string;
  availability: CatalogAvailability;
  /** the provider code in public.integrations, for an item a business connects itself */
  provider?: "meta_lead_ads" | "whatsapp_cloud" | "google_ads_leads" | "tiktok_leads";
};

export type CatalogCategory = { key: string; label: string; items: CatalogItem[] };

export const INTEGRATIONS_CATALOG: readonly CatalogCategory[] = [
  {
    key: "leads",
    label: "לידים ממודעות",
    items: [
      {
        key: "meta_lead_ads",
        name: "פייסבוק ואינסטגרם (טופסי לידים)",
        description: "מי שממלא טופס לידים במודעה נכנס למערכת כליד, עם המקור ושם הקמפיין.",
        availability: "available",
        provider: "meta_lead_ads",
      },
      // CAP-13 (owner (818) א): against the fake provider until the owner sets the keys
      {
        key: "google_ads_leads",
        name: "Google Ads (טופסי לידים)",
        description: "Google שולחת כל ליד מטופס במודעה לכתובת של העסק, עם מפתח סודי, והוא נכנס כליד עם מזהי הקמפיין.",
        availability: "available",
        provider: "google_ads_leads",
      },
      {
        key: "tiktok_leads",
        name: "TikTok (טופסי לידים)",
        description: "מי שממלא טופס לידים במודעה ב-TikTok נכנס למערכת כליד, עם המקור ושם הקמפיין.",
        availability: "available",
        provider: "tiktok_leads",
      },
    ],
  },
  {
    key: "whatsapp",
    label: "WhatsApp",
    items: [
      {
        key: "whatsapp_cloud",
        name: "WhatsApp Business (חיבור רשמי)",
        description: "הודעות למספר העסקי נשמרות ברשומה של הלקוח, ומספר חדש נכנס כליד.",
        availability: "available",
        provider: "whatsapp_cloud",
      },
    ],
  },
  {
    key: "ads",
    label: "פרסום",
    items: [
      {
        key: "ad_platforms",
        name: "Meta ו-Google Ads (דיווח המרות והוצאות)",
        description: "דיווח על לידים שהתקדמו וסגירות לפלטפורמות הפרסום, ומשיכת הוצאות יומית לדוח. מחברים בהגדרות > פלטפורמות פרסום.",
        availability: "available",
      },
    ],
  },
  {
    key: "sms",
    label: "הודעות SMS",
    items: [
      {
        key: "inforu",
        name: "InforU",
        description: "הודעות SMS יוצאות מחשבון אחד של מקסוז. אין צורך לחבר חשבון משלכם.",
        availability: "platform",
      },
      {
        key: "sms4free",
        name: "SMS4Free",
        description: "הודעות SMS יוצאות מחשבון אחד של מקסוז. אין צורך לחבר חשבון משלכם.",
        availability: "platform",
      },
    ],
  },
  {
    key: "email",
    label: "אימייל",
    items: [
      {
        key: "email",
        name: "שליחת אימייל ללקוחות",
        description: "חיבור לספק אימייל לשליחה מהמערכת.",
        availability: "coming_soon",
      },
    ],
  },
  {
    key: "payments",
    label: "תשלומים וסליקה",
    items: [
      {
        key: "payments",
        name: "סליקת אשראי וקבלות",
        description: "חיבור לחברת סליקה, כדי שתשלומים ומסמכים ייכנסו למערכת לבד.",
        availability: "coming_soon",
      },
    ],
  },
];

export const AVAILABILITY_LABELS: Record<CatalogAvailability, string> = {
  available: "אפשר לחבר",
  platform: "מנוהל על ידי מקסוז",
  coming_soon: "בקרוב",
};
