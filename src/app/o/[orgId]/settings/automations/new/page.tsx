import type { Metadata } from "next";
import Link from "next/link";
import { notFound, unstable_rethrow } from "next/navigation";

import { BackIcon } from "@/components/ui/icons";
import { getAiAvailability, getAiEnabled } from "@/features/ai/queries";
import { aiNotYetText } from "@/features/ai/texts";
import { NewAutomationBuilder } from "@/features/automations/components/ai-draft-card";
import { getLookups } from "@/features/automations/queries";
import { canManageAutomations } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { getOrgContext } from "@/features/shell/queries";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "אוטומציה חדשה" };

type Props = { params: Promise<{ orgId: string }> };

export default async function NewAutomationPage({ params }: Props) {
  const { orgId } = await params;
  const { role, canWrite } = await getOrgContext(orgId);
  // PRM-01: a member with the automations permission manages them too
  if (!canManageAutomations(role, await getMyPermissions(orgId)) || !canWrite) {
    notFound();
  }
  const [lookups, ai] = await Promise.all([getLookups(orgId), aiDraftOffer(orgId)]);
  return (
    <div className="max-w-3xl space-y-4">
      <Link href={paths.settingsAutomations(orgId)} className="inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink">
        <BackIcon className="size-4" />
        כל האוטומציות
      </Link>
      <h2 className="text-xl font-semibold">אוטומציה חדשה</h2>
      <NewAutomationBuilder orgId={orgId} lookups={lookups} ai={ai} />
    </div>
  );
}

/**
 * AIX-04: whether the page offers "an automation from a sentence": AI on in the business, and while its subprocessor entry
 * is not in force the line that says when it opens. A failed read offers nothing and never breaks the page.
 */
async function aiDraftOffer(orgId: string): Promise<"on" | { notYet: string } | null> {
  try {
    if (!(await getAiEnabled(orgId))) return null;
    const availability = await getAiAvailability();
    return availability.inForce ? "on" : { notYet: aiNotYetText(availability.opensOn) };
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }
}
