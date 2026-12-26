import { handlePortalOpen } from "@/features/customer-portal/public-server";
import { guardPublicRoute } from "@/lib/public-sender-server";

// PTL-02..PTL-04: opens one item of the customer's portal (a quote, a document or a document to sign) on its own customer page
export async function GET(request: Request, { params }: { params: Promise<{ token: string; ref: string }> }) {
  const { token, ref } = await params;
  // OPS-02: the shared per-sender limit of the secret-link pages first; a "not found" counts one miss
  return guardPublicRoute(request, "text", () => handlePortalOpen(request, token, ref), {
    headers: { "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" },
  });
}
