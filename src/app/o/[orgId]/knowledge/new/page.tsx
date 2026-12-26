import type { Metadata } from "next";

import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { isKbWriter } from "@/features/knowledge-base/access";
import { KbArticleForm } from "@/features/knowledge-base/components/kb-article-form";
import { knowledgeBasePath } from "@/features/knowledge-base/paths";
import { listKbCategories } from "@/features/knowledge-base/queries";
import { getOrgContext } from "@/features/shell/queries";

export const metadata: Metadata = { title: "מאמר חדש" };

type Props = { params: Promise<{ orgId: string }> };

export default async function NewKbArticlePage({ params }: Props) {
  const { orgId } = await params;
  const context = await getOrgContext(orgId);
  const categories = await listKbCategories(orgId);
  return (
    <>
      <PageHeader title="מאמר חדש" back={{ href: knowledgeBasePath(orgId), label: "מאגר ידע" }} />
      <Card>
        <CardBody>
          {context.canWrite && isKbWriter(context.role) ? (
            <KbArticleForm orgId={orgId} articleId={null} initial={{ title: "", body: "", category_id: "", is_published: true }} categories={categories} />
          ) : (
            <p className="text-ink-soft">את מאגר הידע כותבים בעלים, מנהלי מערכת ומנהלים.</p>
          )}
        </CardBody>
      </Card>
    </>
  );
}
