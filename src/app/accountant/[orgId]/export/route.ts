import { exportAccountantList } from "@/features/accountant/export-server";

// CHN-03: the accountant's CSV / Excel export of documents, payments or a customer's ledger (logged as an export).
export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }): Promise<Response> {
  const { orgId } = await params;
  return exportAccountantList(request, orgId);
}
