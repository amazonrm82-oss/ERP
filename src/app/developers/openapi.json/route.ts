import { buildOpenApiDocument } from "@/features/developers/openapi";

// API-06 (owner's answer (637) א): the OpenAPI 3.1 document of the public API, built from the same lists the API checks
// against. The same JSON for everyone, from code only: no database, no key, no visitor input; cached an hour.
export const dynamic = "force-static";

export function GET() {
  return new Response(JSON.stringify(buildOpenApiDocument(), null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
