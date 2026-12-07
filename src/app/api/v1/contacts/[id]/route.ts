import { handleApiRequest } from "@/features/public-api/server";

// API-02: one contact of the key's member: read (GET), change (PATCH), move to the recycle bin (DELETE)
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  return handleApiRequest(request, "contact", "get", (await params).id);
}

export async function PATCH(request: Request, { params }: Context) {
  return handleApiRequest(request, "contact", "update", (await params).id);
}

export async function DELETE(request: Request, { params }: Context) {
  return handleApiRequest(request, "contact", "delete", (await params).id);
}
