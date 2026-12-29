import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError } from "@/components/ui/feedback";
import { LockedState } from "@/components/ui/locked-state";
import { PageHeader } from "@/components/ui/page-header";
import { AdvancedFilter } from "@/features/list-filters/components/advanced-filter";
import { BuilderForm } from "@/features/report-builder/components/builder-form";
import { SaveReportForm } from "@/features/report-builder/components/forms";
import { ReportView } from "@/features/report-builder/components/report-view";
import { computedNotes } from "@/features/report-builder/export";
import { objectLabels } from "@/features/report-builder/labels";
import { customReportPath, customReportsPath, reportBuilderPath } from "@/features/report-builder/paths";
import { builderFields, filterFieldsOf, getCustomReport, reportBuilderAccess, runReport } from "@/features/report-builder/queries";
import { specFromParams, specToParams } from "@/features/report-builder/spec";
import { isAdminRole } from "@/features/settings/permissions";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { isUuid } from "@/lib/paths";

export const metadata: Metadata = { title: "בונה הדוחות" };

type Search = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * RPT-04: the report builder. The report on screen is its URL; it runs with the viewer's session (RLS decides what is
 * counted, RPT-06). Every member with the plan may explore; owners and admins save, and choose whom a report is shared with.
 */
export default async function ReportBuilderPage({ params, searchParams }: { params: Promise<{ orgId: string }>; searchParams?: Promise<Search> }) {
  const { orgId } = await params;
  const raw = (await searchParams) ?? {};
  const query: Record<string, string | undefined> = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, first(v)]));
  const context = await getOrgContext(orgId);
  const access = await reportBuilderAccess(orgId);
  const back = { href: customReportsPath(orgId), label: "דוחות מותאמים" };
  if (!access.customReports) {
    return (
      <>
        <PageHeader title="בונה הדוחות" back={back} />
        <LockedState title="בונה הדוחות אינו כלול בחבילה הנוכחית" description="בעלי העסק רואים את החבילות ב&quot;הגדרות > חבילה ושימוש&quot;." />
      </>
    );
  }
  const canManage = isAdminRole(context.role) && context.canWrite;
  const reportId = query.id && isUuid(query.id) ? query.id : null;
  const saved = reportId ? await getCustomReport(orgId, reportId) : null;
  if (reportId && !saved) notFound();
  // opening a saved report for editing starts from its own spec
  const spec = saved?.spec && !query.o ? saved.spec : specFromParams(query);
  const [fields, terms] = await Promise.all([builderFields(orgId, spec.object), getOrgTerms(orgId)]);
  const result = await runReport(orgId, spec);
  const keep = { ...specToParams({ ...spec, filter: null }), ...(reportId ? { id: reportId } : {}) };
  const action = reportBuilderPath(orgId);
  const title = saved?.name ?? "הדוח";

  return (
    <>
      <PageHeader
        title={saved ? `עריכת דוח: ${saved.name}` : "בונה הדוחות"}
        description="בחרו מה סופרים, סננו, קבצו לפי שדה אחד או שניים ובחרו איך להציג. הדוח מציג רק רשומות שמותר לכם לראות."
        back={saved ? { href: customReportPath(orgId, saved.id), label: saved.name } : back}
      />
      <div className="space-y-5">
        <Card>
          <CardHeader title="הגדרות הדוח" />
          <CardBody className="space-y-4">
            <BuilderForm action={action} spec={spec} fields={fields} objectLabels={objectLabels(terms)} reportId={reportId} />
            <AdvancedFilter fields={filterFieldsOf(fields)} current={spec.filter} listPath={action} keep={keep} skipped={0} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="התוצאה" />
          <CardBody>
            {!result.ok ? (
              <FormError message={result.message} />
            ) : result.value.allowed ? (
              <ReportView answer={result.value} fields={fields} title={title} extraNotes={computedNotes(spec, fields)} />
            ) : (
              <p className="text-md text-ink-soft">אין לכם גישה לדוחות של העסק הזה.</p>
            )}
          </CardBody>
        </Card>
        {canManage && result.ok && result.value.allowed ? (
          <Card>
            <CardHeader title={saved ? "שמירת השינויים" : "שמירת הדוח"} />
            <CardBody>
              <SaveReportForm orgId={orgId} reportId={saved?.id ?? null} spec={spec} name={saved?.name ?? ""} roles={saved?.sharedRoles ?? []} />
            </CardBody>
          </Card>
        ) : null}
      </div>
    </>
  );
}
