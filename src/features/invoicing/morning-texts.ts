// DOC-06 (owner (479) ב): what a person is told while the owner's switch `invoice_provider_morning` is off.
export const MORNING_OFF = "הפקה דרך Morning כבויה כרגע.";
// DOC-06 (owner (501)): a payment recorded with the method "אחר" is never sent to Morning.
export const MORNING_PAYMENT_OTHER =
  'תשלום שנרשם באמצעי תשלום "אחר" לא נשלח ל-Morning. שנו את אמצעי התשלום ברישום התשלום (למשל מזומן, העברה בנקאית או אפליקציית תשלום), או הסירו אותו מהמסמך, ונסו שוב.';
// DOC-06 (owner (502)): Morning refuses a cheque without its account number.
export const MORNING_CHEQUE_ACCOUNT =
  "כדי להפיק קבלה ב-Morning צריך למלא מספר חשבון בצ'ק. בעלים או מנהל מוסיפים מספר חשבון בתיקון התשלום, ואז מנסים שוב.";
