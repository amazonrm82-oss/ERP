import { handleApiRequest } from "@/features/public-api/server";

// API-02: list the leads the key's member reads (GET), or create one (POST). For servers: Authorization: Bearer mxz_live_…
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return handleApiRequest(request, "lead", "list");
}

export function POST(request: Request) {
  return handleApiRequest(request, "lead", "create");
}
