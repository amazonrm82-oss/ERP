import Link from "next/link";
import { unstable_rethrow } from "next/navigation";

import { serverLog } from "@/lib/log-server";

import { aiSettingsPath } from "../paths";
import { getAiAvailability, getAiEnabled } from "../queries";
import { AI_SETUP_TEXTS, type SetupTemplateChoice } from "../setup-ai";
import { aiNotYetText } from "../texts";

import { AiSetupPanel } from "./ai-setup-panel";

type Props = { orgId: string; templates: SetupTemplateChoice[] };

/**
 * AIX-01: the setup wizard's "הקמה בשיחה" (the wizard is for owners and admins of a writable business). While AI is off
 * it says where to switch it on; until AI opens it says when; a failed read never breaks the wizard (nothing shown).
 */
export async function AiSetupCard({ orgId, templates }: Props) {
  let enabled: boolean;
  let availability: Awaited<ReturnType<typeof getAiAvailability>> | null = null;
  try {
    enabled = await getAiEnabled(orgId);
    if (enabled) availability = await getAiAvailability();
  } catch (error) {
    unstable_rethrow(error);
    await serverLog("warn", "ai.setup_card_failed", { org_id: orgId });
    return null;
  }
  if (!enabled) {
    return (
      <p className="text-sm text-ink-soft">
        {`${AI_SETUP_TEXTS.title}: אפשר לתאר את העסק במילים ולקבל הצעת הקמה, כשה-AI מופעל. `}
        <Link href={aiSettingsPath(orgId)} className="font-medium text-accent underline underline-offset-4 hover:text-accent-strong">
          להגדרות AI
        </Link>
      </p>
    );
  }
  if (availability && !availability.inForce) return <p className="text-sm text-ink-soft">{aiNotYetText(availability.opensOn)}</p>;
  return <AiSetupPanel orgId={orgId} templates={templates} />;
}
