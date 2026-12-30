/**
 * Issue #30: marks a list, board or calendar page, so the business frame (src/app/o/[orgId]/layout.tsx, `main`) lets it
 * use the full width, up to 1600px; forms and record cards keep 1152px. ListTools and the deals board carry the same mark.
 */
export function WidePage() {
  return <span hidden data-wide-page="" />;
}
