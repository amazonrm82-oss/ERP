import { handleApiRequest } from "@/features/public-api/server";

// API-02: create or update a product matched by external_id or sku (match_on) among what the key's member reads
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handleApiRequest(request, "product", "upsert");
}
