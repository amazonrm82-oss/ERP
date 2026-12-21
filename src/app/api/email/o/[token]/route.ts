import { handleEmailOpen } from "@/features/email-tracking/public-server";

// EML-06, owner (782) א: the open pixel of a customer email (only while the business switched counting on)
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return handleEmailOpen(request, token);
}
