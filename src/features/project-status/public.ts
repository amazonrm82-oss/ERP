import { z } from "zod";

// PRJ-07 (owner (906) ב): the customer's page of a project's status, from public.project_status_public(token, ip_hash)
// (service_role only). The answer holds no ids: the business's display name and brand, and the project's name, stage,
// progress, the staff note for the customer and its dates. Never a person, a cost, a task's title or the description.

/** The project's link: 64 base64url characters (only its SHA-256 is kept). */
export const PROJECT_STATUS_TOKEN = /^[A-Za-z0-9_-]{64}$/;

export const publicProjectStatusPath = (token: string) => `/f/project/${token}`;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const count = z.coerce.number().int().min(0);

const answerSchema = z.object({
  business: z.object({ name: z.string() }),
  brand: z.object({ logo: z.string().nullable(), color: z.string().nullable() }),
  project: z.object({
    name: z.string(),
    stage: z.string().nullable(),
    stage_done: z.boolean(),
    tasks_total: count,
    tasks_done: count,
    start_date: day.nullable(),
    due_date: day.nullable(),
    completed_on: day.nullable(),
    note: z.string().nullable(),
    note_on: day.nullable(),
  }),
  built_with: z.boolean(),
});

export type PublicProjectStatus = {
  businessName: string;
  logoPath: string | null;
  color: string | null;
  name: string;
  stage: string | null;
  stageDone: boolean;
  tasksTotal: number;
  tasksDone: number;
  startDate: string | null;
  dueDate: string | null;
  completedOn: string | null;
  note: string | null;
  noteOn: string | null;
  builtWith: boolean;
};

/** The database's answer, or null when it is not of the expected shape. */
export function publicProjectStatusFrom(data: unknown): PublicProjectStatus | null {
  const parsed = answerSchema.safeParse(data);
  if (!parsed.success) return null;
  const a = parsed.data;
  return {
    businessName: a.business.name,
    logoPath: a.brand.logo,
    color: a.brand.color,
    name: a.project.name,
    stage: a.project.stage,
    stageDone: a.project.stage_done,
    tasksTotal: a.project.tasks_total,
    tasksDone: Math.min(a.project.tasks_done, a.project.tasks_total),
    startDate: a.project.start_date,
    dueDate: a.project.due_date,
    completedOn: a.project.completed_on,
    note: a.project.note,
    noteOn: a.project.note_on,
    builtWith: a.built_with,
  };
}

/** The progress in whole percent, or null when the project has no counted tasks. */
export function statusPercent(status: Pick<PublicProjectStatus, "tasksTotal" | "tasksDone">): number | null {
  if (status.tasksTotal <= 0) return null;
  return Math.round((status.tasksDone / status.tasksTotal) * 100);
}

/** The message with the link; a missing part is left out of the sentence. */
export function projectStatusMessage(url: string, businessName: string | null, projectName: string): string {
  const from = businessName?.trim() ? `שלום, כאן ${businessName.trim()}.` : "שלום,";
  return `${from} מצב הפרויקט "${projectName}" מתעדכן כאן: ${url}`;
}

/** wa.me with the message; the person picks the chat. */
export function projectStatusWhatsappHref(url: string, businessName: string | null, projectName: string): string {
  return `https://wa.me/?text=${encodeURIComponent(projectStatusMessage(url, businessName, projectName))}`;
}

/** The longest note for the customer (the database's check). */
export const CUSTOMER_NOTE_MAX = 1000;
