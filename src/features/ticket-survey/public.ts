import { z } from "zod";

import { noticeContactFrom, type PublicNoticeContact } from "@/features/privacy-center/wordings";

// TKT-05 (owner's answer (1031) א): the customer's page of a closed ticket's satisfaction survey, from
// public.ticket_survey_public(token, ip_hash) (service_role only). The answer holds no ids and no name: the business's display name, logo and colour, the
// built-with line, the customer's language and whether the link was answered.

/** The customer's link: 64 lower-case hex characters (only its SHA-256 is kept). */
export const CSAT_LINK_TOKEN = /^[0-9a-f]{64}$/;

/** The comment's cap (= public.ticket_survey_comments' check). */
export const CSAT_COMMENT_MAX = 500;

const schema = z.object({
  status: z.enum(["open", "answered"]),
  business: z.string(),
  brand: z.object({ logo: z.string().nullable(), color: z.string().nullable() }),
  built_with: z.boolean(),
  locale: z.string().nullable().optional(),
  notice: z.unknown().optional(),
});

export type PublicCsat = {
  status: "open" | "answered";
  business: string;
  logoPath: string | null;
  color: string | null;
  builtWith: boolean;
  locale: string | null;
  /** LEGAL-2 (4): the privacy notice's contact under the form (open links only) */
  notice: PublicNoticeContact;
};

/** The page function's answer, or null when it has another shape (an error, never "not found"). */
export function publicCsatFrom(value: unknown): PublicCsat | null {
  const parsed = schema.safeParse(value);
  if (!parsed.success) return null;
  const v = parsed.data;
  return { status: v.status, business: v.business, logoPath: v.brand.logo, color: v.brand.color, builtWith: v.built_with, locale: v.locale ?? null, notice: noticeContactFrom(v.notice) ?? { business: v.business, email: null, phone: null } };
}

/** What the visitor sent: a whole score 1..5 and an optional comment (the database judges both again). */
export function csatAnswerFrom(body: unknown): { score: number; comment: string | null } | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const { score, comment } = body as { score?: unknown; comment?: unknown };
  if (typeof score !== "number" || !Number.isInteger(score) || score < 1 || score > 5) return null;
  if (comment !== undefined && comment !== null && typeof comment !== "string") return null;
  const text = typeof comment === "string" ? comment.trim() : "";
  if ([...text].length > CSAT_COMMENT_MAX) return null;
  return { score, comment: text === "" ? null : text };
}

export const csatSubmitPath = (token: string) => `/api/forms/csat/${token}`;
