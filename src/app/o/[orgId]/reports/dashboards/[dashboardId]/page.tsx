import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { EmptyState, FormError } from "@/components/ui/feedback";
import { Input, Label, Select } from "@/components/ui/field";
import { LockedState } from "@/components/ui/locked-state";
import { PageHeader } from "@/components/ui/page-header";
import { deleteDashboardAction } from "@/features/report-builder/actions";
import { DashboardGrid, type GridItem } from "@/features/report-builder/components/dashboard-grid";
import { AddWidgetForm, DashboardSettingsForm } from "@/features/report-builder/components/forms";
import { CustomReportExportButtons } from "@/features/report-builder/components/export-buttons";
import { ReportView } from "@/features/report-builder/components/report-view";
import { computedNotes } from "@/features/report-builder/export";
import { customReportPath, dashboardPath, dashboardsPath } from "@/features/report-builder/paths";
import {
  builderFields,
  getDashboard,
  listCustomReports,
  pipelineOptions,
  reportBuilderAccess,
  runReport,
  teamOptions,
  type RbFieldView,
} from "@/features/report-builder/queries";
import { dashboardFiltersFrom } from "@/features/report-builder/spec";
import type { RbObject } from "@/features/report-builder/catalog";
import { getMyPermissions } from "@/features/permissions/queries";
import { canExport } from "@/features/reports/request";
import { isAdminRole } from "@/features/settings/permissions";
import { orgPdfQuotaZero } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { isUuid } from "@/lib/paths";

export const metadata: Metadata = { title: "דשבורד" };

type Search = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * RPT-05: a grid of saved reports with one set of filters (dates, team with its sub-teams, sales process) for all of
 * them. Every widget runs with the viewer's own rights (RPT-06).
 */
export default async function DashboardPage({ params, searchParams }: { params: Promise<{ orgId: string; dashboardId: string }>; searchParams?: Promise<Search> }) {
  const { orgId, dashboardId } = await params;
  if (!isUuid(dashboardId)) notFound();
  const raw = (await searchParams) ?? {};
  const query = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, first(v)]));
  const context = await getOrgContext(orgId);
  const access = await reportBuilderAccess(orgId);
  const back = { href: dashboardsPath(orgId), label: "דשבורדים" };
  const found = await getDashboard(orgId, dashboardId);
  if (!found) notFound();
  const { dashboard, widgets } = found;
  if (!access.dashboards) {
    return (
      <>
        <PageHeader title={dashboard.name} back={back} />
        <LockedState title="דשבורדים אינם כלולים בחבילה הנוכחית" description="הדשבורד נשמר, ויחזור לפעול כשהיכולת תהיה בחבילה." />
      </>
    );
  }
  const canManage = isAdminRole(context.role) && context.canWrite;
  const filters = dashboardFiltersFrom(query);
  const [reports, teams, pipelines] = await Promise.all([listCustomReports(orgId), teamOptions(orgId), pipelineOptions(orgId)]);
  const reportById = new Map(reports.map((r) => [r.id, r]));
  const objects = [...new Set(widgets.flatMap((w) => (reportById.get(w.reportId)?.spec ? [reportById.get(w.reportId)!.spec!.object] : [])))];
  const fieldsByObject = new Map<RbObject, RbFieldView[]>(await Promise.all(objects.map(async (o) => [o, await builderFields(orgId, o)] as const)));
  const asked = { team: !!filters.team_id, pipeline: !!filters.pipeline_id };
  // owner (861) א: no export of the whole dashboard; each card has its own buttons, for whoever may export reports, with the
  // dashboard's filters so the file holds what the card shows (the route and the database judge the right again)
  const exportable = access.customReports && canExport(context.role, await getMyPermissions(orgId));
  const pdfZero = exportable ? await orgPdfQuotaZero(orgId) : false;

  const items: GridItem[] = await Promise.all(
    widgets.map(async (w): Promise<GridItem> => {
      const report = reportById.get(w.reportId);
      if (!report) return { id: w.id, name: "דוח", width: w.width, href: null, body: <p className="text-md text-ink-soft">הדוח לא זמין.</p> };
      if (!report.spec) return { id: w.id, name: report.name, width: w.width, href: customReportPath(orgId, report.id), body: <FormError message="הגדרות הדוח לא תקינות." /> };
      const result = await runReport(orgId, report.spec, filters);
      const body = !result.ok ? (
        <FormError message={result.message} />
      ) : result.value.allowed ? (
        <ReportView
          answer={result.value}
          fields={fieldsByObject.get(report.spec.object) ?? []}
          title={report.name}
          compact
          filtersAsked={asked}
          extraNotes={computedNotes(report.spec, fieldsByObject.get(report.spec.object) ?? [])}
        />
      ) : (
        <p className="text-md text-ink-soft">אין לכם גישה לדוח הזה.</p>
      );
      const footer =
        exportable && result.ok && result.value.allowed ? (
          <CustomReportExportButtons orgId={orgId} reportId={report.id} reportName={report.name} filters={filters} pdfZero={pdfZero} />
        ) : undefined;
      return { id: w.id, name: report.name, width: w.width, href: customReportPath(orgId, report.id), body, footer };
    }),
  );

  return (
    <>
      <PageHeader
        title={dashboard.name}
        description="כל דוח מציג רק את הרשומות שמותר לכם לראות."
        back={back}
        actions={
          canManage ? (
            <ConfirmButton title={`למחוק את הדשבורד "${dashboard.name}"?`} description="הדוחות השמורים עצמם נשארים." confirmLabel="מחיקה" action={deleteDashboardAction.bind(null, orgId, dashboard.id)}>
              מחיקת הדשבורד
            </ConfirmButton>
          ) : null
        }
      />
      <div className="space-y-5">
        <form method="get" action={dashboardPath(orgId, dashboard.id)} className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-surface p-4" aria-label="סינון הדשבורד">
          <div>
            <Label htmlFor="db-from">מתאריך</Label>
            <Input id="db-from" name="from" type="date" defaultValue={filters.from ?? ""} />
          </div>
          <div>
            <Label htmlFor="db-to">עד תאריך</Label>
            <Input id="db-to" name="to" type="date" defaultValue={filters.to ?? ""} />
          </div>
          {teams.length > 0 ? (
            <div>
              <Label htmlFor="db-team">צוות</Label>
              <Select id="db-team" name="team" defaultValue={filters.team_id ?? ""}>
                <option value="">כל הצוותים</option>
                {teams.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          {pipelines.length > 1 ? (
            <div>
              <Label htmlFor="db-pipeline">תהליך מכירה</Label>
              <Select id="db-pipeline" name="pipeline" defaultValue={filters.pipeline_id ?? ""}>
                <option value="">כל התהליכים</option>
                {pipelines.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          <Button type="submit" variant="secondary">
            סינון
          </Button>
          {filters.from || filters.team_id || filters.pipeline_id ? (
            <Link href={dashboardPath(orgId, dashboard.id)} className="text-md text-accent hover:underline">
              ניקוי הסינון
            </Link>
          ) : null}
          <p className="w-full text-sm text-ink-soft">תקופה חלה על תאריך הדוח שנבחר בכל דוח. בלי תקופה, דוח מסוג &quot;מספר&quot; משווה את התקופה שלו לתקופה שלפניה.</p>
        </form>
        {items.length === 0 ? (
          <EmptyState title="אין עדיין דוחות בדשבורד" description={canManage ? "הוסיפו דוח שמור מהרשימה למטה." : undefined} />
        ) : (
          <DashboardGrid orgId={orgId} dashboardId={dashboard.id} items={items} canEdit={canManage} />
        )}
        {canManage ? (
          <>
            <Card>
              <CardHeader title="הוספת דוח לדשבורד" />
              <CardBody>
                <AddWidgetForm orgId={orgId} dashboardId={dashboard.id} reports={reports.map((r) => ({ id: r.id, name: r.name }))} shared={dashboard.sharedRoles.length > 0} />
              </CardBody>
            </Card>
            <Card>
              <CardHeader title="הגדרות הדשבורד" />
              <CardBody>
                <DashboardSettingsForm orgId={orgId} dashboardId={dashboard.id} name={dashboard.name} roles={dashboard.sharedRoles} />
                <p className="mt-3 text-sm text-ink-soft">מי שהדשבורד משותף איתו רואה גם את הדוחות שבו.</p>
              </CardBody>
            </Card>
          </>
        ) : null}
      </div>
    </>
  );
}
