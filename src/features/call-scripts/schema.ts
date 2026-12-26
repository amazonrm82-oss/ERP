import { z } from "zod";

import { CALL_SCRIPT_BODY_MAX, CALL_SCRIPT_KINDS, CALL_SCRIPT_TITLE_MAX } from "./defaults";

export const callScriptSchema = z.object({
  kind: z.enum(CALL_SCRIPT_KINDS, { error: "יש לבחור סוג." }),
  title: z.string().trim().min(1, "יש לכתוב כותרת.").max(CALL_SCRIPT_TITLE_MAX, `עד ${CALL_SCRIPT_TITLE_MAX} תווים.`),
  body: z.string().trim().min(1, "יש לכתוב את הנוסח.").max(CALL_SCRIPT_BODY_MAX, `עד ${CALL_SCRIPT_BODY_MAX} תווים.`),
  stage_id: z.preprocess((v) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null), z.string().uuid("יש לבחור שלב מהרשימה.").nullable()),
});
