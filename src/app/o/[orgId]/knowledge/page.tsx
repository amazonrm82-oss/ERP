import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { buttonClasses, ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { Input, Label, Select } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { isKbWriter } from "@/features/knowledge-base/access";
import { KbCategories } from "@/features/knowledge-base/components/kb-categories";
import { kbArticlePath, knowledgeBasePath, newKbArticlePath } from "@/features/knowledge-base/paths";
import { KB_LIST_LIMIT, listKbArticles, listKbCategories } from "@/features/knowledge-base/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatDate } from "@/lib/format";
import { isUuid } from "@/lib/paths";
import { firstParam } from "@/lib/search";

export const metadata: Metadata = { title: "מאגר ידע" };

type Props = { params: Promise<{ orgId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

// TKT-04 (owner (907) ב): the business's INTERNAL knowledge base. Every member reads the published articles; owners,
// admins and managers write (RLS decides); adding an article needs the `knowledge_base` key.
export default async function KnowledgeBasePage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const query = await searchParams;
  const context = await getOrgContext(orgId);
  const q = firstParam(query.q);
  const rawCategory = firstParam(query.category);
  const categoryId = isUuid(rawCategory) ? rawCategory : null;
  const [categories, { items, more }, inPlan] = await Promise.all([
    listKbCategories(orgId),
    listKbArticles(orgId, q, categoryId),
    orgHasFeature(orgId, "knowledge_base"),
  ]);
  const writer = context.canWrite && isKbWriter(context.role);
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));

  return (
    <>
      <PageHeader
        title="מאגר ידע"
        description="נהלים, תשובות לשאלות נפוצות ומדריכים לצוות. פנימי בלבד, לקוחות לא רואים אותו."
        actions={writer && inPlan ? <ButtonLink href={newKbArticlePath(orgId)}>מאמר חדש</ButtonLink> : undefined}
      />
      <div className="space-y-5">
        {!inPlan && writer ? <p className="text-sm text-ink-soft">מאגר הידע לא כלול בחבילה של העסק, ולכן אי אפשר להוסיף מאמרים.</p> : null}
        <form method="get" action={knowledgeBasePath(orgId)} className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1">
            <Label htmlFor="kb-search">חיפוש</Label>
            <Input id="kb-search" name="q" defaultValue={q} maxLength={100} autoComplete="off" />
          </div>
          <div>
            <Label htmlFor="kb-category">קטגוריה</Label>
            <Select id="kb-category" name="category" defaultValue={categoryId ?? ""}>
              <option value="">הכל</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </div>
          <button type="submit" className={buttonClasses("secondary")}>
            חיפוש
          </button>
        </form>
        {items.length === 0 ? (
          <EmptyState kind={q || categoryId ? "search" : "start"} title={q || categoryId ? "לא נמצאו מאמרים" : "המאגר ריק"} />
        ) : (
          <Card>
            <ul className="divide-y divide-line">
              {items.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
                  <div className="min-w-0">
                    <Link href={kbArticlePath(orgId, a.id)} className="font-medium text-accent underline-offset-4 hover:underline break-words">
                      {a.title}
                    </Link>
                    <p className="text-sm text-ink-soft">
                      {[a.categoryId ? categoryName.get(a.categoryId) : null, `עודכן ${formatDate(a.updatedAt)}`].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  {!a.isPublished ? <Badge tone="warning">טיוטה</Badge> : null}
                </li>
              ))}
            </ul>
          </Card>
        )}
        {more ? <p className="text-sm text-ink-soft">{`מוצגים ${KB_LIST_LIMIT} המאמרים שעודכנו לאחרונה. חפשו כדי למצוא מאמר אחר.`}</p> : null}
        {writer ? (
          <Card aria-labelledby="kb-categories-title">
            <CardHeader id="kb-categories-title" title="קטגוריות" />
            <CardBody>
              <KbCategories orgId={orgId} categories={categories} />
            </CardBody>
          </Card>
        ) : null}
      </div>
    </>
  );
}
