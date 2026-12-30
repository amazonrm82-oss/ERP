// issue #32 1.3 (owner 30 December 2026): the jump links of the lead card, under its sticky top part. Anchor links to the
// sections of the page (no page load); the labels are the owner's approved words, nothing else.
export const LEAD_SECTION_IDS = {
  activity: "lead-activity",
  details: "lead-details",
  tasks: "lead-tasks",
  documents: "lead-documents",
  more: "lead-more",
} as const;

export const LEAD_JUMP_LINKS: Array<{ href: string; label: string }> = [
  // the timeline
  { href: `#${LEAD_SECTION_IDS.activity}`, label: "פעילות" },
  // "פרטי הליד"
  { href: `#${LEAD_SECTION_IDS.details}`, label: "פרטים" },
  // the tasks card and the meetings card
  { href: `#${LEAD_SECTION_IDS.tasks}`, label: "משימות ופגישות" },
  // the files card ("קבצים")
  { href: `#${LEAD_SECTION_IDS.documents}`, label: "מסמכים" },
  // the side column's other sections: AI, completeness, score, referrals, tags, documents for signature, library, prefill, consents
  { href: `#${LEAD_SECTION_IDS.more}`, label: "עוד" },
];
