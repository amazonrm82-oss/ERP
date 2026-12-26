import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { NoteText } from "@/features/activities/components/note-text";
import { isKbWriter } from "@/features/knowledge-base/access";
import { KbDeleteButton } from "@/features/knowledge-base/components/kb-delete";
import { kbArticleEditPath, knowledgeBasePath } from "@/features/knowledge-base/paths";
import { getKbArticle, listKbCategories } from "@/features/knowledge-base/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatDate } from "@/lib/format";

export const metadata: Metadata = { title: "מאמר" };

type Props = { params: Promise<{ orgId: string; articleId: string }> };

export default async function KbArticlePage({ params }: Props) {
  const { orgId, articleId } = await params;
  const context = await getOrgContext(orgId);
  const [article, categories] = await Promise.all([getKbArticle(orgId, articleId), listKbCategories(orgId)]);
  if (!article) notFound();
  const writer = context.canWrite && isKbWriter(context.role);
  const category = article.categoryId ? categories.find((c) => c.id === article.categoryId)?.name : null;
  return (
    <>
      <PageHeader
        title={article.title}
        description={[category, `עודכן ${formatDate(article.updatedAt)}`].filter(Boolean).join(" · ")}
        back={{ href: knowledgeBasePath(orgId), label: "מאגר ידע" }}
        actions={
          writer ? (
            <>
              <ButtonLink variant="secondary" href={kbArticleEditPath(orgId, article.id)}>
                עריכה
              </ButtonLink>
              <KbDeleteButton orgId={orgId} articleId={article.id} />
            </>
          ) : undefined
        }
      />
      <Card>
        <CardBody className="space-y-3">
          {!article.isPublished ? <Badge tone="warning">טיוטה: לא פורסם לצוות</Badge> : null}
          <NoteText text={article.body} />
        </CardBody>
      </Card>
    </>
  );
}
