import type { Metadata } from "next";
import { notFound, unstable_rethrow } from "next/navigation";

import { PageHeader } from "@/components/ui/page-header";
import { getOrgTerms } from "@/features/terminology/queries";
import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { withoutComputed } from "@/features/computed-fields/config";
import { getAiAvailability, getAiEnabled } from "@/features/ai/queries";
import { backgroundJobsReady } from "@/features/background/user-token";
import { ImportWizard } from "@/features/imports/components/import-wizard";
import { importableProductFields } from "@/features/imports/product-rows";
import { canEditCatalog, canImportWith } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "ייבוא מקובץ" };

type Props = { params: Promise<{ orgId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function NewImportPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  // "?entity=product" from the products list (PRD-05); deals and tasks (IMP-03)
  const asked = (await searchParams).entity;
  const initialEntity = asked === "product" || asked === "deal" || asked === "task" ? asked : "lead";
  const { role, canWrite } = await getOrgContext(orgId);
  // PRM-01: a member with the import permission too; products also need the catalog permission
  const granted = await getMyPermissions(orgId);
  if (!canWrite || !canImportWith(role, granted)) {
    notFound();
  }
  const catalog = canEditCatalog(role, granted);
  const [lead, contact, company, deal, product, terms, documents, punchCards] = await Promise.all([
    // FLD-12: a computed field is never a column of a file of rows
    listFieldDefinitions(orgId, "lead").then(withoutComputed),
    listFieldDefinitions(orgId, "contact").then(withoutComputed),
    listFieldDefinitions(orgId, "company").then(withoutComputed),
    listFieldDefinitions(orgId, "deal").then(withoutComputed),
    // owner (1038) א: product fields too, for whoever may import products
    catalog ? listFieldDefinitions(orgId, "product").then(importableProductFields) : Promise.resolve([]),
    // FLD-10: the business's words for leads, contacts and deals
    getOrgTerms(orgId),
    // GAP-12: the opening balance column needs the documents key
    orgHasFeature(orgId, "documents"),
    // GAP-12: the punch card balance columns need the punch_cards key
    orgHasFeature(orgId, "punch_cards"),
  ]);
  // AIX-02: the AI suggestion is offered while AI is on and open; a failed read only hides it
  const canAi = await aiOpen(orgId);
  // AIX-02 (review M2): a field marked sensitive is never offered to, nor its column sent to, the AI suggestion
  const short = (defs: typeof lead) => defs.map((d) => ({ key: d.key, label: d.label, sensitive: d.privacyClass === "sensitive" }));

  return (
    <>
      <PageHeader title="ייבוא מקובץ" back={{ href: paths.imports(orgId), label: "ייבוא וייצוא" }} />
      <ImportWizard
        orgId={orgId}
        customFields={{ lead: short(lead), contact: short(contact), company: short(company), deal: short(deal), task: [], product: short(product) }}
        canCreateFields={isAdminRole(role)}
        canImportProducts={catalog}
        canOpeningBalance={documents && isAdminRole(role)}
        canPunchCards={punchCards && isAdminRole(role)}
        initialEntity={initialEntity === "product" && !catalog ? "lead" : initialEntity}
        terms={terms}
        canBackground={backgroundJobsReady()}
        canAi={canAi}
      />
    </>
  );
}

async function aiOpen(orgId: string): Promise<boolean> {
  try {
    return (await getAiEnabled(orgId)) && (await getAiAvailability()).inForce;
  } catch (error) {
    unstable_rethrow(error);
    return false;
  }
}
