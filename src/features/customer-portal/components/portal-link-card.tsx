import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { getOrgContext } from "@/features/shell/queries";
import { formatDate } from "@/lib/format";

import type { PortalCustomer } from "../link-actions";
import { getPortalLinkStatus } from "../queries";
import { PortalLinkPanel } from "./portal-link-panel";

type Props = {
  orgId: string;
  customer: PortalCustomer;
  recipient: { name: string | null; phoneE164: string | null; email: string | null };
};

/**
 * PTL-02..PTL-04: "אזור אישי ללקוח" on the contact and company cards: one secret link where the customer sees the quotes,
 * documents and payment links waiting for them. For owners, admins and whoever records payments or documents (owner (954) ב; the database decides); hidden while
 * the plan lacks the key and no link exists.
 */
export async function PortalLinkCard({ orgId, customer, recipient }: Props) {
  const status = await getPortalLinkStatus(orgId, customer);
  if (!status || (!status.feature && !status.exists)) return null;
  const context = await getOrgContext(orgId);
  const titleId = `portal-${customer.id}`;
  return (
    <Card aria-labelledby={titleId}>
      <CardHeader id={titleId} title="אזור אישי ללקוח" />
      <CardBody>
        <PortalLinkPanel
          orgId={orgId}
          customer={customer}
          active={status.active}
          exists={status.exists}
          feature={status.feature}
          createdText={status.createdAt ? formatDate(status.createdAt) : ""}
          businessName={context.org.name}
          recipient={recipient}
        />
      </CardBody>
    </Card>
  );
}
