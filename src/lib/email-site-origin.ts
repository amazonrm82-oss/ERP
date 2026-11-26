// RVW-145: the site's origin as an email sender puts it in its links (sign-up, unsubscribe, the digest's screens). The
// same rule as the database composers (app.email_compose_core, 021275): https only, a plain lower-case host with an
// optional port, and http only for this machine (localhost or 127.0.0.1) while developing. Pure; no path, query or slash.
const HTTPS_ORIGIN = /^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/;
const LOCAL_HTTP_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:[0-9]{1,5})?$/;

export function emailSiteOriginOk(origin: string): boolean {
  return HTTPS_ORIGIN.test(origin) || LOCAL_HTTP_ORIGIN.test(origin);
}
