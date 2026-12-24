import type { Metadata } from "next";

import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { listCompanyOptions } from "@/features/companies/queries";
import { getOrgModules } from "@/features/modules/queries";
import { ScannableContactForm } from "@/features/ai/components/card-scan";
import { scanModeParam } from "@/features/ai/card-scan-ai";
import { cardScanOffered } from "@/features/ai/card-scan-server";
import { canSetCustomerPriceList } from "@/features/billing/queries";
import { listPriceLists } from "@/features/price-lists/queries";
import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { listRecordTypes } from "@/features/record-type-options/queries";
import { ReadOnlyNotice } from "@/features/shell/components/read-only-notice";
import { getOrgTerms } from "@/features/terminology/queries";
import { getOrgContext } from "@/features/shell/queries";
import { paths } from "@/lib/paths";

export async function generateMetadata({ params }: { params: Promise<{ orgId: string }> }): Promise<Metadata> {
  // FLD-10: the business's own word
  return { title: (await getOrgTerms((await params).orgId)).contact.newOne };
}

type Props = { params: Promise<{ orgId: string }>; searchParams: Promise<{ scan?: string | string[] }> };

export default async function NewContactPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  // BIZ-06 (746 ב): "סריקת כרטיס ביקור" from the "+" menu opens the scan at once; "סריקת מסמך" opens the document scan
  const scanOpen = scanModeParam((await searchParams).scan);
  const { canWrite } = await getOrgContext(orgId);
  const term = (await getOrgTerms(orgId)).contact;
  const back = { href: paths.contacts(orgId), label: term.plural };

  if (!canWrite) {
    return (
      <>
        <PageHeader title={term.newOne} back={back} />
        <ReadOnlyNotice />
      </>
    );
  }

  // LEAD-08: with companies switched off there is no company field (null)
  const [companies, fields, types, priceLists, canSetPriceList, scan] = await Promise.all([
    getOrgModules(orgId).then((modules) => (modules.companies ? listCompanyOptions(orgId) : null)),
    listFieldDefinitions(orgId, "contact"),
    listRecordTypes(orgId, "contact"),
    listPriceLists(orgId),
    canSetCustomerPriceList(orgId),
    // BIZ-06: "סריקת כרטיס" while AI is on and open
    cardScanOffered(orgId),
  ]);

  return (
    <div className="max-w-2xl">
      <PageHeader title={term.newOne} back={back} />
      <Card>
        <CardBody>
          <ScannableContactForm scan={scan} scanOpen={scanOpen} orgId={orgId} companies={companies} fields={fields} types={types} priceLists={canSetPriceList ? priceLists : null} />
        </CardBody>
      </Card>
    </div>
  );
}
