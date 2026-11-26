import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { isDocumentRecordType, type DocumentRecordType } from "./fields";
import { signerFieldsFrom, type SignerCustomField, type SignerField } from "./signer-fields";
import { isDocumentKind, type DocumentKind } from "./templates";

export type DocumentTemplate = {
  id: string;
  name: string;
  kind: DocumentKind;
  recordType: DocumentRecordType;
  body: string;
  isActive: boolean;
  /** a seeded default whose wording no person changed: shown as a draft */
  draftWording: boolean;
  /** SGN-04: months a signed document is valid (null = none) */
  defaultValidityMonths: number | null;
  /** SGN-05: the fields the signer fills in */
  signerFields: SignerField[];
};

/** Every document template of the business (SGN-01), by name, with the user's session (members read). */
export async function listDocumentTemplates(orgId: string): Promise<DocumentTemplate[]> {
  const supabase = await createClient();
  const rows =
    must(
      await supabase
        .from("document_templates")
        .select("id, name, kind, record_type, body, is_active, draft_wording, default_validity_months, signer_fields")
        .eq("organization_id", orgId)
        .order("name", { ascending: true })
        .order("id", { ascending: true }),
      "document templates",
    ) ?? [];
  // the table's checks hold the same closed lists; a row outside them (none can exist) is skipped
  return rows.flatMap((row) => {
    if (!isDocumentKind(row.kind) || !isDocumentRecordType(row.record_type)) return [];
    return [
      {
        id: row.id,
        name: row.name,
        kind: row.kind,
        recordType: row.record_type,
        body: row.body,
        isActive: row.is_active,
        draftWording: row.draft_wording,
        defaultValidityMonths: row.default_validity_months,
        signerFields: signerFieldsFrom(row.signer_fields),
      },
    ];
  });
}

/**
 * SGN-05: the active custom fields of each record type a signer field may fill, with the user's session (members read the
 * definitions). The database judges a target again when the template is saved and when a document is signed.
 */
export async function listSignerCustomFields(orgId: string): Promise<Record<DocumentRecordType, SignerCustomField[]>> {
  const supabase = await createClient();
  const rows =
    must(
      await supabase
        .from("field_definitions")
        .select("object_type, key, label, field_type, options, is_unique, privacy_class")
        .eq("organization_id", orgId)
        .eq("is_active", true)
        .order("position", { ascending: true })
        .order("label", { ascending: true }),
      "signer custom fields",
    ) ?? [];
  const out: Record<DocumentRecordType, SignerCustomField[]> = { lead: [], contact: [], company: [], deal: [] };
  for (const row of rows) {
    if (!isDocumentRecordType(row.object_type)) continue;
    out[row.object_type].push({
      key: row.key,
      label: row.label,
      type: row.field_type,
      options: Array.isArray(row.options) ? row.options.filter((o): o is string => typeof o === "string") : [],
      unique: row.is_unique === true,
      sensitive: row.privacy_class === "sensitive",
    });
  }
  return out;
}
