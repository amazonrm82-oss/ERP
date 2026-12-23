import { downloadAccountantFile } from "@/features/accountant/file-server";

// CHN-03 (owner (828) ב): the accountant's download of a file attached to an accounting document.
export async function GET(request: Request, { params }: { params: Promise<{ orgId: string; fileId: string }> }): Promise<Response> {
  const { orgId, fileId } = await params;
  return downloadAccountantFile(request, orgId, fileId);
}
