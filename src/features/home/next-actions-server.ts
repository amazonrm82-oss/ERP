import "server-only";

import { getWaitingLeads } from "@/features/leads/waiting";
import { getOrgModules } from "@/features/modules/queries";
import { getOrgTerms } from "@/features/terminology/queries";

import { nextActions, type NextActions } from "./next-actions";
import { getMyDay } from "./queries";

/**
 * AIX-03: "מה הלאה" for the signed-in person, read with their own session: the same reads and rules as My day, so the
 * AI ordering is asked about exactly the list the page shows (never a list the browser sent).
 */
export async function loadNextActions(orgId: string, userId: string, timeZone: string): Promise<NextActions> {
  const [day, modules, terms] = await Promise.all([getMyDay(orgId, userId, timeZone), getOrgModules(orgId), getOrgTerms(orgId)]);
  const waitingLeads = modules.leads ? await getWaitingLeads(orgId, userId) : { leads: [], truncated: false };
  return nextActions({
    orgId,
    now: new Date(),
    today: day.today,
    timeZone,
    terms,
    tasks: day.tasks,
    waitingLeads: waitingLeads.leads,
    meetings: day.meetings,
    quotes: day.waitingQuotesAll,
    dealsWithoutNextStep: day.dealsWithoutNextStep.deals,
  });
}
