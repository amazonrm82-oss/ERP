import { exportAccountantMonth } from "@/features/expenses/month-export-server";

// EXP-03: the accountant's file of one month (documents, payments and expenses), as Excel.
export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  return exportAccountantMonth(request, orgId);
}
