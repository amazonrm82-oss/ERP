import "server-only";

import { FILES_BUCKET, opensInBrowser } from "@/features/files/types";
import { contentDisposition, matchesFingerprint } from "@/features/quotes/pdf-fingerprint";
import { sessionCheck } from "@/lib/auth";
import { serverLog } from "@/lib/log-server";
import { isUuid } from "@/lib/paths";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

import { ACCOUNTANT_REASON_TEXT, parseAccountantFileAnswer, parseAccountantFileTicket } from "./model";

// CHN-03 (owner (828) ב): the accountant downloads a file attached to an accounting document. Two steps, so the person's
// own session (its aal included) is judged by the database and the service key only signs a path the database answered:
// 1. public.accountant_file_ticket(org, file), with the person's session: the live grant, aal2, the plan keys, a confirmed
//    file of a document of that business; answers a one-time ticket good for 60 seconds (only its SHA-256 is kept);
// 2. public.accountant_file(ticket, user), the ONE service_role function: takes the ticket once, judges the grant and the
//    file again, logs the download (record_views kind 'file' and one accountant_view audit entry) and answers only the
//    file's path, name, type and SHA-256 (when the row has one).
// Then a one-minute signed link (or, for a file with a SHA-256, the bytes after they match it).

const text = (body: string, status: number) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

export async function downloadAccountantFile(request: Request, orgId: string, fileId: string): Promise<Response> {
  if (!isUuid(orgId) || !isUuid(fileId)) return text("לא נמצא", 404);
  const session = await sessionCheck();
  if (!session.ok) return session.unavailable ? text(session.message, 503) : text("לא נמצא", 404);
  const supabase = await createClient();
  const ticketRaw = await supabase.rpc("accountant_file_ticket", { p_org: orgId, p_file: fileId });
  if (ticketRaw.error) return text("משהו השתבש. נסו שוב בעוד רגע.", 500);
  const ticket = parseAccountantFileTicket(ticketRaw.data);
  if (!ticket) return text("משהו השתבש. נסו שוב בעוד רגע.", 500);
  if (ticket.kind === "refused") return text(ACCOUNTANT_REASON_TEXT[ticket.reason], 403);
  if (ticket.kind === "not_found") return text("לא נמצא", 404);

  const service = createServiceClient();
  if (!service) return text("משהו השתבש. נסו שוב בעוד רגע.", 500);
  const answerRaw = await service.rpc("accountant_file", { p_ticket: ticket.ticket, p_user: session.user.id });
  if (answerRaw.error) return text("משהו השתבש. נסו שוב בעוד רגע.", 500);
  const answer = parseAccountantFileAnswer(answerRaw.data, orgId);
  if (!answer) return text("לא נמצא", 404);

  const view = new URL(request.url).searchParams.get("view") === "1" && opensInBrowser(answer.mimeType);
  if (answer.sha256) {
    const object = await service.storage.from(FILES_BUCKET).download(answer.path);
    if (object.error || !object.data) return text("לא נמצא", 404);
    const bytes = new Uint8Array(await object.data.arrayBuffer());
    if (!matchesFingerprint(bytes, answer.sha256)) {
      await serverLog("error", "files.pdf_fingerprint_mismatch", { kind: "accountant", org_id: orgId, file_id: fileId });
      return text("הקובץ פגום ולכן לא נפתח. פנו לבעל העסק.", 409);
    }
    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": answer.mimeType,
        "Content-Length": String(bytes.length),
        "Content-Disposition": contentDisposition(answer.name, view),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        ...(view ? { "Content-Security-Policy": "sandbox" } : {}),
      },
    });
  }
  const signed = await service.storage.from(FILES_BUCKET).createSignedUrl(answer.path, 60, view ? undefined : { download: answer.name });
  if (signed.error || !signed.data) return text("לא נמצא", 404);
  return new Response(null, { status: 302, headers: { Location: signed.data.signedUrl, "Cache-Control": "no-store" } });
}
