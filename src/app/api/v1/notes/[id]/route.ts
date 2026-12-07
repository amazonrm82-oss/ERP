import { handleApiRequest } from "@/features/public-api/server";

// API-02: one of the key's member's notes (activities of type note): read (GET), change (PATCH); notes are deleted only in the app
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  return handleApiRequest(request, "note", "get", (await params).id);
}

export async function PATCH(request: Request, { params }: Context) {
  return handleApiRequest(request, "note", "update", (await params).id);
}
