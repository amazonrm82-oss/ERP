import { handleApiRequest } from "@/features/public-api/server";

// API-02: create or update a deal matched by external_id (match_on) among what the key's member reads
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handleApiRequest(request, "deal", "upsert");
}
