import { TIME_ZONE } from "@/lib/app";

import type { NoticePart, PublicNoticeContact } from "@/features/privacy-center/wordings";

import { own } from "../own";
import type { CustomerFormat, CustomerLocaleFile, CustomerTexts } from "./types";

// HEB-07: the English customer pages and PDFs (owner's answer (533) ב). DRAFT wording written by the developers until a
// native editor goes over it (the version below). What a business typed (titles, line names, notes, terms, template
// bodies) is never translated. Legal wordings with a registered version (the accepting and signing checkboxes, the privacy
// notice) stay in Hebrew, the binding text, with this file's draft translation under them (owner (680) ב).

/** Marks the English wording as a draft; a change to the wording is a new version. */
export const EN_TEXTS_VERSION = "en-draft-2";

// CNS-09 / CNS-10: the channels of the unsubscribe and preferences pages
const EN_CHANNELS: Record<string, string> = { email: "email", sms: "SMS", whatsapp: "WhatsApp" };

const EN_DOCUMENT_TYPES: Record<string, string> = {
  tax_invoice: "Tax invoice",
  tax_invoice_receipt: "Tax invoice/receipt",
  receipt: "Receipt",
  credit_invoice: "Credit invoice",
  proforma: "Proforma invoice",
  opening_balance: "Opening balance",
};
const EN_PAYMENT_METHODS: Record<string, string> = {
  credit: "Credit card",
  transfer: "Bank transfer",
  cash: "Cash",
  cheque: "Cheque",
  bit_paybox: "Bit or PayBox",
  standing_order: "Standing order",
  other: "Other",
};
const EN_BILLING: Record<string, string> = { one_time: "One-time", monthly: "Monthly", quarterly: "Quarterly", yearly: "Yearly" };
const EN_ORDER_STATUS: Record<string, string> = {
  draft: "Draft",
  new: "New",
  in_progress: "In progress",
  partly_delivered: "Partly delivered",
  delivered: "Delivered",
  cancelled: "Cancelled",
};
const EN_MEETING_FORMAT: Record<string, string> = { in_person: "In-person meeting", phone: "Phone call", video: "Video call", other: "Other" };
const EN_NO_VAT: Record<string, string> = { eilat: "Eilat", abroad: "Customer abroad", other: "Other" };

/** Owner (680) ב: the DRAFT translation of the privacy notice under a public page (publicFormNoticeParts, notice-draft-3);
 * the Hebrew notice above it is the binding one. The business's name and contacts are shown as given. */
function noticeParts(contact: PublicNoticeContact): NoticePart[] {
  const business = contact.business?.replace(/\s+/g, " ").trim() || null;
  const who = business ? `the business ${business}` : "the business this page belongs to";
  const reach = [contact.email, contact.phone].map((v) => v?.replace(/\s+/g, " ").trim()).filter((v): v is string => Boolean(v));
  const head = [
    `The details you give here go to ${who}, which controls the information, so it can get back to you and give you the service.`,
    "Giving the details is voluntary; no law requires you to give them.",
    "The information is kept in the Mexuz system, which processes it for the business only, and it will not be given to others unless the law requires it.",
    "You may see your information and ask to correct it",
  ].join(" ");
  if (reach.length === 0) return [{ text: `${head}, by contacting the business.` }];
  const parts: NoticePart[] = [{ text: `${head}, by contacting the business: ` }];
  reach.forEach((value, index) => {
    if (index > 0) parts.push({ text: " or " });
    parts.push({ text: value, ltr: true });
  });
  parts.push({ text: "." });
  return parts;
}

const DECISION_REPLIES_EN: Record<string, string> = {
  accepted: "Thank you. Your approval and signature were saved.",
  rejected: "Thank you. Your answer was saved.",
  already_decided: "An answer was already saved for this.",
  changed: "The document changed since you opened it. The page was refreshed; please read it again.",
  closed: "This can no longer be answered.",
  invalid: "Some details are missing or not valid. Please check and try again.",
  rate_limited: "Too many tries in a short time. Please try again in a few minutes.",
  failed: "Something went wrong. Please try again in a moment.",
};

const texts: CustomerTexts = {
  common: {
    offline: "No connection to the server right now. Check your internet connection and try again.",
    rateLimited: "This page was opened too many times in a short time. Please try again in a few minutes.",
    contactPrefix: "For details, contact ",
    languageNav: "Page language",
    byPhone: "by phone at",
    downloadPdf: "Download PDF",
    print: "Print",
    printOrSave: "Print or save as PDF",
    pay: "Pay",
    payOf: (what: string) => ` for ${what}`,
    payNewWindow: " (opens in a new window, on the payment company's page)",
    builtWith: "Built with ",
    newWindow: " (opens in a new window)",
    accessibility: "Accessibility statement",
    logoOf: (business: string) => `${business} logo`,
    logoGeneric: "Business logo",
  },
  doc: {
    taxId: "Business or company number:",
    number: "Number:",
    draftNoNumber: "Draft, no number yet",
    date: (d: string) => `Date: ${d}`,
    to: "To",
    attention: "Attn.",
    customerId: "ID number:",
    description: "Description",
    quantity: "Qty",
    unitPrice: "Unit price",
    discount: "Discount",
    amount: "Amount",
    withVat: "incl. VAT",
    beforeVat: "before VAT",
    beforeVatLabel: "Total before VAT",
    linesSum: (vatWord: string) => `Lines total (${vatWord})`,
    vat: "VAT",
    summary: "Summary",
    notes: "Notes",
    terms: "Terms",
    discountInline: (d: string) => `, discount ${d}`,
    billing: (code) => own(EN_BILLING, code) ?? code,
    servedFor: (name: string) => `For: ${name}`,
    bundleParts: "Bundle items",
    scheduleTitle: "Payment schedule",
    bankTitle: "Bank transfer details",
    bankRow: { bank: "Bank", branch: "Branch", account: "Account number", accountName: "Account name" },
  },
  quoteDoc: {
    aria: (title: string) => `Quote: ${title}`,
    heading: "Quote",
    validUntil: (d: string) => `Valid until: ${d}`,
    details: "Quote details",
    noLines: "This quote has no lines.",
    caption: (vatWord: string) => `Quote lines, prices ${vatWord}`,
    linesAria: "Quote lines",
    totalToPay: "Total to pay",
    optionalIn: "Optional, included in the total",
    optionalOut: "Optional, not included in the total",
    optionalOutNote: "Optional lines that were not ticked are not included in the total.",
    alternative: (name) => `Option: ${name}`,
    alternativesTitle: "The options in this quote",
    alternativesNote: "The summary below leaves the options out. Each option's total is shown here; the customer chooses one when accepting the quote.",
    scheduleAlternativesNote: "The schedule's amounts follow the option chosen when the quote is accepted.",
    noVat: (reason, note) => `Quote without VAT: ${reason === "other" && note ? note : (EN_NO_VAT[reason] ?? reason)}`,
  },
  orderDoc: {
    heading: "Order confirmation",
    deliveriesTitle: "Deliveries",
    deliveryNumber: (n) => `Delivery ${n}`,
    deliveryStatus: { pending: "Being prepared", shipped: "Shipped", delivered: "Delivered", returned: "Returned" },
    carrier: (c) => `Carrier: ${c}`,
    tracking: (n) => `Tracking number: ${n}`,
    trackLink: "Track the delivery",
    trackNewWindow: " (opens in a new window, on the carrier's site)",
    shippedOn: (d) => `Shipped on ${d}`,
    deliveredOn: (d) => `Delivered on ${d}`,
    notTaxInvoice: "not a tax invoice",
    delivery: (d: string) => `Delivery date: ${d}`,
    details: "Order details",
    shipping: "Shipping address",
    noLines: "This order has no lines.",
    caption: (vatWord: string) => `Order lines, prices ${vatWord}`,
    linesAria: "Order lines",
    total: "Total",
    thisDocIs: (notInvoice: string) => `This document is ${notInvoice}.`,
  },
  quotePage: {
    notFound: "The quote was not found, or the link is no longer valid. For a new link, contact the business that sent it.",
    notConfigured: "The quote is not available right now.",
    newVersionOf: "This is the new version of quote",
    quoteWord: "Quote",
    status: {
      rejected: "Your answer to this quote was already saved: the quote was not approved.",
      cancelled: "The business cancelled this quote.",
      expired: "This quote has expired.",
    },
    wasValidUntil: (d: string) => ` It was valid until ${d}.`,
    draftVersion: "An updated version is being prepared.",
    replacedLead: "There is a new version of this quote, and it is shown here.",
    replacedQuote: "Quote",
    replacedTail: "was replaced by it.",
    acceptedOn: (d: string) => `Approved on ${d}.`,
    accepted: "The quote was approved.",
    addendumOf: "An addition to quote",
    addendumTail: ", which was already approved.",
    pdfAsSent: "The document as sent (before your choice)",
    addenda: "Approved additions to this quote",
    rejected: "The quote was declined. If something changed, you can contact the business that sent it.",
  },
  orderPage: {
    notFound: "The order was not found, or the link is no longer valid. For a new link, contact the business that sent it.",
    notConfigured: "The order is not available right now.",
    orderWord: "Order",
    cancelled: "The business cancelled this order.",
    accepted: "You approved the order",
    rejected: "You declined the order",
    on: (d: string) => ` on ${d}.`,
    status: (code) => `Order status: ${own(EN_ORDER_STATUS, code) ?? code}.`,
  },
  decision: {
    quoteTitle: "Your answer to the quote",
    orderTitle: "Your answer to the order",
    quoteDecline: "Decline the quote",
    orderDecline: "Decline the order",
    acceptSign: "Approve and sign",
    fullName: "Full name",
    idOptional: "ID number (optional)",
    signature: "Signature",
    drawn: "Draw with a finger or the mouse",
    typed: "The full name I typed",
    namePlaceholder: "Your name will appear here",
    evidence: "With the signature we keep the name, the signature, the time, the IP address and the browser, as evidence of the approval.",
    back: "Back",
    reason: "What is the reason? (optional)",
    clearSignature: "Clear the signature",
    wordingTranslation:
      "I have read the quote and its terms, and I approve it. My signature here is as binding as a handwritten signature.",
    orderWordingTranslation:
      "I have read the order details, the amounts and the payment schedule, and I approve it. My signature here is as binding as a handwritten signature.",
    replies: DECISION_REPLIES_EN,
    alternativesTitle: "Choose an option",
    alternativesHelp: "This quote holds several options. Choose one; the total follows your choice.",
    alternativesPick: "Choose an option to accept the quote.",
    optionalTitle: "Optional lines",
    optionalHelp: "Tick what you would like to add to the quote. The total follows your choice.",
    optionalOnly: "The total includes only what you ticked.",
    choiceTotal: "Total to pay for your choice",
    choiceDiscount: "The quote's discount is larger than the lines you chose. Tick more lines or contact the business.",
    questionTitle: "A question for the representative",
    questionLabel: "What would you like to ask?",
    questionHint: (max: number) => `Up to ${max} characters. The answer will come from the business that sent the quote.`,
    questionSend: "Send the question",
    questionReplies: {
      sent: "Your question was sent. The business will get back to you soon.",
      invalid: "Write a question of up to 500 characters and 20 lines.",
      closed: "A question cannot be sent about this quote. You can contact the business that sent it.",
      rate_limited: "Too many questions were sent in a short time. Please try again later.",
      failed: "The question could not be sent. Please try again in a moment.",
    },
  },
  sign: {
    notFound: "The document was not found, or the link is no longer valid. For a new link, contact the business that sent it.",
    notConfigured: "The document is not available right now.",
    cancelled: "The business cancelled this document.",
    expired: "The signing link has expired.",
    signedOn: (d: string) => `You signed the document on ${d}.`,
    signed: "The document was signed.",
    downloadSigned: "Download the signed document (PDF)",
    validUntil: (d: string) => `Valid until ${d}.`,
    textErased: "Personal details were removed from the document after signing (privacy erasure)",
    title: "Sign the document",
    evidence: "With the signature we keep the name, the signature, the time, the IP address and the browser, as evidence of the signing.",
    fieldsLegend: "Details to fill in",
    required: (label: string) => `${label} (required)`,
    choose: "Choose",
    fieldError: "Please check the value in this field.",
    wordingTranslation:
      "I have read the document and I approve its content. My signature here is as binding as a handwritten signature.",
    replies: {
      signed: "Thank you. The document was signed.",
      already_signed: "This document was already signed.",
      closed: "This document can no longer be signed.",
      changed: "The document changed since you opened it. The page was refreshed; please read it again.",
      invalid: "Some details are missing or not valid. Please check and try again.",
      rate_limited: "Too many tries in a short time. Please try again in a few minutes.",
      failed: "Something went wrong. Please try again in a moment.",
    },
  },
  statement: {
    title: "Account statement",
    notFound: "The link is not available. It may have been cancelled or replaced by a new link. For a link, contact the business that sent it.",
    notConfigured: "The account statement is not available right now.",
    to: "To: ",
    asOf: (d: string) => `As of ${d}`,
    open: "Balance to pay",
    overdue: "Of which overdue",
    credit: "Credit in your favour",
    creditNote: "The credit is shown separately and was not yet set off against the balance to pay.",
    noDebts: "No open debts. Thank you!",
    openDocs: "Open documents",
    from: (d: string) => `Dated ${d}`,
    dueInline: (d: string) => ` · due ${d}`,
    amountInline: (m: string) => `Amount: ${m}`,
    balanceInline: (m: string) => `Balance: ${m}`,
    docCol: "Document",
    dateCol: "Date",
    dueCol: "Due",
    amountCol: "Amount",
    balanceCol: "Balance",
    lateCol: "Overdue",
    payCol: "Payment",
    totalToPay: "Total to pay",
    paymentsTitle: "Payments received in the last 12 months",
    noPayments: "No payments were received in this period.",
    methodCol: "Payment method",
    footerA: "This page shows the open debts and the payments received according to the records of ",
    footerB: " as of today. It is not an accounting document. For questions about the account, contact the business.",
    moreDocs: (n: number) =>
      n <= 0 ? null : n === 1 ? "And one more open document not shown here. The amounts above include it." : `And ${n} more open documents not shown here. The amounts above include them.`,
    morePayments: (n: number) => (n <= 0 ? null : n === 1 ? "And one earlier payment not shown here." : `And ${n} earlier payments not shown here.`),
    imported: "Imported, not included in the total",
    late: (days: number) => (days <= 0 ? null : days === 1 ? "1 day overdue" : `${days} days overdue`),
  },
  document: {
    srTitle: "Document",
    notFound: "The link is not available. It may have been cancelled or replaced by a new link. For a link, contact the business that sent it.",
    notConfigured: "The document page is not available right now.",
    cancelled: "This document was cancelled. For details, contact the business that sent it.",
    date: "Date:",
    due: "Due:",
    allocation: "Allocation number:",
    payState: "Payment status:",
    lines: "Details",
    total: "Total",
    beforeVat: "Before VAT",
    vat: "VAT",
    vatExempt: "VAT exempt",
    discountInline: (m: string) => ` · discount ${m}`,
    balance: "Balance to pay",
    paid: "Paid",
    partial: "Partly paid",
    partialLate: "Partly paid, the balance is overdue",
    unpaid: "Awaiting payment",
    unpaidLate: "Awaiting payment, overdue",
    transferred: "Replaced by a tax invoice",
  },
  booking: {
    notFound: "The page was not found or is not active.",
    unavailable: "Booking is not possible right now.",
    notConfigured: "Booking is not available right now.",
    noReps: "No representatives are available right now.",
    callBusiness: "To arrange a time, you can call the business:",
    minutes: (n: number) => `${n} minutes`,
    withRep: (rep: string) => ` · with ${rep}`,
    branch: (name: string) => `Branch: ${name}`,
    hours: "Opening hours",
    otherTime: "Choose another time",
    chooseTime: "Choose a time",
    noTimes: "No free times this week.",
    weeks: "Weeks",
    prevWeek: "Previous week",
    nextWeek: "Next week",
    clock: (zone: string) => `Times are in ${zone === "Asia/Jerusalem" ? "Israel" : zone} time.`,
    fullName: "Full name",
    phone: "Phone",
    emailOptional: "Email (optional)",
    optional: (label: string) => `${label} (optional)`,
    nameRequired: "Please write a name.",
    phoneInvalid: "Please write a valid phone number.",
    answerRequired: "Please answer this question.",
    submitting: "Booking…",
    submit: "Book the meeting",
    booked: "The meeting is booked",
    moved: "The meeting was moved",
    with: (rep: string) => ` with ${rep}`,
    format: (code: string) => own(EN_MEETING_FORMAT, code) ?? "",
    addToCalendar: "Add to calendar",
    personalLink: "Your personal link to cancel or change",
    keepLink: "Keep it: it is shown only now.",
    keepDetails: "Keep these details. To change or cancel, contact the business.",
    icsName: "meeting.ics",
    waitlistTitle: "No time that suits you?",
    waitlistIntro: "You can join the waiting list for a day you choose. When a time frees up, the business will get back to you.",
    waitlistFor: (day: string) => `Waiting list for ${day}`,
    waitlistSubmit: "Join the waiting list",
    waitlistSubmitting: "Sending…",
    waitlisted: "You are on the waiting list",
    waitlistedNote: "When a time frees up on that day, the business will call you.",
    waitlistOtherDay: "Choose another day",
    deposit: (amount: string) => `A deposit of ${amount} is needed to book.`,
    depositNext: "You pay the deposit through the personal link shown after booking.",
    depositPending: "A link to pay the deposit is waiting on your personal link.",
    depositNotMade: "The business will get back to you about the deposit.",
    // PKG-04: the cancellation policy
    policyTitle: "Cancellation policy",
    policyLate: (hours: number, what: string) => `Cancelling less than ${hours} hours before the meeting: ${what}.`,
    policyNoShow: (what: string) => `Not showing up: ${what}.`,
    policyEntry: "one entry is used from your punch card",
    policyFee: (amount: string) => `a cancellation fee of ${amount}`,
    policyLateNow: "Cancelling now counts as a late cancellation under the business's policy.",
    weekdays: [
      { key: "sun", label: "Sunday" },
      { key: "mon", label: "Monday" },
      { key: "tue", label: "Tuesday" },
      { key: "wed", label: "Wednesday" },
      { key: "thu", label: "Thursday" },
      { key: "fri", label: "Friday" },
      { key: "sat", label: "Saturday" },
    ],
    // by the booking routes' reply code (the keys of their Hebrew MESSAGES) or a field's name
    replies: {
      slotTaken: "This time is no longer free. Please choose another time.",
      notFound: "The page was not found or is not active.",
      notConfigured: "Booking is not set up yet.",
      unavailable: "This cannot be done right now.",
      badRequest: "We could not read the details that were sent.",
      tooLarge: "The details that were sent are too long.",
      rateLimited: "Too many tries in a short time. Please try again in a few minutes.",
      closed: "Booking on this page is closed for now. Please try again in an hour.",
      waitlistClosed: "The waiting list of this page is closed.",
      waitlistFull: "The waiting list of this page is full right now.",
      waitlistDay: "You cannot join the waiting list for this day. Please choose another day.",
      tooLate: "The meeting can no longer be cancelled or changed here. To cancel, please call the business.",
      confirmClosed: "This meeting can no longer be confirmed: it has started or was cancelled.",
      error: "Something went wrong. Please try again in a moment.",
      invalid: "Some details are missing or not valid. Please check and try again.",
      failed: "Something went wrong. Please try again in a moment.",
      full_name: "Please write a name.",
      phone: "Please write a valid phone number.",
      email: "The email address is not valid.",
    },
  },
  manage: {
    notFound: "The link was not found or is no longer active.",
    unavailable: "Meetings cannot be changed right now.",
    title: (business: string) => `Your meeting with ${business}`,
    withRep: (rep: string) => `with ${rep}`,
    cancelledNote: "The meeting was cancelled.",
    past: "The meeting already took place or has ended.",
    notice: (hours: number) =>
      hours === 0
        ? "until the meeting starts"
        : hours === 24
          ? "until a day before the meeting"
          : hours === 48
            ? "until two days before the meeting"
            : hours === 1
              ? "until an hour before the meeting"
              : `until ${hours} hours before the meeting`,
    tooLate: (notice: string) => `You can cancel or change here ${notice}, and that time has passed.`,
    callToCancel: "To cancel, please call:",
    canChange: (notice: string) => `You can cancel or change here ${notice}.`,
    newTime: (when: string) => `The new time: ${when}`,
    orOther: "Or choose another time",
    confirmed: "Thank you, you confirmed the meeting.",
    confirm: "Confirm the meeting",
    cancelTitle: "Cancel the meeting?",
    cancelDescription: "The business will be told about the cancellation. You can book a new meeting on the booking page.",
    cancel: "Cancel the meeting",
    changeFailed: "Something went wrong. Please try again in a moment.",
    change: "Move the meeting to this time",
    changeNote: "The earlier meeting will be cancelled, and the business will be told.",
    depositTitle: (amount: string) => `Deposit: ${amount}`,
    depositPay: "Pay the deposit",
    depositPaid: "The deposit was paid. Thank you!",
    depositPreparing: "The payment page is being prepared. Please refresh in a minute.",
    depositClosed: "The deposit link is no longer active. Please contact the business.",
  },
  prefs: {
    title: "Mailing preferences",
    unsubscribeTitle: "Unsubscribe from the mailing list",
    intro: "Here you choose whether to get marketing messages from us on this channel. Service messages, such as a meeting reminder, keep coming.",
    removeAll: "Unsubscribe from all channels",
    removeAllLine: "Stops our marketing messages on every channel.",
    removedAll: "You were unsubscribed from all channels.",
    saved: "The changes were saved.",
    refused: "This channel cannot be turned back on here. You can contact the business.",
    unsubscribeOnly:
      "This link can only stop the messages. To subscribe again, use the link in the latest message you got from us, or contact the business.",
    unsubscribeIntro: (channel) => `Stop getting marketing messages from us by ${EN_CHANNELS[channel]}?`,
    unsubscribeNote: "Service messages, such as a meeting reminder, keep coming.",
    unsubscribeButton: "Yes, unsubscribe me",
    unsubscribed: "You were unsubscribed from the mailing list.",
    unsubscribedLine: "We will not send you more marketing messages on this channel. Service messages, such as a meeting reminder, keep coming.",
    morePreferences: "More preferences",
    draft: "The wording on this page is a draft.",
    channelLine: (channel) => `Marketing messages by ${EN_CHANNELS[channel]}`,
    confirmIntro: (channel) =>
      `You asked on a form to get updates and offers from us by ${EN_CHANNELS[channel]}. To confirm, tick the box and press "Save". If you did not ask, there is nothing to do.`,
    states: { in: "Getting messages", out: "Not getting messages", unknown: "Not chosen" },
    save: "Save",
    saving: "Saving…",
    removing: "Unsubscribing…",
    notFound: "The link is not available. For a new link, contact the business that sent it.",
    notConfigured: "The page is not available right now.",
    replies: {
      not_found: "The link is not available. For a new link, contact the business that sent it.",
      rate_limited: "Too many tries in a short time. Please try again in a few minutes.",
      failed: "Something went wrong. Please try again in a moment.",
    },
  },
  legal: {
    draftLabel: "Translation (draft):",
    binding: "The Hebrew wording is the binding version.",
    privacyNotice: noticeParts,
  },
  pdf: {
    pageOf: (page, count) => `Page ${page} of ${count}`,
    remadeOn: (day) => `Made again on ${day} from the stored data`,
    remadeAsSent: ", as sent",
    remadeAsAccepted: ", as accepted",
    quoteFile: (number, title) => (number ? `Quote ${number}` : `Quote - ${title}`),
    quoteTitle: (number, title) => (number ? `Quote ${number}` : `Quote: ${title}`),
    quotePageNote: (number) => `Quote ${number}`,
    optionalChosen: "Optional, chosen by the customer",
    optionalNotChosen: "Optional, not chosen",
    optionalOutAccepted: "Optional lines the customer did not choose are not included in the summary.",
    scheduleStep: "Payment",
    scheduleDue: "When",
    schedulePercent: "Percent",
    scheduleAmount: "Amount",
    signedQuoteFile: (base) => `${base} - signed`,
    signedQuoteTitle: (title) => `${title} (signed)`,
    signedQuoteMark: "Approved and signed by the customer",
    signedQuoteHeading: "The customer's approval and signature",
    signedQuotePageNote: (number) => (number ? `Quote ${number}, signed` : "Signed quote"),
    quoteFingerprint: (fingerprint) => `Fingerprint of the approval, SHA-256: ${fingerprint}`,
    signerName: (name) => `Signed by: ${name}`,
    signedAt: (when) => `Signed on ${when}`,
    moment: (day, time) => `${day} at ${time}`,
    wordingWithText: (version, text) => `Approval wording (version ${version}): ${text}`,
    wordingVersion: (version) => `Approval wording version: ${version}`,
    inPersonWith: (rep) => `Signed in person, in the presence of ${rep}`,
    inPersonDevice: "Signed in person, on the business's device",
    docTaxId: (id) => `Business no. ${id}`,
    idNumber: (id) => `ID number: ${id}`,
    docFingerprint: (fingerprint) => `Fingerprint of the document, SHA-256: ${fingerprint}`,
    docFieldsFingerprint: (fingerprint) => `Fingerprint of the document with the filled-in details, SHA-256: ${fingerprint}`,
    signedDocTitle: (title) => `${title} (signed)`,
    signedDocMark: "Signed by the customer",
    signedDocHeading: "The customer's signature",
    signedDocPageNote: (title) => `${title}, signed`,
    fieldsErased: "The details the signer filled in were removed from the document (privacy erasure).",
    orderFile: (number) => (number ? `Order confirmation ${number}` : "Order confirmation"),
    statementFile: "Account statement",
    statementTitle: (customer) => (customer ? `Account statement: ${customer}` : "Account statement"),
    statementPageNote: (day) => `Account statement as of ${day}`,
    statementPaymentsTable: "Payments received",
    bankElsewhere: "The bank details appear on the page the customer sees",
  },
  documentTypes: EN_DOCUMENT_TYPES,
  paymentMethods: EN_PAYMENT_METHODS,
};

const enMoney = new Intl.NumberFormat("en-IL", { style: "currency", currency: "ILS" });
const enMoneyWhole = new Intl.NumberFormat("en-IL", { style: "currency", currency: "ILS", maximumFractionDigits: 0 });
const enNumber = new Intl.NumberFormat("en-IL");
const enDate = new Intl.DateTimeFormat("en-IL", { dateStyle: "medium", timeZone: TIME_ZONE });
const enDateTime = new Intl.DateTimeFormat("en-IL", { dateStyle: "medium", timeStyle: "short", timeZone: TIME_ZONE });

const format: CustomerFormat = {
  money: (agorot) => {
    const value = (agorot ?? 0) / 100;
    return Number.isInteger(value) ? enMoneyWhole.format(value) : enMoney.format(value);
  },
  number: (value) => enNumber.format(value),
  date: (iso) => {
    if (!iso) return "";
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "" : enDate.format(date);
  },
  dateTime: (iso) => {
    if (!iso) return "";
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "" : enDateTime.format(date);
  },
  longDay: (day) =>
    new Intl.DateTimeFormat("en-IL", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`)),
  rate: (bp) => `${(bp / 100).toLocaleString("en-IL", { maximumFractionDigits: 2 })}%`,
};

export const en: CustomerLocaleFile = { code: "en", name: "English", dir: "ltr", tag: "en-IL", version: EN_TEXTS_VERSION, format, texts };
