import "server-only";

import { unstable_rethrow } from "next/navigation";

import { getAiAvailability, getAiEnabled } from "@/features/ai/queries";
import { getOrgContext } from "@/features/shell/queries";

/**
 * AI-07: whether a list offers free-language filtering: AI is on in the business and open (its subprocessor in force),
 * and the person is not a viewer (the database refuses a viewer a credit anyway). A failed read offers nothing and never
 * breaks the list.
 */
export async function aiFilterOffered(orgId: string): Promise<boolean> {
  try {
    const context = await getOrgContext(orgId);
    if (context.role === "viewer") return false;
    if (!(await getAiEnabled(orgId))) return false;
    return (await getAiAvailability()).inForce;
  } catch (error) {
    unstable_rethrow(error);
    return false;
  }
}
