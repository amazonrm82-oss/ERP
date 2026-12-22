import { cleanIdentity, isCustomerRequestPath, orgIdFromPath, type MonitoringIdentity } from "@/lib/monitoring/sentry-rules";

// OPS-05: the user and business a server error belongs to. The proxy already asks Auth who the visitor is; it writes the user
// id (a uuid only) on the request as x-crm-user-id, always overwriting a visitor's own header, and only on a page of the app
// (never a public page, so never a customer page). onRequestError reads it back with the business id from the path
// (/o/<uuid>/...). Ids only. No Node imports: the proxy uses this file too.

export const MONITORING_USER_HEADER = "x-crm-user-id";

/** The user id the proxy writes for a request: a signed-in visitor of a non-public page, else null (header removed). */
export function monitoringUserHeaderValue(userId: string | null | undefined, isPublicPage: boolean): string | null {
  if (isPublicPage) return null;
  return cleanIdentity({ userId }).userId;
}

type HeaderGetter = (name: string) => string | null;

/**
 * Where an error was raised, as Next.js tells onRequestError (`context.routeType`). Inside the proxy itself ("proxy"; older
 * Next.js said "middleware") the headers are still the visitor's own: the proxy has not yet replaced the user header.
 */
export function raisedInProxy(routeType: string | null | undefined): boolean {
  return routeType === "proxy" || routeType === "middleware";
}

/**
 * The identity of a captured server error: the proxy's user header and the path's business, never on a customer page, and
 * the user header never for an error raised inside the proxy (RVW-122: a visitor could otherwise name any uuid as the user).
 */
export function monitoringIdentityOf(getHeader: HeaderGetter, path: string, routeType?: string | null): MonitoringIdentity {
  const pathname = path.split("?")[0].split("#")[0];
  if (isCustomerRequestPath(pathname)) return { userId: null, orgId: null };
  const userId = raisedInProxy(routeType) ? null : getHeader(MONITORING_USER_HEADER);
  return cleanIdentity({ userId, orgId: orgIdFromPath(pathname) });
}
