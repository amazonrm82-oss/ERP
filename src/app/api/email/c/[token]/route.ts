import { handleEmailClick } from "@/features/email-tracking/public-server";
import { guardPublicRoute } from "@/lib/public-sender-server";

// EML-06, owner (782) א: a counted click of a customer email's link, to the stored target only
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // OPS-02: the shared per-sender limit of the secret-link pages first; a "not found" counts one miss
  return guardPublicRoute(request, "text", () => handleEmailClick(request, token), { headers: { "Referrer-Policy": "no-referrer" } });
}
