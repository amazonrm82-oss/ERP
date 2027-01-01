import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { Table, Td, Th, Tr } from "@/components/ui/table";
import { displayCustomFields } from "@/features/custom-fields/values";
import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { customFieldOwner } from "@/features/custom-fields/types";
import { customObjectListPath, customObjectRecordPath, customObjectsPath, newCustomObjectRecordPath } from "@/features/custom-objects/paths";
import { customObjectsInPlan, getCustomObjectType, listCustomObjectRecords } from "@/features/custom-objects/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatDate } from "@/lib/format";
import { isUuid } from "@/lib/paths";
import { firstParam } from "@/lib/search";

export const metadata: Metadata = { title: "אובייקטים מותאמים" };

type Props = {
  params: Promise<{ orgId: string; typeId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** The first few of a type's fields are columns of its list. */
const LIST_FIELD_COLUMNS = 3;

/** FLD-13: a type's records the person reads (RLS decides), newest first, with a title search. */
export default async function CustomObjectListPage({ params, searchParams }: Props) {
  const { orgId, typeId } = await params;
  if (!isUuid(typeId)) notFound();
  const query = await searchParams;
  const q = firstParam(query.q).trim().slice(0, 100);
  const page = Math.max(1, Number.parseInt(firstParam(query.page) || "1", 10) || 1);
  const [context, type, inPlan] = await Promise.all([getOrgContext(orgId), getCustomObjectType(orgId, typeId), customObjectsInPlan(orgId)]);
  if (!type) notFound();
  const [fields, list] = await Promise.all([listFieldDefinitions(orgId, customFieldOwner(type.id)), listCustomObjectRecords(orgId, type.id, { q, page })]);
  const columns = fields.slice(0, LIST_FIELD_COLUMNS);
  const canAdd = context.canWrite && inPlan && type.isActive;
  return (
    <>
      <PageHeader
        title={type.plural}
        back={{ href: customObjectsPath(orgId), label: "אובייקטים מותאמים" }}
        description={type.isActive ? undefined : "הסוג הזה כבוי: אפשר לראות ולערוך את הרשומות, אבל לא להוסיף חדשות."}
        actions={canAdd ? <ButtonLink href={newCustomObjectRecordPath(orgId, type.id)}>{`הוספת ${type.singular}`}</ButtonLink> : null}
      />
      <Form action={customObjectListPath(orgId, typeId)} role="search" className="mb-4 flex flex-wrap items-end gap-2">
        <TextField
          label={`חיפוש ${type.plural}`}
          hideLabel
          name="q"
          type="search"
          maxLength={100}
          placeholder="חיפוש לפי כותרת"
          defaultValue={q}
          className="min-w-0 flex-[1_1_14rem] sm:max-w-md"
        />
        <Button type="submit" variant="secondary">
          חיפוש
        </Button>
      </Form>
      {list.records.length === 0 ? (
        <Card>
          <EmptyState title={q ? "לא נמצאו רשומות" : `עוד אין ${type.plural}`} description={canAdd && !q ? `${type.plural} חדשים מוסיפים בכפתור שלמעלה.` : undefined} />
        </Card>
      ) : (
        <Table caption={type.plural} hideCaption tableClassName="min-w-[32rem]">
          <thead>
            <tr>
              <Th>כותרת</Th>
              {columns.map((field) => (
                <Th key={field.key}>{field.label}</Th>
              ))}
              <Th>נוצר</Th>
            </tr>
          </thead>
          <tbody>
            {list.records.map((record) => {
              const shown = displayCustomFields(columns, record.customFields as Parameters<typeof displayCustomFields>[1]);
              return (
                <Tr key={record.id}>
                  <Td>
                    <Link href={customObjectRecordPath(orgId, type.id, record.id)} className="break-words font-medium text-accent-strong hover:underline">
                      {record.title}
                    </Link>
                  </Td>
                  {columns.map((field) => {
                    const value = shown.find((item) => item.key === field.key);
                    return (
                      <Td key={field.key} dir={value?.ltr ? "ltr" : undefined}>
                        {value?.text ?? ""}
                      </Td>
                    );
                  })}
                  <Td>{formatDate(record.createdAt)}</Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      )}
      <Pagination className="mt-4" page={page} hasMore={list.hasMore} hrefFor={(next) => customObjectListPath(orgId, type.id, { q, page: next })} />
    </>
  );
}
