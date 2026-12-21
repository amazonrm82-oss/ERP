// EML-04, owner's answer (817) ב with ג (21 December 2026): customers' email replies (to the system's Reply-To) are kept on the
// record and told in the bell; they are also forwarded to the rep's own mailbox while the business's switch is on (on by
// default). A person may ask not to get them by email; then the next responsible person in the order gets the email. The
// bell is not affected by either switch.

export const EMAIL_REPLY_FORWARD_TEXTS = {
  title: "תשובות של לקוחות באימייל",
  label: "להעביר תשובות של לקוחות גם לאימייל של הנציג",
  hint:
    "כשלקוח עונה לאימייל שנשלח מהמערכת, התשובה נשמרת ברשומה והנציג מקבל התראה בפעמון. כשהמתג דלוק, התשובה נשלחת גם לתיבת האימייל של הנציג. כשהוא כבוי, אף אחד לא מקבל אותה באימייל.",
  personal: "כל אחד יכול לבקש בהגדרות ההתראות שלו לא לקבל את התשובות באימייל. אז התשובה נשלחת למי שאחראי אחריו.",
} as const;

/** The person's own option (their notification settings), shown while the business forwards. */
export const EMAIL_REPLY_PERSONAL_TEXTS = {
  title: "תשובות של לקוחות באימייל",
  label: "לא להעביר אליי תשובות לקוחות באימייל",
  hint: "התשובה תישמר ברשומה ותקבלו עליה התראה בפעמון, אבל באימייל היא תישלח למי שאחראי אחריכם (בעל העסקה או הרשומה, או הבעלים ומנהלי המערכת).",
  businessOff: "העסק כיבה את העברת תשובות הלקוחות לאימייל, ולכן כרגע אף אחד לא מקבל אותן באימייל. הן נשמרות ברשומה ומופיעות בפעמון.",
} as const;
