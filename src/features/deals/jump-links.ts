// issue #32 1.3 (owner 30 December 2026): the jump links of the deal card, under its sticky top part. Anchor links to the
// sections of the page (no page load); the labels are the lead card's approved words (owner: "the same on the deal card").
export const DEAL_SECTION_IDS = {
  activity: "deal-activity",
  details: "deal-details",
  tasks: "deal-tasks",
  documents: "deal-documents",
  more: "deal-more",
} as const;

export const DEAL_JUMP_LINKS: Array<{ href: string; label: string }> = [
  // the timeline
  { href: `#${DEAL_SECTION_IDS.activity}`, label: "פעילות" },
  // "פרטי העסקה"
  { href: `#${DEAL_SECTION_IDS.details}`, label: "פרטים" },
  // the tasks card and the meetings card
  { href: `#${DEAL_SECTION_IDS.tasks}`, label: "משימות ופגישות" },
  // the files card ("קבצים")
  { href: `#${DEAL_SECTION_IDS.documents}`, label: "מסמכים" },
  // the side column's other sections, from the AI assistant down: AI, checklist, scripts, forecast, completeness, contacts,
  // duplicate and follow-up, tags
  { href: `#${DEAL_SECTION_IDS.more}`, label: "עוד" },
];
