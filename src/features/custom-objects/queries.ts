import "server-only";

import { orgHasFeature } from "@/features/settings/queries";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { CUSTOM_OBJECT_PAGE_SIZE, isCustomObjectIcon, type CustomObjectRecord, type CustomObjectType } from "./model";

type TypeRow = { id: string; name_singular: string; name_plural: string; icon: string | null; is_active: boolean; position: number };
type RecordRow = {
  id: string;
  object_type_id: string;
  title: string;
  custom_fields: unknown;
  contact_id: string | null;
  deal_id: string | null;
  owner_id: string | null;
  created_at: string;
  updated_at: string;
};

const TYPE_COLUMNS = "id, name_singular, name_plural, icon, is_active, position";
const RECORD_COLUMNS = "id, object_type_id, title, custom_fields, contact_id, deal_id, owner_id, created_at, updated_at";

function toType(row: TypeRow): CustomObjectType {
  return {
    id: row.id,
    singular: row.name_singular,
    plural: row.name_plural,
    icon: isCustomObjectIcon(row.icon) ? row.icon : null,
    isActive: row.is_active,
    position: row.position,
  };
}

function toRecord(row: RecordRow): CustomObjectRecord {
  const values = row.custom_fields && typeof row.custom_fields === "object" && !Array.isArray(row.custom_fields) ? (row.custom_fields as Record<string, unknown>) : {};
  return {
    id: row.id,
    typeId: row.object_type_id,
    title: row.title,
    customFields: values,
    contactId: row.contact_id,
    dealId: row.deal_id,
    ownerId: row.owner_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Whether the business's plan holds custom objects (app.org_has_feature's rule; off in every plan until the owner assigns it). */
export async function customObjectsInPlan(orgId: string): Promise<boolean> {
  return orgHasFeature(orgId, "custom_objects");
}

/** The business's object types, in order (members read them). */
export async function listCustomObjectTypes(orgId: string, options: { activeOnly?: boolean } = {}): Promise<CustomObjectType[]> {
  const supabase = await createClient();
  let query = supabase.from("custom_object_types").select(TYPE_COLUMNS).eq("organization_id", orgId);
  if (options.activeOnly) query = query.eq("is_active", true);
  const rows = must(await query.order("position", { ascending: true }).order("created_at", { ascending: true }), "custom object types");
  return (rows as TypeRow[]).map(toType);
}

export async function getCustomObjectType(orgId: string, typeId: string): Promise<CustomObjectType | null> {
  const supabase = await createClient();
  const row = must(await supabase.from("custom_object_types").select(TYPE_COLUMNS).eq("organization_id", orgId).eq("id", typeId).maybeSingle(), "custom object type");
  return row ? toType(row as TypeRow) : null;
}

/** One page of a type's records the person reads (RLS decides), newest first; a search matches the title. */
export async function listCustomObjectRecords(orgId: string, typeId: string, options: { q?: string; page?: number } = {}): Promise<{ records: CustomObjectRecord[]; hasMore: boolean }> {
  const supabase = await createClient();
  const page = Math.max(1, options.page ?? 1);
  const from = (page - 1) * CUSTOM_OBJECT_PAGE_SIZE;
  let query = supabase.from("custom_object_records").select(RECORD_COLUMNS).eq("organization_id", orgId).eq("object_type_id", typeId);
  const term = (options.q ?? "").replace(/[%_\\,()"*]/g, " ").trim();
  if (term !== "") query = query.ilike("title", `%${term}%`);
  const rows = must(
    await query.order("created_at", { ascending: false }).order("id", { ascending: true }).range(from, from + CUSTOM_OBJECT_PAGE_SIZE),
    "custom object records",
  ) as RecordRow[];
  return { records: rows.slice(0, CUSTOM_OBJECT_PAGE_SIZE).map(toRecord), hasMore: rows.length > CUSTOM_OBJECT_PAGE_SIZE };
}

export async function getCustomObjectRecord(orgId: string, recordId: string): Promise<CustomObjectRecord | null> {
  const supabase = await createClient();
  const row = must(await supabase.from("custom_object_records").select(RECORD_COLUMNS).eq("organization_id", orgId).eq("id", recordId).maybeSingle(), "custom object record");
  return row ? toRecord(row as RecordRow) : null;
}

/** The records linked to a contact or a deal that the person reads (at most 200, newest first). */
export async function listLinkedCustomObjectRecords(orgId: string, link: { contactId: string } | { dealId: string }): Promise<CustomObjectRecord[]> {
  const supabase = await createClient();
  let query = supabase.from("custom_object_records").select(RECORD_COLUMNS).eq("organization_id", orgId);
  query = "contactId" in link ? query.eq("contact_id", link.contactId) : query.eq("deal_id", link.dealId);
  const rows = must(await query.order("created_at", { ascending: false }).order("id").limit(200), "linked custom object records") as RecordRow[];
  return rows.map(toRecord);
}

/** Display names of a record's contact and deal, read with the person's session (an unreadable one is null). */
export async function customObjectLinkNames(orgId: string, record: { contactId: string | null; dealId: string | null }): Promise<{ contact: string | null; deal: string | null }> {
  const supabase = await createClient();
  const [contact, deal] = await Promise.all([
    record.contactId
      ? supabase.from("contacts").select("full_name").eq("organization_id", orgId).eq("id", record.contactId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    record.dealId
      ? supabase.from("deals").select("name").eq("organization_id", orgId).eq("id", record.dealId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  const contactRow = must(contact, "custom object contact") as { full_name: string | null } | null;
  const dealRow = must(deal, "custom object deal") as { name: string } | null;
  return { contact: contactRow ? (contactRow.full_name ?? "") : null, deal: dealRow ? dealRow.name : null };
}
