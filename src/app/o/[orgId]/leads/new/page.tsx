import type { Metadata } from "next";

import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { activeReasonNames } from "@/features/disqualify-reasons/queries";
import { ScannableLeadForm } from "@/features/ai/components/card-scan";
import { scanModeParam } from "@/features/ai/card-scan-ai";
import { cardScanOffered } from "@/features/ai/card-scan-server";
import { getBranchPicker } from "@/features/branches/queries";
import { getLeadLookups } from "@/features/leads/queries";
import { requestedProductEnabled } from "@/features/requested-product/queries";
import { ReadOnlyNotice } from "@/features/shell/components/read-only-notice";
import { getOrgTerms } from "@/features/terminology/queries";
import { getOrgContext } from "@/features/shell/queries";
import { paths } from "@/lib/paths";

export async function generateMetadata({ params }: { params: Promise<{ orgId: string }> }): Promise<Metadata> {
  // FLD-10: the business's own word
  return { title: (await getOrgTerms((await params).orgId)).lead.newOne };
}

type Props = { params: Promise<{ orgId: string }>; searchParams: Promise<{ scan?: string | string[] }> };

export default async function NewLeadPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  // BIZ-06 (746 ב): "סריקת כרטיס ביקור" from the "+" menu opens the scan at once; "סריקת מסמך" opens the document scan
  const scanOpen = scanModeParam((await searchParams).scan);
  const { canWrite, user } = await getOrgContext(orgId);
  const term = (await getOrgTerms(orgId)).lead;
  const back = { href: paths.leads(orgId), label: term.plural };

  if (!canWrite) {
    return (
      <>
        <PageHeader title={term.newOne} back={back} />
        <ReadOnlyNotice />
      </>
    );
  }

  const [{ statuses, sources }, fields, reasons, products, branchPicker, scan] = await Promise.all([
    getLeadLookups(orgId),
    listFieldDefinitions(orgId, "lead"),
    activeReasonNames(orgId),
    // LEAD-04
    requestedProductEnabled(orgId),
    // BRN-01
    getBranchPicker(orgId),
    // BIZ-06: "סריקת כרטיס" while AI is on and open
    cardScanOffered(orgId),
  ]);

  return (
    <div className="max-w-2xl">
      <PageHeader title={term.newOne} back={back} />
      <Card>
        <CardBody>
          <ScannableLeadForm scan={scan} scanOpen={scanOpen} orgId={orgId} userId={user.id} statuses={statuses} sources={sources} fields={fields} reasons={reasons} products={products} branches={branchPicker.pick ? branchPicker.options : undefined} />
        </CardBody>
      </Card>
    </div>
  );
}
