import { handleApiRequest } from "@/features/public-api/server";

// API-02: create or update a contact matched by external_id, phone or email (match_on) among what the key's member reads
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handleApiRequest(request, "contact", "upsert");
}
