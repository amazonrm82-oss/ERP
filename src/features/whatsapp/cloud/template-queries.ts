import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import {
  isAutomaticKind,
  isCloudTemplateCategory,
  isCloudTemplateStatus,
  isPunchCardKind,
  type AutomaticKind,
  type CloudTemplateCategory,
  type CloudTemplateLanguage,
  type CloudTemplateStatus,
  type PunchCardKind,
} from "./templates";

export type CloudTemplate = {
  id: string;
  name: string;
  language: CloudTemplateLanguage;
  category: CloudTemplateCategory;
  body: string;
  variables: number;
  status: CloudTemplateStatus;
  rejectionCode: string | null;
  submittedAt: string | null;
  decidedAt: string | null;
  // PKG-03 (773) ג: the business's punch card notice of this kind
  punchCardKind: PunchCardKind | null;
  // (821) א: the business's automatic message (meetings, collection) of this kind
  automaticKind: AutomaticKind | null;
  // owner (884) ב: the meeting link button and its text
  meetingLinkButton: boolean;
  buttonText: string | null;
};

/** WA-04: the business's WhatsApp Cloud templates, read with the user's session (members read; Meta's id is never read). */
export async function listCloudTemplates(orgId: string): Promise<CloudTemplate[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("whatsapp_cloud_templates")
      .select("id, name, language, category, body, variables, status, rejection_code, submitted_at, decided_at, punch_card_kind, automatic_kind, meeting_link_button, button_text")
      .eq("organization_id", orgId)
      .order("name")
      .order("language"),
    "whatsapp cloud templates",
  );
  return rows.flatMap((row) =>
    isCloudTemplateCategory(row.category) && isCloudTemplateStatus(row.status) && (row.language === "he" || row.language === "en")
      ? [
          {
            id: row.id,
            name: row.name,
            language: row.language,
            category: row.category,
            body: row.body,
            variables: row.variables,
            status: row.status,
            rejectionCode: row.rejection_code,
            submittedAt: row.submitted_at,
            decidedAt: row.decided_at,
            punchCardKind: isPunchCardKind(row.punch_card_kind) ? row.punch_card_kind : null,
            automaticKind: isAutomaticKind(row.automatic_kind) ? row.automatic_kind : null,
            meetingLinkButton: row.meeting_link_button === true,
            buttonText: row.button_text,
          },
        ]
      : [],
  );
}
