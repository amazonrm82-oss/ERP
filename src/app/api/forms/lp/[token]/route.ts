import { handleLandingPageSubmit } from "@/features/landing-pages/public-server";

// CMP-06: a landing page's lead form posts here (same-origin; the page's own script)
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return handleLandingPageSubmit(request, token);
}
