import type { Metadata } from "next";

import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { getFieldServiceAccess } from "@/features/field-service/access";
import { AssetForm } from "@/features/field-service/components/asset-form";
import { assetsPath, type FieldServiceSubject } from "@/features/field-service/paths";
import { linkedNames, subjectChoice } from "@/features/field-service/queries";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { must } from "@/lib/db-read";
import { isUuid } from "@/lib/paths";
import { firstParam } from "@/lib/search";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "נכס חדש" };

type Props = { params: Promise<{ orgId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

function subjectFrom(query: Record<string, string | string[] | undefined>): FieldServiceSubject | null {
  for (const kind of ["contact", "company", "deal"] as const) {
    const id = firstParam(query[kind]);
    if (isUuid(id)) return { kind, id };
  }
  return null;
}

// FSM-01: a new asset, opened by hand or from a contact, company or deal card (prefilled with it; a deal brings its
// contact and company, read with the user's session).
export default async function NewAssetPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const query = await searchParams;
  const [context, access, terms] = await Promise.all([getOrgContext(orgId), getFieldServiceAccess(orgId), getOrgTerms(orgId)]);
  const subject = subjectFrom(query);
  let contact: { id: string; label: string } | null = null;
  let company: { id: string; label: string } | null = null;
  let deal: { id: string; label: string } | null = null;
  if (subject?.kind === "contact") contact = await subjectChoice(orgId, subject);
  if (subject?.kind === "company") company = await subjectChoice(orgId, subject);
  if (subject?.kind === "deal") {
    deal = await subjectChoice(orgId, subject);
    if (deal) {
      const supabase = await createClient();
      const row = must(await supabase.from("deals").select("contact_id, company_id").eq("organization_id", orgId).eq("id", subject.id).maybeSingle(), "deal");
      const names = await linkedNames(orgId, row ? [row] : []);
      if (row?.contact_id && names.contacts.has(row.contact_id)) contact = { id: row.contact_id, label: names.contacts.get(row.contact_id) || "ללא שם" };
      if (row?.company_id && names.companies.has(row.company_id)) company = { id: row.company_id, label: names.companies.get(row.company_id) || "ללא שם" };
    }
  }
  return (
    <>
      <PageHeader title="נכס חדש" back={{ href: assetsPath(orgId), label: "נכסים מותקנים" }} />
      <Card>
        <CardBody>
          {context.canWrite && access.inPlan ? (
            <AssetForm
              orgId={orgId}
              assetId={null}
              initial={{ name: "", serial_number: "", installed_on: "", warranty_ends_on: "", address: "", notes: "", product: null, contact, company, deal }}
              terms={{ contact: terms.contact.singular, deal: terms.deal.singular }}
            />
          ) : (
            <p className="text-ink-soft">{access.inPlan ? "אין לכם הרשאה להוסיף נכס." : "שירות שטח לא כלול בחבילה של העסק."}</p>
          )}
        </CardBody>
      </Card>
    </>
  );
}
