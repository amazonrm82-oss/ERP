import { handleApiRequest } from "@/features/public-api/server";

// API-02: one of the key's member's products: read (GET), change (PATCH), archive (DELETE: products have no recycle bin)
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  return handleApiRequest(request, "product", "get", (await params).id);
}

export async function PATCH(request: Request, { params }: Context) {
  return handleApiRequest(request, "product", "update", (await params).id);
}

export async function DELETE(request: Request, { params }: Context) {
  return handleApiRequest(request, "product", "delete", (await params).id);
}
