import type { DebtNumbers } from "@/features/balances/debt";
import { MoneyCellView } from "@/features/balances/components/money-cell";
import { MONEY_SORT_TEXT } from "@/features/balances/money-columns";
import { CustomerCell } from "@/features/customer-status/components/customer-cells";
import type { CustomerNumbers } from "@/features/customer-status/queries";
import { IntentLink } from "@/components/ui/intent-link";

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

import { contactDisplayName } from "../display";
import { channelLabel, localeLabel } from "../preferences";
import type { ContactListItem } from "../queries";
import { OWNER_SORT_LIMIT_TEXT } from "@/features/list-sort/owner-sort";

type Props = {
  orgId: string;
  contacts: ContactListItem[];
  // the user's columns (LST-03) and the organization's custom fields
  columns: ColumnChoice[];
  catalog: CatalogColumn[];
  fields: FieldDefinition[];
  // the current sort, and the address that sorts by a column (LST-02)
  sort: Sort<string>;
  sortHref: (key: string) => string;
  // OPS-09: the list is too large to sort by owner now
  ownerSortBlocked?: boolean;
  // editing name and owner in the cell (LST-06)
  editing: InlineEditing;
  // the organization's tags, for the bulk "add tag" (LST-07)
  tags: TagOption[];
  // DQL-01: the score of each row, read only when the column is shown
  completeness?: Map<string, number>;
  // PAY-03: the credit of each row, read only when the column is shown
  credit?: Map<string, number | "partial">;
  // BAL-02: the open and overdue debt of each row, read only when a debt column is shown
  debt?: Map<string, DebtNumbers | "partial">;
  // PAY-03 / BAL-02: money columns shown but not sorted (a payment recorder who is not an owner or admin)
  moneyUnsortable?: readonly string[];
  // CON-11: the customer status and value of each row, read only when one of the two columns is shown
  customer?: Map<string, CustomerNumbers>;
  // WA-01 follow-up: the WhatsApp templates in the phone cell; null for someone who cannot write
  whatsapp?: WhatsappListContext | null;
  // SEG-01: static segments for the bulk "add to segment"; null for someone who does not write segments
  segments?: Array<{ value: string; label: string }> | null;
};

/** Contacts as a table, with the columns the user chose. */
export function ContactsTable({ orgId, contacts, columns, catalog, fields, sort, sortHref, ownerSortBlocked = false, editing, tags, completeness, credit, debt, moneyUnsortable = [], customer, whatsapp = null, segments = null }: Props) {
  return (
    <BulkSelection
      orgId={orgId}
      object="contact"
      ids={contacts.map((row) => row.id)}
      owners={editing.bulk?.reassign ? editing.owners : null}
      statuses={null}
      tags={tags.map((tag) => ({ value: tag.id, label: tag.name }))}
      canTrash={editing.bulk?.trash ?? false}
      exportPath={editing.bulk?.exportable ? `${paths.contacts(orgId)}/export` : null}
      enabled={editing.bulk !== null}
      segments={segments}
    >
      <ListTable
        label="טבלת אנשי קשר"
        rows={contacts}
        rowKey={(contact) => contact.id}
        columns={columns}
        catalog={catalog}
        fields={fields}
        sort={sort}
        sortHref={sortHref}
        unsortable={{ ...Object.fromEntries(moneyUnsortable.map((key) => [key, MONEY_SORT_TEXT])), ...(ownerSortBlocked ? { owner: OWNER_SORT_LIMIT_TEXT } : {}) }}
        customValues={(contact) => asCustomValues(contact.customFields)}
        nameCell={(contact) => (
          <div className="flex items-start gap-2">
            <RowCheck id={contact.id} label={contactDisplayName(contact)} />
            <div className="min-w-0">
              <InlineEdit
                orgId={orgId}
                object="contact"
                id={contact.id}
                field="name"
                kind="person"
                label={`שם: ${contactDisplayName(contact)}`}
                initial={{
                  first: contact.firstName ?? "",
                  last: contact.lastName ?? "",
                }}
                canEdit={editing.canEdit(contact.ownerId)}
              >
                <IntentLink href={paths.contact(orgId, contact.id)} className="font-medium text-ink underline-offset-4 hover:underline">
                  {contactDisplayName(contact)}
                </IntentLink>
              </InlineEdit>
              {contact.jobTitle && !columns.some((c) => c.key === "job_title") ? <span className="block text-sm text-ink-soft">{contact.jobTitle}</span> : null}
            </div>
          </div>
        )}
        cell={(key, contact) => {
          switch (key) {
            case "phone":
              return (
                <PhoneCell
                  phone={contact.phone}
                  phoneE164={contact.phoneE164}
                  whatsappLog={listWhatsappLog(whatsapp, {
                    subject: { kind: "contact", id: contact.id },
                    name: contactDisplayName(contact),
                    phoneE164: contact.phoneE164,
                    firstName: contact.firstName,
                    fullName: contact.fullName,
                    gender: contact.gender,
                  })}
                />
              );
            case "email":
              return contact.email ? (
                <span dir="ltr" title={contact.email} className="block max-w-52 truncate text-end">
                  {contact.email}
                </span>
              ) : null;
            case "job_title":
              return contact.jobTitle;
            case "company":
              return contact.companyName;
            case "type":
              return contact.typeName;
            case "locale":
              return localeLabel(contact.preferredLocale);
            case "channel":
              return channelLabel(contact.preferredChannel);
            // SEG-02: the first source, its campaign, and the latest automatic inquiry
            case "source":
              return contact.sourceName ?? null;
            case "campaign":
              return contact.campaign ? <bdi>{contact.campaign}</bdi> : null;
            case "last_source":
              return <SourceCell name={contact.lastSourceName ?? null} campaign={contact.lastCampaign ?? null} />;
            case "last_inquiry":
              return contact.lastSourceAt ? (
                <time dateTime={contact.lastSourceAt} className="whitespace-nowrap text-ink-soft">
                  {formatDate(contact.lastSourceAt)}
                </time>
              ) : null;
            case "owner":
              return (
                <InlineEdit
                  orgId={orgId}
                  object="contact"
                  id={contact.id}
                  field="owner"
                  kind="select"
                  label={`אחראי: ${contactDisplayName(contact)}`}
                  initial={{ id: contact.ownerId }}
                  options={editing.owners}
                  emptyOption="ללא אחראי"
                  canEdit={editing.canReassign(contact.ownerId)}
                >
                  {contact.ownerName}
                </InlineEdit>
              );
            case "completeness": {
              const score = completeness?.get(contact.id);
              return score === undefined ? null : <span className="tabular-nums">{score}%</span>;
            }
            case "credit": {
              // PAY-03: the customer's credit (a contact with a company shows the company's)
              return <MoneyCellView value={credit?.get(contact.id)} />;
            }
            case "customer_status":
            case "customer_value":
              return <CustomerCell column={key} value={customer?.get(contact.id)} />;
            case "debt":
            case "overdue_debt": {
              // BAL-02: the customer's open or overdue debt (a contact with a company shows the company's)
              const value = debt?.get(contact.id);
              return <MoneyCellView value={value === undefined || value === "partial" ? value : key === "debt" ? value.open : value.overdue} danger={key === "overdue_debt"} />;
            }
            case "original_created":
              return contact.originalCreatedOn ? (
                <time dateTime={contact.originalCreatedOn} className="whitespace-nowrap text-ink-soft">
                  {formatDate(contact.originalCreatedOn)}
                </time>
              ) : null;
            case "created":
              return (
                <time dateTime={contact.createdAt} className="whitespace-nowrap text-ink-soft">
                  {formatDate(contact.createdAt)}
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
