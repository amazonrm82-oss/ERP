import type { Metadata } from "next";

import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { ProjectCreateForm } from "@/features/projects/components/project-create-form";
import { projectsPath } from "@/features/projects/paths";
import { listProjectTemplates, wonDealOptions } from "@/features/projects/queries";
import { getOrgContext } from "@/features/shell/queries";
import { zoneDate } from "@/lib/format";
import { isUuid } from "@/lib/paths";

export const metadata: Metadata = { title: "פרויקט חדש" };

type Props = {
  params: Promise<{ orgId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** PRJ-01: a project by hand: from a won deal (preselected from the deal page) and a template. */
export default async function NewProjectPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const dealParam = (await searchParams).deal;
  const dealId = typeof dealParam === "string" && isUuid(dealParam) ? dealParam : undefined;
  const context = await getOrgContext(orgId);
  const [deals, templates] = await Promise.all([wonDealOptions(orgId, dealId), listProjectTemplates(orgId)]);
  const active = templates.filter((template) => template.isActive);
  return (
    <>
      <PageHeader title="פרויקט חדש" back={{ href: projectsPath(orgId), label: "פרויקטים" }} />
      <Card>
        <CardBody>
          {context.canWrite ? (
            <ProjectCreateForm
              orgId={orgId}
              deals={deals}
              templates={active.map((template) => ({ id: template.id, name: template.name }))}
              dealId={dealId}
              defaultTemplateId={active.length === 1 ? active[0].id : undefined}
              today={zoneDate(new Date(), context.org.timeZone)}
            />
          ) : (
            <p className="text-ink-soft">אין לכם הרשאה לפתוח פרויקטים.</p>
          )}
        </CardBody>
      </Card>
    </>
  );
}
