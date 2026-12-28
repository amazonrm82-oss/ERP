import { IntentLink } from "@/components/ui/intent-link";

import { Badge } from "@/components/ui/badge";
import { BulkSelection, RowCheck } from "@/features/bulk/components/bulk-selection";
import { asCustomValues, type FieldDefinition } from "@/features/custom-fields/types";
import { InlineEdit } from "@/features/inline-edit/components/inline-edit";
import type { InlineEditing } from "@/features/inline-edit/server";
import type { CatalogColumn, ColumnChoice } from "@/features/list-columns/columns";
import { ListTable } from "@/features/list-columns/components/list-table";
import { SourceCell } from "@/features/attribution/components/source-cell";
import type { TagOption } from "@/features/tags/queries";
import { PhoneCell } from "@/features/whatsapp/components/phone-cell";
import { listWhatsappLog, type WhatsappListContext } from "@/features/whatsapp/templates";
import { formatDate } from "@/lib/format";
import { paths } from "@/lib/paths";
import type { Sort } from "@/lib/sort";

import { leadDisplayName, statusTone } from "../display";
import type { LeadListItem, LeadSourceOption, LeadStatusOption } from "../queries";
import { takeOffered } from "../take";
import { TakeLeadButton } from "./take-lead-button";
import { OWNER_SORT_LIMIT_TEXT } from "@/features/list-sort/owner-sort";

type Props = {
  orgId: string;
  leads: LeadListItem[];
  statuses: LeadStatusOption[];
  sources: LeadSourceOption[];
  // the user's columns (LST-03) and the organization's custom fields
  columns: ColumnChoice[];
  catalog: CatalogColumn[];
  fields: FieldDefinition[];
  // the current sort, and the address that sorts by a column (LST-02)
  sort: Sort<string>;
  sortHref: (key: string) => string;
  // OPS-09: the list is too large to sort by owner now
  ownerSortBlocked?: boolean;
  // editing name, status and owner in the cell (LST-06)
  editing: InlineEditing;
  // the organization's tags, for the bulk "add tag" (LST-07)
  tags: TagOption[];
  // the organization's active "not relevant" reasons (LEAD-03)
  reasons: string[];
  // DQL-01: the score of each row, read only when the column is shown
  completeness?: Map<string, number>;
  // WA-01 follow-up: the WhatsApp templates in the phone cell; null for someone who cannot write
  whatsapp?: WhatsappListContext | null;
  // SEG-01: static segments for the bulk "add to segment"; null for someone who does not write segments
  segments?: Array<{ value: string; label: string }> | null;
  // SPD-01: whether the viewer writes in the business, so a lead nobody owns offers "לקחתי" on its row
  canWrite?: boolean;
  // UX-01: the name opens the side panel (?peek=<id>); a second click on the name of the open lead opens the full page
  nameHref?: (id: string) => string;
  // UX-01: the lead open in the side panel, its row marked
  peekId?: string | null;
};

/** Leads as a table, with the columns the user chose. */
export function LeadsTable({ orgId, leads, statuses, sources, columns, catalog, fields, sort, sortHref, ownerSortBlocked = false, editing, tags, reasons, completeness, whatsapp = null, segments = null, canWrite = false, nameHref, peekId = null }: Props) {
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  // "converted" is set only by the conversion
  const statusOptions = statuses
    .filter((s) => s.kind !== "converted")
    .map((s) => ({
      value: s.id,
      label: s.name,
      needsReason: s.kind === "disqualified",
    }));
  const sourceById = new Map(sources.map((source) => [source.id, source.name]));

  return (
    <BulkSelection
      orgId={orgId}
      object="lead"
      ids={leads.map((row) => row.id)}
      owners={editing.bulk?.reassign ? editing.owners : null}
      statuses={statusOptions}
      tags={tags.map((tag) => ({ value: tag.id, label: tag.name }))}
      canTrash={editing.bulk?.trash ?? false}
      exportPath={editing.bulk?.exportable ? `${paths.leads(orgId)}/export` : null}
      enabled={editing.bulk !== null}
      segments={segments}
      reasons={reasons}
    >
      <ListTable
        label="טבלת לידים"
        rows={leads}
        rowKey={(lead) => lead.id}
        columns={columns}
        catalog={catalog}
        fields={fields}
        sort={sort}
        sortHref={sortHref}
        unsortable={ownerSortBlocked ? { owner: OWNER_SORT_LIMIT_TEXT } : undefined}
        customValues={(lead) => asCustomValues(lead.customFields)}
        nameCell={(lead) => (
          <div className="flex items-start gap-2">
            <RowCheck id={lead.id} label={leadDisplayName(lead)} />
            <div className="min-w-0">
              <InlineEdit
                orgId={orgId}
                object="lead"
                id={lead.id}
                field="name"
                kind="text"
                label={`שם: ${leadDisplayName(lead)}`}
                initial={{ text: lead.fullName ?? "" }}
                canEdit={editing.canEdit(lead.ownerId)}
              >
                <IntentLink href={nameHref ? nameHref(lead.id) : paths.lead(orgId, lead.id)} scroll={nameHref ? false : undefined} aria-current={peekId === lead.id ? "true" : undefined} data-peek-current={peekId === lead.id ? "" : undefined} className="font-medium text-ink underline-offset-4 hover:underline">
                  {leadDisplayName(lead)}
                </IntentLink>
              </InlineEdit>
              {lead.companyName && !columns.some((c) => c.key === "company") ? <span className="block text-sm text-ink-soft">{lead.companyName}</span> : null}
              {/* SPD-01: a lead nobody has goes to the first one who takes it */}
              {takeOffered({ ownerId: lead.ownerId, statusKind: statusById.get(lead.statusId)?.kind }, canWrite) ? (
                <TakeLeadButton orgId={orgId} leadId={lead.id} leadName={leadDisplayName(lead)} size="sm" className="mt-1.5" />
              ) : null}
            </div>
          </div>
        )}
        cell={(key, lead) => {
          switch (key) {
            case "phone":
              return (
                <PhoneCell
                  phone={lead.phone}
                  phoneE164={lead.phoneE164}
                  whatsappLog={listWhatsappLog(whatsapp, {
                    subject: { kind: "lead", id: lead.id },
                    name: leadDisplayName(lead),
                    phoneE164: lead.phoneE164,
                    fullName: lead.fullName,
                    gender: lead.gender,
                  })}
                />
              );
            case "email":
              // long addresses are cut with an ellipsis; the full address is in the tooltip and on the lead's page
              return lead.email ? (
                <span dir="ltr" title={lead.email} className="block max-w-52 truncate text-end">
                  {lead.email}
                </span>
              ) : null;
            case "company":
              return lead.companyName;
            case "status": {
              const status = statusById.get(lead.statusId);
              return (
                <InlineEdit
                  orgId={orgId}
                  object="lead"
                  id={lead.id}
                  field="status"
                  kind="select"
                  label={`סטטוס: ${leadDisplayName(lead)}`}
                  initial={{ id: lead.statusId }}
                  options={statusOptions}
                  reasons={reasons}
                  canEdit={status?.kind !== "converted" && editing.canEdit(lead.ownerId)}
                >
                  <Badge tone={statusTone(status)}>{status?.name ?? "ללא סטטוס"}</Badge>
                </InlineEdit>
              );
            }
            case "source":
              return lead.sourceId ? sourceById.get(lead.sourceId) : null;
            // SEG-02: the latest automatic inquiry
            case "last_source":
              return <SourceCell name={lead.lastSourceId ? (sourceById.get(lead.lastSourceId) ?? null) : null} campaign={lead.lastCampaign ?? null} />;
            case "last_inquiry":
              return lead.lastSourceAt ? (
                <time dateTime={lead.lastSourceAt} className="whitespace-nowrap text-ink-soft">
                  {formatDate(lead.lastSourceAt)}
                </time>
              ) : null;
            case "product":
              return lead.requestedProductName ?? null;
            // BRN-01
            case "branch":
              return lead.branchName ?? null;
            case "owner":
              return (
                <InlineEdit
                  orgId={orgId}
                  object="lead"
                  id={lead.id}
                  field="owner"
                  kind="select"
                  label={`אחראי: ${leadDisplayName(lead)}`}
                  initial={{ id: lead.ownerId }}
                  options={editing.owners}
                  emptyOption="ללא אחראי"
                  canEdit={editing.canReassign(lead.ownerId)}
                >
                  {lead.ownerName}
                </InlineEdit>
              );
            case "last_contact":
              return lead.lastContactedAt ? (
                <time dateTime={lead.lastContactedAt} className="whitespace-nowrap text-ink-soft">
                  {formatDate(lead.lastContactedAt)}
                </time>
              ) : (
                <span className="text-ink-soft">אין עדיין</span>
              );
            case "completeness": {
              const score = completeness?.get(lead.id);
              return score === undefined ? null : <span className="tabular-nums">{score}%</span>;
            }
            case "score":
              return lead.score === undefined ? null : <span className="tabular-nums" dir="ltr">{lead.score}</span>;
            case "original_created":
              return lead.originalCreatedOn ? (
                <time dateTime={lead.originalCreatedOn} className="whitespace-nowrap text-ink-soft">
                  {formatDate(lead.originalCreatedOn)}
                </time>
              ) : null;
            case "created":
              return (
                <time dateTime={lead.createdAt} className="whitespace-nowrap text-ink-soft">
                  {formatDate(lead.createdAt)}
                </time>
              );
            default:
              return null;
          }
        }}
      />
    </BulkSelection>
  );
}
