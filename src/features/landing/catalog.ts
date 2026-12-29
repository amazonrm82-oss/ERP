import type { ComponentType, SVGProps } from "react";

import {
  BellIcon,
  BoardIcon,
  BoltIcon,
  ChartIcon,
  CheckSquareIcon,
  CalendarIcon,
  FormIcon,
  InboxIcon,
  LockIcon,
  OrderIcon,
  PencilIcon,
  QuoteIcon,
  SearchIcon,
  TagIcon,
  UploadIcon,
  UsersIcon,
} from "@/components/ui/icons";

export type FeatureStatus = "live";

export type Feature = {
  key: string;
  title: string;
  text: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  status: FeatureStatus;
  /** 1056 ב: works only by sending a customer message, so it is listed only while a sending provider is ready */
  needsSending?: true;
};

/**
 * Everything the landing page says the system does (LND-03, LND-04). A part
 * is listed only when it works in the product today; what is on its way is the
 * public roadmap list (src/features/roadmap/public-items.ts), shown apart as
 * "בקרוב" (owner, 12 November 2026). A new part is added here when it is built.
 */
export const FEATURES: Feature[] = [
  { key: "leads", status: "live", icon: InboxIcon, title: "לידים", text: "כל פנייה נכנסת לרשימה אחת, עם מקור, סטטוס ואחראי, ובטלפון חיוג ו-WhatsApp בלחיצה." },
  { key: "contacts", status: "live", icon: UsersIcon, title: "אנשי קשר וחברות", text: "ליד מתאים הופך לאיש קשר ולחברה, וכל ההיסטוריה עוברת איתו." },
  { key: "deals", status: "live", icon: BoardIcon, title: "עסקאות ותהליך מכירה", text: "לוח עם שלבי המכירה שלכם, וסכום פתוח בכל שלב. גוררים עסקה לשלב הבא." },
  { key: "tasks", status: "live", icon: CheckSquareIcon, title: "משימות ותזכורות", text: "\"היום שלי\" מראה לכל אחד בצוות מה מחכה לו היום ומה באיחור." },
  { key: "forms", status: "live", icon: FormIcon, title: "טפסים לקליטת לידים", text: "טופס לאתר או קישור לשיתוף. כל פנייה נכנסת כליד ומחולקת לצוות." },
  { key: "automations", status: "live", icon: BoltIcon, title: "אוטומציות", text: "משימה, התראה או שינוי סטטוס שקורים לבד, מתבניות מוכנות." },
  { key: "reports", status: "live", icon: ChartIcon, title: "דוחות", text: "מקורות לידים, ביצועי הצוות ותהליך המכירה, עם ייצוא לאקסל." },
  { key: "import", status: "live", icon: UploadIcon, title: "ייבוא מאקסל", text: "מעלים קובץ Excel או CSV, ממפים עמודות, ומדלגים על כפולים. אפשר לבטל ייבוא." },
  { key: "files", status: "live", icon: FormIcon, title: "קבצים", text: "הצעות מחיר, תמונות ומסמכים על כל רשומה, במקום אחד." },
  { key: "search", status: "live", icon: SearchIcon, title: "חיפוש", text: "חיפוש אחד על כל המערכת, שמבין עברית: ניקוד, אותיות סופיות וגרשיים לא מפריעים לו." },
  { key: "mobile", status: "live", icon: BellIcon, title: "אפליקציה לטלפון עם התראות", text: "מתקינים מהדפדפן למסך הבית, בלי חנות אפליקציות, ומקבלים התראה על ליד חדש ועל תזכורת." },
  { key: "teams", status: "live", icon: UsersIcon, title: "צוותים והרשאות", text: "כל אחד רואה את מה שלו, מנהל צוות את הצוות שלו, ומנהלים את הכול." },
  { key: "security", status: "live", icon: LockIcon, title: "אבטחה ואימות דו-שלבי", text: "אימות דו-שלבי, יומן ביקורת של כל שינוי, והפרדה מלאה בין עסקים." },
  { key: "quotes", status: "live", icon: QuoteIcon, title: "הצעות מחיר", text: "הצעה מקטלוג המוצרים, PDF ממותג וקישור ללקוח שמאשר וחותם מהטלפון." },
  { key: "orders", status: "live", icon: OrderIcon, title: "הזמנות", text: "הצעה שאושרה הופכת להזמנה, עם מעקב חיוב ותשלום." },
  { key: "payments", status: "live", icon: ChartIcon, title: "תשלומים וגבייה", text: "רישום תשלומים, צ'קים והחזרים, כרטסת לקוח, חובות לפי גיל ותזכורות גבייה." },
  { key: "money", status: "live", icon: BoardIcon, title: "כמה כסף מחכה לכם", text: "מספר אחד בשקלים: עסקאות תקועות, הצעות פתוחות וחובות, ולכל שורה פעולה." },
  { key: "booking", status: "live", icon: CalendarIcon, title: "דף קביעת תור", text: "קישור שבו לקוחות קובעים פגישה לפי שעות העבודה שלכם, ומבטלים או מזיזים לבד." },
  { key: "signatures", status: "live", icon: PencilIcon, title: "מסמכים לחתימה", text: "חוזה או טופס הצטרפות מתבנית, נשלח בקישור ונחתם בטלפון, עם PDF חתום." },
  { key: "punch_cards", status: "live", icon: TagIcon, title: "כרטיסיות", text: "כרטיסייה נפתחת עם התשלום, וכל פגישה שהתקיימה מורידה כניסה." },
  { key: "presence", status: "live", icon: UsersIcon, title: "כרטיס ביקור וקוד QR", text: "כרטיס ביקור דיגיטלי לכל נציג וקודי QR, וכל פנייה נכנסת כליד." },
  { key: "goals", status: "live", icon: ChartIcon, title: "יעדים", text: "יעד לעסק, לצוות או לנציג, והתקדמות מול היעד בכל חודש." },
  { key: "calendar", status: "live", icon: CalendarIcon, title: "יומן ופגישות", text: "יומן לכל נציג ולצוות, סוגי פגישה ותזכורות, וחיבור ליומן שבטלפון." },
  { key: "projects", status: "live", icon: BoardIcon, title: "פרויקטים ורישום שעות", text: "לוח פרויקטים, משימות מתבנית, מעקב התקדמות ושעון עצר לרישום שעות." },
  { key: "tickets", status: "live", icon: InboxIcon, title: "פניות שירות", text: "פנייה עם קטגוריה, עדיפות ויעד זמן לפי שעות העבודה, והסלמה כשהיא מתעכבת." },
  { key: "custom_reports", status: "live", icon: ChartIcon, title: "בונה דוחות ודשבורדים", text: "דוח משלכם מהנתונים של העסק, ודשבורד מדוחות שמורים עם שיתוף לפי תפקיד." },
  { key: "api", status: "live", icon: BoltIcon, title: "API למפתחים", text: "API ו-webhooks יוצאים לחיבור מערכות אחרות, עם תיעוד פתוח." },
  // 1056 ב (owner): capabilities a customer can use today and that a plan holds (PLAN_VALUES)
  { key: "customer_portal", status: "live", icon: UsersIcon, title: "אזור אישי ללקוח", text: "קישור אישי אחד שבו הלקוח רואה את הצעות המחיר והמסמכים שלו ופותח כל אחד מהם." },
  { key: "group_classes", status: "live", icon: CalendarIcon, title: "שיעורים קבוצתיים", text: "שיעור עם מספר מקומות, רשימת משתתפים, רשימת המתנה שמתקדמת לבד ורישום נוכחות." },
  { key: "booking_waitlist", status: "live", icon: CalendarIcon, title: "רשימת המתנה לתורים", text: "כשאין שעה שמתאימה, הלקוח נרשם בדף קביעת התור לרשימת המתנה ליום שבחר." },
  { key: "referral_links", status: "live", icon: TagIcon, title: "חבר מביא חבר", text: "קישור הפניה אישי ללקוח, וכל ליד שמגיע ממנו מסומן ומקושר אליו." },
  { key: "nps_surveys", status: "live", icon: ChartIcon, title: "סקר המלצה (NPS)", text: "סקר קצר ללקוח, ציון 0 עד 10 בכרטיס הלקוח, דוח, והתראה כשלקוח לא מרוצה.", needsSending: true },
];

export const LIVE_FEATURES = FEATURES.filter((feature) => feature.status === "live");

/** 1056 ב: what /features lists, by whether a customer message can go out (provider-readiness.ts `sendingReady`). */
export function shownFeatures(sending: boolean): Feature[] {
  return LIVE_FEATURES.filter((feature) => sending || feature.needsSending !== true);
}
