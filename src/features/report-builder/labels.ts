import type { OrgTerms } from "@/features/terminology/terms";
import { recordTypeNames } from "@/lib/record-types";

import type { RbObject } from "./catalog";

/** The objects' names in the business's own words (FLD-10). */
export function objectLabels(terms: OrgTerms): Record<RbObject, string> {
  return {
    lead: recordTypeNames("lead", terms).plural,
    contact: recordTypeNames("contact", terms).plural,
    company: recordTypeNames("company", terms).plural,
    deal: recordTypeNames("deal", terms).plural,
    task: recordTypeNames("task", terms).plural,
    meeting: "פגישות",
    activity: "פעילות בציר הזמן",
  };
}
