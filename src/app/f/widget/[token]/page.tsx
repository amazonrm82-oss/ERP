import type { Metadata } from "next";
import { headers } from "next/headers";

import { BrandScope } from "@/features/branding/components/brand-scope";
import { PublicPageFooter } from "@/features/branding/components/public-page";
import { PublicPrivacyNotice } from "@/features/privacy-center/components/public-privacy-notice";
import { PublicWidgetChat } from "@/features/site-widgets/components/public-widget-chat";
import { PublicWidgetForm } from "@/features/site-widgets/components/public-widget-form";
import { getPublicWidget, widgetFloodCaptcha } from "@/features/site-widgets/public-server";
import { clientIp } from "@/lib/keyed-ip-hash";
import { RATE_LIMITED_PAGE_TEXT } from "@/lib/public-rate-limit";

export const metadata: Metadata = { title: "השאירו פרטים", robots: { index: false, follow: false } };

type Props = { params: Promise<{ token: string }> };

const MESSAGES = {
  "not-found": "הטופס לא נמצא או שאינו פעיל.",
  "rate-limited": RATE_LIMITED_PAGE_TEXT,
  "not-configured": "הטופס אינו זמין כרגע.",
} as const;

/**
 * SPD-07: the site widget's short form, opened by the widget's script in a frame on the business's website (it carries
 * the host page's campaign keys and address as embed=1 + page_url, like an embedded form). No sign-in, no cookies.
 */
export default async function WidgetFormPage({ params }: Props) {
  const { token } = await params;
  const ip = clientIp(await headers());
  const widget = await getPublicWidget(token, ip);

  if (typeof widget === "string" || !widget.form) {
    return (
      <main className="mx-auto w-full max-w-md px-4 py-6">
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
          {MESSAGES[typeof widget === "string" ? widget : "not-found"]}
        </p>
      </main>
    );
  }

  // CAP-12: Turnstile only while the widget's form is flooded (and both keys are set)
  const captchaSiteKey = await widgetFloodCaptcha(token, ip);

  return (
    // FLD-04 / DSN-17: the business's colour (corrected for contrast) on its own form
    <BrandScope color={widget.brand.color}>
      <main className="mx-auto w-full max-w-md px-4 py-5">
        {widget.chat ? (
          <>
            {/* ECM-03: the form dressed as a chat (not live chat); the message reaches the business's conversation inbox */}
            <h1 className="mb-4 text-lead font-semibold break-words">כתבו לנו</h1>
            <PublicWidgetChat token={token} business={widget.business} captchaSiteKey={captchaSiteKey} />
          </>
        ) : (
          <>
            <h1 className="text-lead font-semibold break-words">השאירו פרטים</h1>
            <p className="mt-1 mb-4 text-md text-ink-soft break-words">{widget.business} יחזרו אליכם בהקדם.</p>
            <PublicWidgetForm token={token} business={widget.business} captchaSiteKey={captchaSiteKey} />
          </>
        )}
        {/* LEGAL-2 (4): the privacy notice (section 11) */}
        <PublicPrivacyNotice contact={widget.notice ?? { business: widget.business, email: null, phone: null }} />
        <PublicPageFooter builtWith={widget.builtWith} />
      </main>
    </BrandScope>
  );
}
