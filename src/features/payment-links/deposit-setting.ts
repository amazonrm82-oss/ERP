// QUO-19 part two (owner's answer (484) ב; migration quote_accept_deposit_link): when the customer accepts a quote on its page
// and the quote has a payment schedule, the database makes one payment link for the schedule's first step
// (app.quote_accept_deposit_link, called by public.quote_public_answer). Off until an owner or admin switches it on.

import { z } from "zod";

export const quoteDepositLinkSchema = z.object({
  quote_accept_deposit_link: z.preprocess((value) => value === "on" || value === "true", z.boolean()),
});

/** A stored switch, read defensively: anything but true is off. */
export function quoteDepositLinkOf(value: unknown): boolean {
  return value === true;
}
