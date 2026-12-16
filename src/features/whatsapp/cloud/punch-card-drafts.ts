// Owner (776) ב: the two DRAFT WhatsApp Cloud templates a business with punch cards and WhatsApp gets once (021507,
// app.punch_card_whatsapp_draft_texts; a unit test reads the migration). Utility, Hebrew; {{1}} the customer's first name,
// {{2}} the card's name, {{3}} the entries left (low) or the last day (expiry). The business submits them to Meta itself.
export const PUNCH_CARD_WHATSAPP_DRAFT_WORDING = "pc-wa-draft-1";

export const PUNCH_CARD_WHATSAPP_DRAFTS = [
  { kind: "low", name: "punch_card_low", body: "שלום {{1}}, בכרטיסייה {{2}} {{3}}. לפרטים אפשר לענות להודעה הזו." },
  { kind: "expiry", name: "punch_card_expiry", body: "שלום {{1}}, הכרטיסייה {{2}} בתוקף עד {{3}}. לפרטים אפשר לענות להודעה הזו." },
] as const;
