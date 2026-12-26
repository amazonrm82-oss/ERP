import type { Metadata } from "next";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ChatIcon } from "@/components/ui/icons";
import { CallScriptItem, NewCallScriptForm } from "@/features/call-scripts/components/call-script-forms";
import { CALL_SCRIPTS_MAX } from "@/features/call-scripts/defaults";
import { listCallScripts } from "@/features/call-scripts/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { listPlaybookPipelines } from "@/features/stage-checklists/queries";

export const metadata: Metadata = { title: "תסריטי שיחה" };

type Props = { params: Promise<{ orgId: string }> };

/** PLB-02: call scripts and objection answers, shown on the deal card by stage. Everyone reads them; owners and admins edit. */
export default async function CallScriptsPage({ params }: Props) {
  const { orgId } = await params;
  const { role, canWrite } = await getOrgContext(orgId);
  if (!(await orgHasFeature(orgId, "call_scripts"))) {
    return (
      <Card aria-labelledby="call-scripts-title">
        <CardHeader id="call-scripts-title" title="תסריטי שיחה" />
        <EmptyState compact icon={<ChatIcon />} title="לא כלול בחבילה הנוכחית" description="תסריטי שיחה ותשובות להתנגדויות עוד לא פתוחים בחבילה של העסק." />
      </Card>
    );
  }
  const editable = isAdminRole(role) && canWrite;
  const [scripts, pipelines] = await Promise.all([listCallScripts(orgId), listPlaybookPipelines(orgId)]);
  const stages = pipelines.flatMap((p) =>
    p.stages.filter((s) => s.kind === "open").map((s) => ({ id: s.id, label: pipelines.length > 1 ? `${p.name}: ${s.name}` : s.name })),
  );

  return (
    <div className="space-y-6">
      <Card aria-labelledby="call-scripts-title">
        <CardHeader id="call-scripts-title" title="תסריטי שיחה" />
        <CardBody className="space-y-2 pb-0 text-md text-ink-soft">
          <p>תסריט שיחה ותשובה להתנגדות מוצגים בכרטיס העסקה, לפי השלב שבו העסקה נמצאת. בלי שלב, הנוסח מוצג בכל השלבים.</p>
        </CardBody>
        {scripts.length > 0 ? (
          <ul className="mt-3 divide-y divide-line border-t border-line">
            {scripts.map((script) => (
              <li key={script.id} className="px-4 py-4 sm:px-5">
                <CallScriptItem orgId={orgId} script={script} stages={stages} editable={editable} />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState compact icon={<ChatIcon />} title="עוד אין תסריטים" description={editable ? "מוסיפים תסריט ראשון בטופס שלמטה." : "בעלי העסק ומנהלי המערכת מוסיפים תסריטים."} className="mt-3 border-t border-line" />
        )}
      </Card>
      {editable && scripts.length < CALL_SCRIPTS_MAX ? (
        <Card aria-labelledby="call-script-new">
          <CardHeader id="call-script-new" title="תסריט או תשובה חדשים" />
          <CardBody>
            <NewCallScriptForm orgId={orgId} stages={stages} />
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
