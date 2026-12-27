import { handleNpsSubmit } from "@/features/nps-survey/public-server";
import { guardPublicRoute } from "@/lib/public-sender-server";

// RET-03 follow-up (owner (923) א): the survey page posts the customer's answer here (same-origin; the page's own script)
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // OPS-02: the shared per-sender limit of the secret-link pages first; a "not found" counts one miss
  return guardPublicRoute(request, "json", () => handleNpsSubmit(request, token), { headers: { "Referrer-Policy": "no-referrer" } });
}
