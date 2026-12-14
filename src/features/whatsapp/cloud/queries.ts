import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

export type WhatsAppConnection = {
  id: string;
  phoneNumberId: string;
  name: string;
  displayPhone: string | null;
  status: "pending" | "connected" | "disconnected" | "error";
  secretSetAt: string | null;
  /** server-only proof that the business holds the number (question 752); until it is set, no message is taken */
  verifiedAt: string | null;
};

const STATUSES = new Set(["pending", "connected", "disconnected", "error"]);

/**
 * WA-02: the business's WhatsApp numbers (owners and admins; RLS decides). Nothing here can read an access token: the
 * connection row holds none, and the ciphertext is in schema app.
 */
export async function listWhatsAppConnections(orgId: string): Promise<WhatsAppConnection[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("integrations")
      .select("id, external_id, name, status, secret_set_at, verified_at, config")
      .eq("organization_id", orgId)
      .eq("provider", "whatsapp_cloud")
      .order("created_at")
      .order("id"),
    "whatsapp connections",
  );
  return rows.map((row) => {
    const config = row.config && typeof row.config === "object" && !Array.isArray(row.config) ? (row.config as Record<string, unknown>) : {};
    return {
      id: row.id,
      phoneNumberId: row.external_id ?? "",
      name: row.name,
      displayPhone: typeof config.display_phone === "string" ? config.display_phone : null,
      status: (STATUSES.has(row.status) ? row.status : "pending") as WhatsAppConnection["status"],
      secretSetAt: row.secret_set_at,
      verifiedAt: row.verified_at,
    };
  });
}
