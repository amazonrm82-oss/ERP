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
import type { TagOption } from "@/features/tags/queries";
import { formatDate } from "@/lib/format";
import { paths } from "@/lib/paths";
import type { Sort } from "@/lib/sort";

import type { CompanyListItem } from "../queries";
import { OWNER_SORT_LIMIT_TEXT } from "@/features/list-sort/owner-sort";

type Props = {
  orgId: string;
  companies: CompanyListItem[];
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
  // PAY-03: the credit of each row, read only when the column is shown
  credit?: Map<string, number | "partial">;
  // BAL-02: the open and overdue debt of each row, read only when a debt column is shown
  debt?: Map<string, DebtNumbers | "partial">;
  // PAY-03 / BAL-02: money columns shown but not sorted (a payment recorder who is not an owner or admin)
  moneyUnsortable?: readonly string[];
  // CON-11: the customer status and value of each row, read only when one of the two columns is shown
  customer?: Map<string, CustomerNumbers>;
};

/** Companies as a table, with the columns the user chose. */
export function CompaniesTable({ orgId, companies, columns, catalog, fields, sort, sortHref, ownerSortBlocked = false, editing, tags, credit, debt, moneyUnsortable = [], customer }: Props) {
  return (
    <BulkSelection
      orgId={orgId}
      object="company"
      ids={companies.map((row) => row.id)}
      owners={editing.bulk?.reassign ? editing.owners : null}
      statuses={null}
      tags={tags.map((tag) => ({ value: tag.id, label: tag.name }))}
      canTrash={editing.bulk?.trash ?? false}
      exportPath={editing.bulk?.exportable ? `${paths.companies(orgId)}/export` : null}
      enabled={editing.bulk !== null}
    >
      <ListTable
        label="טבלת חברות"
        rows={companies}
        rowKey={(company) => company.id}
        columns={columns}
        catalog={catalog}
        fields={fields}
        sort={sort}
        sortHref={sortHref}
        unsortable={{ ...Object.fromEntries(moneyUnsortable.map((key) => [key, MONEY_SORT_TEXT])), ...(ownerSortBlocked ? { owner: OWNER_SORT_LIMIT_TEXT } : {}) }}
        customValues={(company) => asCustomValues(company.customFields)}
        nameCell={(company) => (
          <div className="flex items-start gap-2">
            <RowCheck id={company.id} label={company.name} />
            <InlineEdit
              orgId={orgId}
              object="company"
              id={company.id}
              field="name"
              kind="text"
              label={`שם: ${company.name}`}
              initial={{ text: company.name }}
              canEdit={editing.canEdit(company.ownerId)}
            >
              <IntentLink href={paths.company(orgId, company.id)} className="font-medium text-ink underline-offset-4 hover:underline">
                {company.name}
              </IntentLink>
            </InlineEdit>
          </div>
        )}
        cell={(key, company) => {
          switch (key) {
            case "phone":
              return company.phone ? (
                <span dir="ltr" className="whitespace-nowrap">
                  {company.phone}
                </span>
              ) : null;
            case "city":
              return company.city;
            case "website":
              return company.website ? (
                <span dir="ltr" title={company.website} className="block max-w-52 truncate text-end">
                  {company.website}
                </span>
              ) : null;
            case "type":
              return company.typeName;
            case "owner":
              return (
                <InlineEdit
                  orgId={orgId}
                  object="company"
                  id={company.id}
                  field="owner"
                  kind="select"
                  label={`אחראי: ${company.name}`}
                  initial={{ id: company.ownerId }}
                  options={editing.owners}
                  emptyOption="ללא אחראי"
                  canEdit={editing.canReassign(company.ownerId)}
                >
                  {company.ownerName}
                </InlineEdit>
              );
            case "credit": {
              // PAY-03: the customer's credit (a contact with a company shows the company's)
              return <MoneyCellView value={credit?.get(company.id)} />;
            }
            case "customer_status":
            case "customer_value":
              return <CustomerCell column={key} value={customer?.get(company.id)} />;
            case "debt":
            case "overdue_debt": {
              // BAL-02: the customer's open or overdue debt (a contact with a company shows the company's)
              const value = debt?.get(company.id);
              return <MoneyCellView value={value === undefined || value === "partial" ? value : key === "debt" ? value.open : value.overdue} danger={key === "overdue_debt"} />;
            }
            case "original_created":
              return company.originalCreatedOn ? (
                <time dateTime={company.originalCreatedOn} className="whitespace-nowrap text-ink-soft">
                  {formatDate(company.originalCreatedOn)}
                </time>
              ) : null;
            case "created":
              return (
                <time dateTime={company.createdAt} className="whitespace-nowrap text-ink-soft">
                  {formatDate(company.createdAt)}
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
