import type { Metadata } from "next";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { CheckSquareIcon } from "@/components/ui/icons";
import { isAdminRole } from "@/features/settings/permissions";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { StageChecklistEditor } from "@/features/stage-checklists/components/checklist-settings";
import { listChecklistItems, listPlaybookPipelines } from "@/features/stage-checklists/queries";

export const metadata: Metadata = { title: "רשימות תיוג לשלבים" };

type Props = { params: Promise<{ orgId: string }> };

/** PLB-01: what must happen before a deal leaves each open stage. Everyone reads it; owners and admins edit. */
export default async function StageChecklistsPage({ params }: Props) {
  const { orgId } = await params;
  const { role, canWrite } = await getOrgContext(orgId);
  const inPlan = await orgHasFeature(orgId, "stage_checklists");
  if (!inPlan) {
    return (
      <Card aria-labelledby="stage-checklists-title">
        <CardHeader id="stage-checklists-title" title="רשימות תיוג לשלבים" />
        <EmptyState compact icon={<CheckSquareIcon />} title="לא כלול בחבילה הנוכחית" description="רשימת תיוג לכל שלב בתהליך המכירה עוד לא פתוחה בחבילה של העסק." />
      </Card>
    );
  }
  const editable = isAdminRole(role) && canWrite;
  const [pipelines, items] = await Promise.all([listPlaybookPipelines(orgId), listChecklistItems(orgId)]);

  return (
    <div className="space-y-6">
      <Card aria-labelledby="stage-checklists-title">
        <CardHeader id="stage-checklists-title" title="רשימות תיוג לשלבים" />
        <CardBody className="space-y-2 text-md text-ink-soft">
          <p>לכל שלב פתוח בתהליך המכירה אפשר להגדיר מה צריך לקרות לפני שעוברים לשלב הבא. הנציג מסמן את הפריטים בכרטיס העסקה.</p>
          <p>כשמעבירים עסקה קדימה (לשלב מאוחר יותר או לזכייה), פריטי חובה שלא סומנו מתבקשים בחלון המעבר. מעבר אחורה או להפסד לא מבקש דבר.</p>
        </CardBody>
      </Card>
      {pipelines.map((pipeline) => (
        <Card key={pipeline.id} aria-labelledby={`pipeline-${pipeline.id}`}>
          <CardHeader id={`pipeline-${pipeline.id}`} title={`תהליך המכירה "${pipeline.name}"`} />
          <CardBody className="space-y-5">
            {pipeline.stages
              .filter((stage) => stage.kind === "open")
              .map((stage) => (
                <section key={stage.id} aria-label={stage.name} className="space-y-2">
                  <h3 className="font-medium">{stage.name}</h3>
                  <StageChecklistEditor orgId={orgId} stageId={stage.id} stageName={stage.name} items={items.filter((item) => item.stageId === stage.id)} editable={editable} />
                </section>
              ))}
          </CardBody>
        </Card>
      ))}
    </div>
  );
}
