// What a plan card lists (owner's pricing, 13 October 2026). One list for the app's
// plan cards and later the landing page's price list (LND-13). `built: false` marks
// a capability not built yet; the card shows it as "בקרוב". The lead flips `built`
// when a requirement is merged.

// `core`: CRM data every plan holds, with no plan key (owner, 14 October 2026); every card lists it.
export type PlanCapability = { feature: string; label: string; built: boolean; core?: true };

export const PLAN_CAPABILITIES: readonly PlanCapability[] = [
  { feature: "billing_details", label: "פרטי חיוב בחברה ובאיש קשר", built: true, core: true },
  // CON-05 (owner, 15 October 2026): core, open in every plan
  { feature: "contact_companies", label: "איש קשר בכמה חברות, עם תפקיד בכל אחת", built: true, core: true },
  // CON-06 (owner, 15 October 2026): core, open in every plan
  { feature: "contact_relations", label: "קשרים בין אנשי קשר ודוח הפניות", built: true, core: true },
  // DEAL-07: deal data, no plan key (to be confirmed by the owner)
  { feature: "recurring_revenue", label: "הכנסה חוזרת בעסקאות", built: true, core: true },
  // LEAD-05 (owner, 14 October 2026): core, open in every plan
  { feature: "lead_scoring", label: "ציון ליד לפי כללים", built: true, core: true },
  // LIB-01 (owner, 3 November 2026, answer (69) א): core, open in every plan, inside the storage quota
  { feature: "content_library", label: "ספריית תוכן: קבצים וקישורים לשליחה ללקוחות", built: true, core: true },
  // DQL-03 (owner, 2 November 2026, answer (60) א): core, open in every plan
  { feature: "cleanup_suggestions", label: "הצעות ניקוי שבועיות: כפילויות, רשומות בלי אחראי ובלי דרך קשר", built: true, core: true },
  // MNY-04 (owner, 11 November 2026, answer (273)): core, open in every plan
  { feature: "anomaly_alerts", label: "התראות על חריגה: ירידה בפניות ממקור, חבר צוות שלא עדכן, טופס שהפסיק וקמפיין שהתייקר", built: true, core: true },
  // CAL-08: a managed list of the calendar, no plan key (owner, 15 October 2026)
  { feature: "meeting_types", label: "סוגי פגישה עם משך, מרווח וצבע", built: true, core: true },
  // DLI-01..02, PL-03: product lines in a deal sit under the products flag (owner, 14 October 2026)
  { feature: "products", label: "קטלוג מוצרים, מחירונים, מוצר מבוקש בליד ושורות מוצר בעסקה", built: true },
  // DSC-01 (line part): a discount on a deal line (owner, 14 October 2026)
  { feature: "discounts", label: "הנחה בשורה", built: true },
  // PL-04 (wave 5): off in every plan until the owner assigns it (owner question 902)
  { feature: "customer_prices", label: "מחיר מיוחד ללקוח למוצר", built: true },
  // PL-05 (wave 5): off in every plan until the owner assigns it (owner question 902)
  { feature: "bulk_price_update", label: "עדכון מחירים גורף באחוז לקטגוריה או למחירון", built: true },
  // DSC-03 (wave 5): off in every plan until the owner assigns it (owner question 902)
  { feature: "coupons", label: "קופונים וקודי הנחה ללקוחות", built: true },
  // QUO-01..17
  { feature: "quotes", label: "הצעות מחיר וחתימה", built: true },
  // QUO-18 (owner, 16 November 2026, answer (384) ב): basic and up
  { feature: "quote_reminders", label: "תזכורות אוטומטיות ללקוח על הצעת מחיר", built: true },
  // QUO-21 (owner (967) ב: basic and up)
  { feature: "quote_alternatives", label: "הצעת מחיר בכמה חלופות שהלקוח בוחר מהן", built: true },
  // DOC-01: invoices and receipts issued outside the system
  { feature: "documents", label: "רישום חשבוניות וקבלות", built: true },
  // PAY-01/05/06
  { feature: "payments", label: "רישום תשלומים שהתקבלו", built: true },
  // COL-05
  { feature: "collection", label: "סימון \"לא למכור עד הסדרת חוב\"", built: true },
  { feature: "payment_links", label: "קישורי תשלום", built: false },
  // BAL-01: the customer's ledger on the contact and company pages
  { feature: "balances", label: "כרטסת לקוח", built: true },
  // BAL-05 (owner (967) ג: pro and up)
  { feature: "group_balance", label: "יתרה מאוחדת לקבוצת חברות", built: true },
  { feature: "booking_page", label: "דפי קביעת תור", built: true },
  // CAL-15 (pricing of 13 October 2026: pro and business, its own quota)
  { feature: "booking_team_pages", label: "דף קביעת תור לצוות, עם סבב בין הנציגים הפנויים", built: true },
  // BIZ-02
  { feature: "business_card", label: "כרטיס ביקור דיגיטלי", built: true },
  // BIZ-01 (owner, 3 November 2026, answer (70) ב): every plan, its own key
  { feature: "public_page", label: "דף עסק ציבורי", built: true },
  // BIZ-05 (owner, 3 November 2026, answer (70) ב): every plan, its own key
  { feature: "prefill_links", label: "טופס השלמת פרטים", built: true },
  // BIZ-03 part one: codes that open a form or a booking page, with scan counts
  { feature: "qr_codes", label: "קודי QR לטופס ולקביעת תור, עם ספירת סריקות", built: true },
  // SPD-07
  { feature: "site_widget", label: "כפתור צף לאתר: WhatsApp, חיוג וטופס קצר", built: true },
  { feature: "money_waiting", label: "כסף שמחכה", built: true },
  // USR-11 / WAB-03 (owner, 15 November 2026, answer (376) ב): every plan but the free plan
  { feature: "daily_digest", label: "סיכום יומי במייל", built: true },
  { feature: "instant_reply", label: "מענה מיידי ללקוח", built: true },
  { feature: "email_sync", label: "סנכרון אימייל ויומן", built: false },
  { feature: "whatsapp_inbox", label: "תיבת WhatsApp (ההודעות מהארנק)", built: false },
  // ADS-02 .. ADS-06 (owner (527) ב: pro and up): built against a fake provider; true once Meta and Google approve
  { feature: "ad_platforms", label: "דיווח המרות ל-Meta ול-Google והוצאות פרסום", built: false },
  { feature: "goals", label: "יעד לעסק", built: true },
  // SEG-03 (owner, 2 November 2026, answer (61) ב): the plans that hold lead_distribution
  { feature: "campaign_costs", label: "עלויות קמפיינים, עלות לליד והחזר על ההשקעה", built: true },
  // PKG-01, PKG-02 (owner, 3 November 2026, answer (66) ג): basic and up
  { feature: "punch_cards", label: "כרטיסיות: מספר כניסות, תוקף ויתרה ללקוח", built: true },
  // SUB-01..05 (owner, 11 November 2026, answer (269) ג): pro and up
  { feature: "recurring_billing", label: "חיובים חוזרים ללקוחות: ריטיינר ומנוי, עם משימה בכל מחזור", built: true },
  { feature: "recurring_auto_charge", label: "חיוב אוטומטי בכרטיס אשראי לחיובים חוזרים, עם ניסיונות חוזרים", built: true },
  // SEG-01
  { feature: "segments", label: "סגמנטים של לידים ואנשי קשר", built: true },
  // CMP-01..03, MSG-08, WA-07 bulk (owner (905) א; (967) ב: basic and up)
  { feature: "campaigns", label: "קמפיינים: שליחה המונית לסגמנט באימייל, SMS ו-WhatsApp, עם הערכת עלות ואישור", built: true },
  { feature: "auto_reassign", label: "העברה אוטומטית של ליד לנציג הבא", built: true },
  // CAP-08
  { feature: "lead_distribution", label: "חלוקת לידים לפי משקל, עומס וכללים", built: true },
  // CAP-11 (owner, 8 November 2026, answer (143) ב): the plans that hold lead_distribution
  { feature: "meta_leads", label: "לידים מפלטפורמות פרסום", built: true },
  // CAP-14 / EML-03 / EML-04 (owner (524) ב): basic and up; the real inbound provider waits (only the fake)
  { feature: "email_inbound", label: "אימייל נכנס: כתובת ללידים, העתק סמוי ותשובות לקוחות", built: true },
  // EML-07 (owner (999) א, 28 December 2026): basic and up, as email_inbound; the real inbound provider waits (only the fake)
  { feature: "shared_inbox", label: "תיבת אימייל משותפת לעסק (כמו info@), עם חלוקת שיחות לצוות", built: true },
  // DEAL-12 (owner (1146) א): a deal amount in a foreign currency at the Bank of Israel rate; off in every plan until the owner assigns it
  { feature: "deal_currency", label: "עסקה במטבע זר, לפי השער היציג של בנק ישראל", built: false },
  // CMP-06 (owner (1139) ב: under our own domain, no custom domain): off in every plan until the owner assigns it ((1133) א)
  { feature: "landing_pages", label: "דפי נחיתה מתבניות, עם טופס שנכנס כליד", built: false },
  // EML-06 (owner (810) ב, 21 December 2026): basic and up
  { feature: "email_tracking", label: "מעקב פתיחות באימיילים ללקוחות", built: true },
  // CAL-12 (owner, 9 November 2026, answer (178) ב): the plans that hold lead_distribution
  { feature: "meeting_reminders", label: "אישור ותזכורות פגישה ללקוח ב-SMS ובאימייל", built: true },
  // SGN-01 (owner, 3 November 2026, answer (67) ג): basic and up; templates (SGN-01), sending and signing (SGN-02) are built
  { feature: "signatures", label: "תבניות מסמך וחתימה דיגיטלית", built: true },
  // SMS (owner (210) ב): every SMS to a customer, with the plan's month quota
  { feature: "sms", label: "הודעות SMS ללקוחות, בחבילות מראש", built: true },
  // RET-02 (owner, 11 November 2026, answer (273)): basic and up
  { feature: "review_requests", label: "בקשת ביקורת ב-Google אחרי עסקה או פגישה", built: true },
  // HEB-04 (owner (967) א: every plan)
  { feature: "hebrew_dates", label: "תאריך עברי ליד התאריך הלועזי, ואוטומציה לפי תאריך עברי (יום הולדת, יום זיכרון)", built: true },
  // RET-03 (owner (967) ב: basic and up)
  { feature: "nps_surveys", label: "סקר המלצה (NPS) תקופתי: ציון בכרטיס הלקוח ודוח", built: true },
  // RET-04 (owner (967) ב: basic and up)
  { feature: "referral_links", label: "חבר מביא חבר: קישור הפניה אישי ללקוח, ומעקב אחרי הלידים שהגיעו ממנו", built: true },
  { feature: "orders", label: "מודול הזמנות", built: true },
  // ORD-07 (owner (967) ג: pro and up)
  { feature: "order_delivery", label: "תעודות משלוח ומעקב אספקה להזמנות", built: true },
  // PRJ-01..PRJ-03 (owner (906) ב; (967) ג: pro and up)
  { feature: "projects", label: "פרויקטים: לוח, משימות לפי תבנית ומעקב התקדמות", built: true },
  // PRJ-04 (owner (906) ב; (967) ג: pro and up)
  { feature: "time_tracking", label: "רישום שעות ושעון עצר", built: true },
  // owner (641) ב, 7 December 2026: the incoming lead webhook (forms.kind 'webhook'), built; the old `api` key is gone
  { feature: "webhook_intake", label: "קליטת לידים ב-webhook", built: true },
  // API-01 (owner (527) ב): pro and up. API-02's first slice (leads and contacts, migration public_api) made it usable end to
  // end, so the landing page offers it (public.plans_public redefined there)
  { feature: "api_access", label: "API ו-webhooks יוצאים", built: true },
  // RPT-04, RPT-06: the report builder and saved reports, counted against max_custom_reports
  { feature: "custom_reports", label: "בונה דוחות ודוחות שמורים", built: true },
  // RPT-05
  { feature: "dashboards", label: "דשבורדים מדוחות שמורים, עם שיתוף לפי תפקיד", built: true },
  { feature: "goals_per_rep", label: "יעד לכל נציג ולכל צוות", built: true },
  { feature: "custom_roles", label: "תפקידים מותאמים", built: true },
  // REC-12 (owner, 30 November 2026, answer (587) ב): pro and up
  { feature: "record_sharing", label: "שיתוף רשומה עם משתמש מסוים, לצפייה או לעריכה", built: true },
  // CHN-03 (owner (529) ב; 18.12: basic and up)
  { feature: "accountant_access", label: "חשבון רואה חשבון: צפייה במסמכים, בתשלומים ובכרטסת, בלי לידים ועסקאות", built: true },
  // EXP-01..03 (owner (903) ג): expenses with receipts, deal profitability and the accountant's monthly file
  { feature: "expenses", label: "הוצאות עם קבלות, רווחיות עסקה וקובץ חודשי לרואה החשבון", built: true },
  // PLB-01 (owner (967) ב: basic and up)
  { feature: "stage_checklists", label: "רשימת תיוג לכל שלב: מה צריך לקרות לפני שעוברים שלב", built: true },
  // PLB-02 (owner (967) ב: basic and up)
  { feature: "call_scripts", label: "תסריטי שיחה ותשובות להתנגדויות בכרטיס העסקה, לפי השלב", built: true },
  // GOL-05 (owner (967) ג: pro and up)
  { feature: "forecast_categories", label: "קטגוריות תחזית לעסקה (בטוח, סביר, אפשרי) ולוח תוצאות למסך במשרד", built: true },
  // CMS-01 .. CMS-05 (owner (967) ג: pro and up)
  { feature: "commissions", label: "עמלות: תוכניות, חלוקה בעסקה ודף חודשי לאישור", built: true },
  // TKT-01..TKT-03, TKT-06 (owner (967) ג: pro and up)
  { feature: "tickets", label: "פניות שירות: קטגוריות, עדיפות, יעדי זמן לפי שעות עבודה והסלמה", built: true },
  // TKT-04 (owner (907) ב: internal only; (967) ב: basic and up)
  { feature: "knowledge_base", label: "מאגר ידע פנימי לצוות", built: true },
  // PTL-02 .. PTL-04 (owner (904) ב; (967) ג: pro and up): on the landing page's list since the plans hold it
  { feature: "customer_portal", label: "אזור אישי ללקוח: הצעות, מסמכים ותשלומים בקישור אחד", built: true },
  // CAL-16 (owner (967) ב: basic and up). The deposit is taken through a payment link, which waits for a real provider
  // (payment_links above is unbuilt), so the deposit stays off the landing page's list until then (lead's choice)
  { feature: "booking_waitlist", label: "רשימת המתנה בדף קביעת התור", built: true },
  { feature: "booking_deposits", label: "מקדמה בקביעת תור, בקישור תשלום", built: false },
  { feature: "cancellation_policy", label: "מדיניות ביטול: ירידת כניסה או דמי ביטול", built: true },
  { feature: "group_classes", label: "שיעורים קבוצתיים: קיבולת, רשימת המתנה ונוכחות", built: true },
  // CAL-17 (owner (902) ב: off in every plan until the owner assigns it): built, but kept off the landing page's list
  // (public.plans_public is not redefined) until the plans hold it
  { feature: "calendar_resources", label: "שריון חדרים וציוד לפגישות", built: false },
  // CHN-02 (owner (1014) ב: pro and up; (1000) ב: its own key only, numbers from the business's own data)
  { feature: "agency_reports", label: "דוח חודשי ללקוח: לידים, איכות, עסקאות והחזר על הפרסום, באישור לפני שיוצא", built: true },
  // FSM-01 / FSM-02 (wave 6): off in every plan until the owner assigns it (owner (902) ב); built: false keeps it off the
  // landing page list until then (flipping it needs public.plans_public redefined)
  { feature: "field_service", label: "שירות שטח: נכסים מותקנים אצל לקוחות וקריאות שירות לטכנאים", built: false },
  // PRM-01
  { feature: "granular_permissions", label: "הרשאות נקודתיות למשתמש", built: true },
  // FLD-11 (owner, 26 November 2026, answer (527) ב): pro and up
  { feature: "validation_rules", label: "כללי אימות: תנאי שחוסם שמירה, עם הודעה שלכם", built: true },
  // FLD-12 (owner, 26 November 2026, answer (527) ב): pro and up
  { feature: "computed_fields", label: "שדות מחושבים: נוסחה, סיכום מרשומות מקושרות ומספור רץ", built: true },
  // APR-01, APR-02, DSC-02, QUO-20 (owner, 26 November 2026, answer (527) ב): pro and up
  { feature: "approvals", label: "אישור מנהל להנחה חריגה או להצעה גדולה לפני שליחה", built: true },
  // BRN-01, BRN-02 (owner, 26 November 2026, answer (527) ב): the business plan only
  { feature: "branches", label: "סניפים: סניף על לידים, עסקאות, פגישות ומסמכים, וחלוקת לידים לפי סניף", built: true },
  // AUT-10..AUT-12 (owner, 30 November 2026, answer (583) ב): pro and up
  { feature: "automation_flows", label: "אוטומציות מתקדמות: שרשור, המתנה ופיצול לענפים", built: true },
  { feature: "view_seats", label: "מושבי צפייה", built: true },
  { feature: "telephony", label: "טלפוניה", built: false },
  { feature: "custom_objects", label: "אובייקטים מותאמים", built: false },
  { feature: "remove_built_with", label: "בלי השורה \"נבנה ב-Mexuz\"", built: true },
  { feature: "field_permissions", label: "הרשאות לרמת שדה", built: false },
  { feature: "sso", label: "כניסה ארגונית (SSO)", built: false },
  // USR-15 (owner (1151) ג, (1153) א): sign-in hours are built, but built: false on purpose until the owner assigns the key to a
  // plan (1133 א): the key is off in every plan, so no plan card may offer it yet
  { feature: "access_restrictions", label: "שעות כניסה למערכת לפי ימים", built: false },
];

/** The capabilities a plan includes, in list order, from its plans.features. */
export function planCapabilities(features: unknown): PlanCapability[] {
  const flags = features && typeof features === "object" && !Array.isArray(features) ? (features as Record<string, unknown>) : {};
  return PLAN_CAPABILITIES.filter((item) => item.core === true || flags[item.feature] === true).map((item) =>
    // owner (330) א: without its row actions the screen is read only (the free plan), and the card says so
    item.feature === "money_waiting" && flags.money_waiting_actions !== true ? { ...item, label: MONEY_WAITING_READ_ONLY_LABEL } : item,
  );
}

/** The card's line for "כסף שמחכה" in a plan without `money_waiting_actions`. */
export const MONEY_WAITING_READ_ONLY_LABEL = "כסף שמחכה (לקריאה בלבד)";

// The "עסקי" plan opens when these are built (owner, 13 October 2026). The lead
// flips `built` at merge; then the admin panel says the plan can be opened.
export const BUSINESS_PLAN_PREREQUISITES: readonly { id: string; built: boolean }[] = [
  { id: "PRM-06", built: false },
  { id: "USR-15", built: false },
];

/** Whether the admin panel shows "אפשר לפתוח את החבילה 'עסקי'". */
export function businessPlanCanOpen(availability: string | null | undefined): boolean {
  return availability === "coming_soon" && BUSINESS_PLAN_PREREQUISITES.every((item) => item.built);
}
