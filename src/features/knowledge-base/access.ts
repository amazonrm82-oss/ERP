import type { MembershipRole } from "@/lib/database.types";

/** TKT-04: who writes the knowledge base (= app.kb_writer: owners, admins and managers by role). */
export function isKbWriter(role: MembershipRole | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "manager";
}
