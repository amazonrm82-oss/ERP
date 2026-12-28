import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDate, formatDateTime } from "@/lib/format";

import { getCustomerNote, getProjectStatusLink } from "../queries";
import { ProjectStatusLinkPanel } from "./project-status-link-panel";

type Props = { orgId: string; projectId: string; projectName: string; businessName: string };

/**
 * PRJ-07: "עדכון ללקוח" on the project card: the short update and the secret link where the customer sees the project's
 * stage, progress and dates. For whoever may edit the project (the database decides; else the card is not shown); hidden
 * while the plan lacks the key and no link exists.
 */
export async function ProjectStatusCard({ orgId, projectId, projectName, businessName }: Props) {
  const status = await getProjectStatusLink(orgId, projectId);
  if (!status || (!status.feature && !status.exists)) return null;
  const note = await getCustomerNote(orgId, projectId);
  return (
    <Card aria-labelledby="project-customer-status">
      <CardHeader id="project-customer-status" title="עדכון ללקוח" />
      <CardBody>
        <ProjectStatusLinkPanel
          orgId={orgId}
          projectId={projectId}
          projectName={projectName}
          businessName={businessName}
          active={status.active}
          exists={status.exists}
          createdText={status.createdAt ? formatDate(status.createdAt) : ""}
          note={note.note ?? ""}
          noteText={note.at ? `העדכון נכתב ב-${formatDateTime(note.at)}.` : ""}
        />
      </CardBody>
    </Card>
  );
}
