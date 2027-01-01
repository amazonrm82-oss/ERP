import type { Metadata } from "next";

import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { getFieldServiceAccess } from "@/features/field-service/access";
import { ServiceCallForm } from "@/features/field-service/components/service-call-form";
import { serviceCallsPath } from "@/features/field-service/paths";
import { linkedNames, listAssets, listServiceCallTypes, listTechnicians } from "@/features/field-service/queries";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { must } from "@/lib/db-read";
import { isUuid } from "@/lib/paths";
import { firstParam } from "@/lib/search";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "קריאת שירות חדשה" };

type Props = { params: Promise<{ orgId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

type Links = { contact_id: string | null; company_id: string | null; deal_id: string | null };

// FSM-02: a new service call, opened by hand or from a ticket (TKT-01), a deal, an asset, a contact or a company. What it is
// opened from is read with the user's session and prefills the customer; the database judges every link again.
export default async function NewServiceCallPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const query = await searchParams;
  const [context, access, terms, types, technicians] = await Promise.all([
    getOrgContext(orgId),
    getFieldServiceAccess(orgId),
    getOrgTerms(orgId),
    listServiceCallTypes(orgId),
    listTechnicians(orgId),
  ]);
  const supabase = await createClient();
  const param = (key: string) => {
    const value = firstParam(query[key]);
    return isUuid(value) ? value : null;
  };
  let links: Links = { contact_id: param("contact"), company_id: param("company"), deal_id: param("deal") };
  let ticketId = "";
  let assetId = "";
  let source: "manual" | "ticket" | "deal" = links.deal_id ? "deal" : "manual";
  const ticket = param("ticket");
  const asset = param("asset");
  if (ticket) {
    const row = must(await supabase.from("tickets").select("id, contact_id, company_id").eq("organization_id", orgId).eq("id", ticket).maybeSingle(), "ticket");
    if (row) {
      ticketId = row.id;
      source = "ticket";
      links = { contact_id: row.contact_id, company_id: row.company_id, deal_id: null };
    }
  } else if (asset) {
    const row = must(await supabase.from("assets").select("id, contact_id, company_id, deal_id").eq("organization_id", orgId).eq("id", asset).maybeSingle(), "asset");
    if (row) {
      assetId = row.id;
      links = { contact_id: row.contact_id, company_id: row.company_id, deal_id: row.deal_id };
    }
  } else if (links.deal_id) {
    const row = must(await supabase.from("deals").select("contact_id, company_id").eq("organization_id", orgId).eq("id", links.deal_id).maybeSingle(), "deal");
    links = { ...links, contact_id: row?.contact_id ?? null, company_id: row?.company_id ?? null };
  }
  const names = await linkedNames(orgId, [links]);
  const choice = (id: string | null, map: Map<string, string>) => (id && map.has(id) ? { id, label: map.get(id) || "ללא שם" } : null);
  const contact = choice(links.contact_id, names.contacts);
  const company = choice(links.company_id, names.companies);
  const deal = choice(links.deal_id, names.deals);
  if (source === "deal" && !deal) source = "manual";
  const customer = contact ? { kind: "contact" as const, id: contact.id } : company ? { kind: "company" as const, id: company.id } : undefined;
  const assets = (await listAssets(orgId, customer ? { subject: customer } : {})).items.map((a) => ({ id: a.id, name: a.serial_number ? `${a.name} (${a.serial_number})` : a.name }));

  return (
    <>
      <PageHeader title="קריאת שירות חדשה" back={{ href: serviceCallsPath(orgId), label: "קריאות שירות" }} />
      <Card>
        <CardBody>
          {context.canWrite && access.inPlan ? (
            <ServiceCallForm
              orgId={orgId}
              callId={null}
              initial={{
                type_id: "",
                asset_id: assetId,
                technician_id: "",
                status: "open",
                description: "",
                window_date: "",
                window_from: "",
                window_until: "",
                contact,
                company,
                deal,
                ticket_id: ticketId,
                source,
              }}
              types={types.map((t) => ({ id: t.id, name: t.name, isActive: t.is_active }))}
              technicians={technicians}
              assets={assets}
              terms={{ contact: terms.contact.singular, deal: terms.deal.singular }}
            />
          ) : (
            <p className="text-ink-soft">{access.inPlan ? "אין לכם הרשאה לפתוח קריאת שירות." : "שירות שטח לא כלול בחבילה של העסק."}</p>
          )}
        </CardBody>
      </Card>
    </>
  );
}
