// TKT-02 (owner's answer (1026) ב, migration ticket_auto_open): a web form marked "opens a support ticket" and a shared inbox
// marked "opens support tickets" open one on the record the inquiry or email reached (the contact, else the lead), through the
// existing intake and inbound paths. An unproven sender writing to an existing record gets a fixed text ((996) א). Caps: 3
// automatic tickets a record and 200 a business in 24 hours. WhatsApp waits until it is real; the portal opens tickets since
// migration portal_ticket_submit (opened_via portal).

/** The hidden input that says the form editor showed the switch (the business has the tickets key); without it the stored value stays. */
export const FORM_TICKET_MARKER = "opens_ticket_shown";

export const FORM_TICKET_LABEL = "כל פנייה מהטופס פותחת גם פנייה לשירות";

export const FORM_TICKET_HINT =
  "הפנייה לשירות נפתחת על הלקוח או הליד שהטופס הגיע אליהם: הנושא הוא שם הטופס והתיאור הוא ההודעה. עד 3 פניות אוטומטיות לאותה רשומה ביממה.";

export const INBOX_TICKET_LABEL = "כל אימייל לתיבה פותח פנייה לשירות";

export const INBOX_TICKET_HINT =
  "הפנייה נפתחת על הלקוח או הליד של השולח, עם נושא האימייל ותוכנו. אם השולח לא אומת והרשומה כבר קיימת, הפנייה נפתחת עם טקסט קבוע בלבד, בלי תוכן האימייל.";

/** How a ticket was opened (tickets.opened_via), for the ticket's page. */
export const OPENED_VIA_LABELS: Record<string, string> = {
  manual: "נפתחה ידנית",
  form: "נפתחה מטופס באתר",
  email: "נפתחה מאימייל לתיבה משותפת",
  portal: "נפתחה מהאזור האישי של הלקוח",
};
