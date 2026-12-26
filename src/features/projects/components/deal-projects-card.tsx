import Link from "next/link";

import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";

import { newProjectPath, projectPath } from "../paths";
import { getProjectsAccess, listProjects } from "../queries";

type Props = { orgId: string; dealId: string; dealWon: boolean; canCreate: boolean };

/** PRJ-01: a deal's projects, and "פתיחת פרויקט" on a won deal. Only while the projects module is on. */
export async function DealProjectsCard({ orgId, dealId, dealWon, canCreate }: Props) {
  const access = await getProjectsAccess(orgId);
  if (!access.on) return null;
  const projects = await listProjects(orgId, { dealId });
  if (projects.length === 0 && !(dealWon && canCreate)) return null;
  return (
    <Card aria-labelledby="deal-projects-title">
      <CardHeader id="deal-projects-title" title="פרויקטים" />
      <CardBody className="space-y-3">
        {projects.length > 0 ? (
          <ul className="space-y-1">
            {projects.map((project) => (
              <li key={project.id}>
                <Link href={projectPath(orgId, project.id)} className="break-words text-accent-strong hover:underline">
                  {project.name}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-ink-soft">לעסקה עוד אין פרויקט.</p>
        )}
        {dealWon && canCreate ? (
          <ButtonLink href={newProjectPath(orgId, dealId)} variant="secondary" size="sm">
            פתיחת פרויקט
          </ButtonLink>
        ) : null}
      </CardBody>
    </Card>
  );
}
