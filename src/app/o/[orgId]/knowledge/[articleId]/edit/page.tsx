import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { isKbWriter } from "@/features/knowledge-base/access";
import { KbArticleForm } from "@/features/knowledge-base/components/kb-article-form";
import { kbArticlePath } from "@/features/knowledge-base/paths";
import { getKbArticle, listKbCategories } from "@/features/knowledge-base/queries";
import { getOrgContext } from "@/features/shell/queries";

export const metadata: Metadata = { title: "עריכת מאמר" };

type Props = { params: Promise<{ orgId: string; articleId: string }> };

export default async function EditKbArticlePage({ params }: Props) {
  const { orgId, articleId } = await params;
  const context = await getOrgContext(orgId);
  const [article, categories] = await Promise.all([getKbArticle(orgId, articleId), listKbCategories(orgId)]);
  if (!article) notFound();
  return (
    <>
      <PageHeader title="עריכת מאמר" back={{ href: kbArticlePath(orgId, article.id), label: article.title }} />
      <Card>
        <CardBody>
          {context.canWrite && isKbWriter(context.role) ? (
            <KbArticleForm
              orgId={orgId}
              articleId={article.id}
              initial={{ title: article.title, body: article.body, category_id: article.categoryId ?? "", is_published: article.isPublished }}
              categories={categories}
            />
          ) : (
            <p className="text-ink-soft">את מאגר הידע כותבים בעלים, מנהלי מערכת ומנהלים.</p>
          )}
        </CardBody>
      </Card>
    </>
  );
}
