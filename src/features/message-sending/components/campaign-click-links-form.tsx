"use client";

import { useActionState } from "react";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, TextareaField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { saveCampaignClickLinksAction } from "../actions";
import { CAMPAIGN_CLICK_TEXTS } from "../email-tracking";
import { CAMPAIGN_CLICK_LINKS_MAX } from "../schema";

type Props = { orgId: string; site: boolean; links: string[]; trackingOn: boolean };

/**
 * CMP-03, owner (1028) א: the closed list of links whose clicks campaign emails count. Owners and admins of a writable business.
 * Counted only while open counts (EML-06) are on; the redirect always goes to the stored link.
 */
export function CampaignClickLinksForm({ orgId, site, links, trackingOn }: Props) {
  const [state, formAction] = useActionState<FormState, FormData>(saveCampaignClickLinksAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const siteChecked = failure?.values ? failure.values.campaign_click_site === "on" : site;
  const linksValue = failure?.values ? String(failure.values.campaign_click_links ?? "") : links.join("\n");

  return (
    <form action={formAction} noValidate>
      <Card aria-labelledby="campaign-click-title">
        <CardHeader id="campaign-click-title" title={CAMPAIGN_CLICK_TEXTS.title} />
        <CardBody className="space-y-4">
          <p className="text-sm text-ink-soft">{CAMPAIGN_CLICK_TEXTS.intro}</p>
          {trackingOn ? null : (
            <p className="text-sm font-medium text-ink" role="note">
              {CAMPAIGN_CLICK_TEXTS.trackingOff}
            </p>
          )}
          <Checkbox name="campaign_click_site" label={CAMPAIGN_CLICK_TEXTS.site} hint={CAMPAIGN_CLICK_TEXTS.siteHint} defaultChecked={siteChecked} />
          <TextareaField
            name="campaign_click_links"
            label={CAMPAIGN_CLICK_TEXTS.links}
            hint={CAMPAIGN_CLICK_TEXTS.linksHint(CAMPAIGN_CLICK_LINKS_MAX)}
            defaultValue={linksValue}
            rows={5}
            dir="ltr"
            error={failure?.fieldErrors?.campaign_click_links}
          />
          <FormError message={failure?.message} />
          <FormNotice message={state?.ok ? state.message : null} />
          <SubmitButton>שמירה</SubmitButton>
        </CardBody>
      </Card>
    </form>
  );
}
