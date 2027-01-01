import { handlePortalTicketSubmit, PORTAL_TICKET_RATE_LIMITED } from "@/features/customer-portal/public-server";
import { guardPublicRoute } from "@/lib/public-sender-server";

// TKT-02 portal tickets (owner, 31 December 2026): the portal page posts the customer's new ticket here (same-origin; the
// page's own script)
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // OPS-02: the shared per-sender limit of the secret-link pages first; a "not found" counts one miss. Its 429 carries the
  // form's own shape (reason and message), as the handler's (RVW-276 (b)).
  return guardPublicRoute(request, "json", () => handlePortalTicketSubmit(request, token), {
    body: PORTAL_TICKET_RATE_LIMITED,
    headers: { "Referrer-Policy": "no-referrer" },
  });
}
