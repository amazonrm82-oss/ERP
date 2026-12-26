import "server-only";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { orgHasFeature } from "@/features/settings/queries";

import { CALL_SCRIPT_KIND_LABELS, scriptsForStage } from "../defaults";
import { listCallScripts } from "../queries";

/** PLB-02: the call scripts and objection answers of the deal's current stage, on the deal card (only with the plan key). */
export async function DealScriptsSection({ orgId, stageId, stageName }: { orgId: string; stageId: string; stageName: string }) {
  if (!(await orgHasFeature(orgId, "call_scripts"))) return null;
  const scripts = scriptsForStage(await listCallScripts(orgId, stageId), stageId);
  if (scripts.length === 0) return null;
  return (
    <Card aria-labelledby="deal-scripts-title" className="print:hidden">
      <CardHeader id="deal-scripts-title" title="תסריטי שיחה" />
      <CardBody className="space-y-2">
        <p className="text-sm text-ink-soft">לשלב &quot;{stageName}&quot;</p>
        <ul className="space-y-2">
          {scripts.map((script) => (
            <li key={script.id}>
              <details className="rounded-md border border-line px-3 py-2">
                <summary className="cursor-pointer text-md font-medium break-words">
                  {script.title}
                  <span className="text-sm font-normal text-ink-soft"> · {CALL_SCRIPT_KIND_LABELS[script.kind]}</span>
                </summary>
                <p className="mt-2 text-md whitespace-pre-line break-words">{script.body}</p>
              </details>
            </li>
          ))}
        </ul>
      </CardBody>
    </Card>
  );
}
