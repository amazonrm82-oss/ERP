import { getRecordWhatsAppSetup } from "../queries";
import type { RecordWhatsAppKind } from "../logic";

import { SendWhatsAppDialog } from "./send-whatsapp-dialog";

type Props = { orgId: string; kind: RecordWhatsAppKind; recordId: string; timeZone: string };

/**
 * WA-03 outbound: the card's "WhatsApp מהמערכת" (a person who may write; the database judges again). Nothing while the
 * business cannot send (no plan key, no verified number, an empty wallet) or the record has no phone. The page wraps it in
 * <Suspense>, so the card renders first.
 */
export async function SendWhatsAppButton({ orgId, kind, recordId, timeZone }: Props) {
  const setup = await getRecordWhatsAppSetup(orgId, kind, recordId);
  if (!setup) return null;
  return (
    <SendWhatsAppDialog
      orgId={orgId}
      kind={kind}
      recordId={recordId}
      phone={setup.phone}
      lastInboundAt={setup.lastInboundAt}
      templates={setup.templates.map((t) => ({ id: t.id, name: t.name, language: t.language, body: t.body, variables: t.variables }))}
      timeZone={timeZone}
    />
  );
}
