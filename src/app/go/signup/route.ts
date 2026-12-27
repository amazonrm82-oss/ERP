import { after } from "next/server";

import { carriedSource, LANDING_SOURCE_PARAM, notAVisit, SIGNUP_PARTNER_PARAM, SIGNUP_PLAN_PARAM, signupHrefWithSource, signupPartnerCode, signupPlanKey } from "@/features/landing/measure";
import { recordLandingEvent } from "@/features/landing/measure-server";

// LND-14: a press on a sign-up button of the landing page. Counted on the server (no script, no cookie), then 303 to the
// sign-up page with the source (and, WEB-02, a price card's plan). A prefetch or a link-preview fetcher is sent on without counting. The source in the link is
// the one the landing page folded; anything else is counted as "other".
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const raw = url.searchParams.get(LANDING_SOURCE_PARAM);
  const source = raw == null ? "direct" : (carriedSource(raw) ?? "other");
  // WEB-02: a price card's plan is passed on in its closed shape only (anything else is dropped silently)
  const plan = signupPlanKey(url.searchParams.get(SIGNUP_PLAN_PARAM));
  // CHN-04: a partner's code, in its closed shape only
  const partner = signupPartnerCode(url.searchParams.get(SIGNUP_PARTNER_PARAM));
  if (!notAVisit(request.headers)) {
    const headers = new Headers(request.headers);
    after(() => recordLandingEvent("signup_click", source, headers));
  }
  return new Response(null, {
    status: 303,
    headers: { location: signupHrefWithSource(source, plan, partner), "cache-control": "no-store", "referrer-policy": "same-origin" },
  });
}
