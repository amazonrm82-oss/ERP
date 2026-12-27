// PRJ-01..PRJ-04: the pure rules of projects and hours (no database), shared by the pages and the unit tests.

// templateId: the template whose own board holds the stage (owner (933) ב); null = the business-wide board
export type ProjectStage = { id: string; name: string; position: number; kind: "open" | "done"; color: string | null; templateId: string | null };

export type TemplateTask = { title: string; days: number; owner: string; type: "todo" | "call" | "meeting" };

export type ProjectTemplate = {
  id: string;
  name: string;
  description: string | null;
  stageId: string | null;
  dueDays: number | null;
  tasks: TemplateTask[];
  autoOnWon: boolean;
  autoPipelineId: string | null;
  isActive: boolean;
};

export type Project = {
  id: string;
  name: string;
  description: string | null;
  dealId: string | null;
  contactId: string | null;
  companyId: string | null;
  stageId: string;
  templateId: string | null;
  ownerId: string | null;
  teamId: string | null;
  startDate: string;
  dueDate: string | null;
  completedAt: string | null;
  createdAt: string;
};

export const PROJECT_NAME_MAX = 200;
export const PROJECT_DESCRIPTION_MAX = 5000;
export const STAGE_NAME_MAX = 60;
export const STAGES_MAX = 30;
export const TEMPLATE_NAME_MAX = 80;
export const TEMPLATES_MAX = 50;
export const TEMPLATE_TASKS_MAX = 50;
export const TEMPLATE_TASK_DAYS_MAX = 365;
export const TIME_DESCRIPTION_MAX = 500;
export const TIME_MINUTES_MAX = 1440;

/** The database's check (app.project_template_tasks_ok): the same closed shape. */
export const TASK_TYPES = ["todo", "call", "meeting"] as const;
export const TASK_TYPE_LABELS: Record<TemplateTask["type"], string> = { todo: "משימה", call: "שיחה", meeting: "פגישה" };
export const TASK_OWNER_LABELS: Record<"project" | "deal", string> = { project: "האחראי על הפרויקט", deal: "האחראי על העסקה" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Reads a stored task list; an item that does not fit the database's shape is dropped (it cannot be stored anyway). */
export function readTemplateTasks(value: unknown): TemplateTask[] {
  if (!Array.isArray(value)) return [];
  const tasks: TemplateTask[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const { title, days, owner, type } = item as Record<string, unknown>;
    if (typeof title !== "string" || title.trim() === "" || title.length > 200) continue;
    if (typeof days !== "number" || !Number.isInteger(days) || days < 0 || days > TEMPLATE_TASK_DAYS_MAX) continue;
    if (typeof owner !== "string" || !(owner === "project" || owner === "deal" || UUID.test(owner))) continue;
    if (type !== "todo" && type !== "call" && type !== "meeting") continue;
    tasks.push({ title, days, owner, type });
  }
  return tasks;
}

/**
 * The task list as typed in the template form: one task per line, "days | title" with an optional "| call" or "| meeting"
 * at the end (e.g. "3 | הזמנת חומרים"). Every task goes to the project's owner; a named owner is set later per task.
 */
export function parseTemplateTasksText(text: string): { ok: true; tasks: TemplateTask[] } | { ok: false; message: string } {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  if (lines.length > TEMPLATE_TASKS_MAX) return { ok: false, message: `אפשר עד ${TEMPLATE_TASKS_MAX} משימות בתבנית.` };
  const tasks: TemplateTask[] = [];
  for (const [index, line] of lines.entries()) {
    const parts = line.split("|").map((part) => part.trim());
    const days = Number(parts[0]);
    const title = [...(parts[1] ?? "")].filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127).join("").trim();
    const typeWord = (parts[2] ?? "").trim();
    const type: TemplateTask["type"] | null =
      typeWord === "" || typeWord === "משימה" ? "todo" : typeWord === "שיחה" ? "call" : typeWord === "פגישה" ? "meeting" : null;
    if (!/^\d{1,3}$/.test(parts[0] ?? "") || days > TEMPLATE_TASK_DAYS_MAX || title === "" || title.length > 200 || type === null || parts.length > 3) {
      return { ok: false, message: `שורה ${index + 1} לא תקינה. כתבו: ימים | שם המשימה | שיחה או פגישה (לא חובה).` };
    }
    tasks.push({ title, days, owner: "project", type });
  }
  return { ok: true, tasks };
}

/** The task list back as text for the form (the inverse of parseTemplateTasksText; owners other than the project's are kept apart). */
export function templateTasksText(tasks: TemplateTask[]): string {
  return tasks.map((task) => `${task.days} | ${task.title}${task.type === "todo" ? "" : ` | ${TASK_TYPE_LABELS[task.type]}`}`).join("\n");
}

/** Progress in whole percent (rounded down, so 100 only when every task is done); null with no tasks. */
export function progressPercent(total: number, done: number): number | null {
  if (!Number.isFinite(total) || total <= 0) return null;
  return Math.min(100, Math.max(0, Math.floor((done * 100) / total)));
}

/** Overdue: a due date before today (the business's day, YYYY-MM-DD) and not completed. */
export function isProjectOverdue(project: Pick<Project, "dueDate" | "completedAt">, today: string): boolean {
  return project.dueDate !== null && project.completedAt === null && project.dueDate < today;
}

/** Minutes as "2:05 שע׳" style text: hours and minutes. */
export function formatMinutes(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const hours = Math.floor(safe / 60);
  const rest = safe % 60;
  if (hours === 0) return `${rest} דק׳`;
  return `${hours}:${String(rest).padStart(2, "0")} שע׳`;
}

/** Reads "1:30", "1.5", "90" (minutes when no separator and over 24) into minutes; null when not a duration. */
export function parseDuration(input: string): number | null {
  const text = input.trim();
  let minutes: number;
  const colon = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (colon) {
    if (Number(colon[2]) > 59) return null;
    minutes = Number(colon[1]) * 60 + Number(colon[2]);
  } else if (/^\d{1,2}([.,]\d{1,2})?$/.test(text)) {
    const hours = Number(text.replace(",", "."));
    minutes = hours <= 24 ? Math.round(hours * 60) : hours;
  } else if (/^\d{3,4}$/.test(text)) {
    minutes = Number(text);
  } else {
    return null;
  }
  if (minutes < 1 || minutes > TIME_MINUTES_MAX) return null;
  return minutes;
}

/** A running stopwatch's minutes so far, as the database will count them when stopped (rounded up, at least 1). */
export function elapsedMinutes(runningSince: string, now: Date): number {
  const started = Date.parse(runningSince);
  if (Number.isNaN(started)) return 0;
  return Math.min(TIME_MINUTES_MAX, Math.max(1, Math.ceil((now.getTime() - started) / 60000)));
}

/** "hh:mm:ss" of a running stopwatch. */
export function elapsedClock(runningSince: string, now: Date): string {
  const started = Date.parse(runningSince);
  const seconds = Number.isNaN(started) ? 0 : Math.max(0, Math.floor((now.getTime() - started) / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** The timeline line of a project event (stage names as they were when it happened; a done task by its current title). */
export function projectEventText(kind: string, detail: Record<string, unknown>, ownerName: (id: string) => string | null, taskTitle: string | null = null): string {
  const text = (key: string) => (typeof detail[key] === "string" ? (detail[key] as string) : null);
  switch (kind) {
    case "created":
      return text("stage") ? `הפרויקט נפתח בשלב "${text("stage")}"` : "הפרויקט נפתח";
    case "stage":
      return `השלב הוחלף${text("from") ? ` מ"${text("from")}"` : ""}${text("to") ? ` ל"${text("to")}"` : ""}`;
    case "owner": {
      const id = text("owner_id");
      const name = id ? ownerName(id) : null;
      return id ? `האחראי הוחלף${name ? ` ל${name}` : ""}` : "הפרויקט נשאר בלי אחראי";
    }
    case "due":
      return text("due_date") ? `תאריך היעד נקבע ל-${text("due_date")}` : "תאריך היעד הוסר";
    case "completed":
      return "הפרויקט הושלם";
    case "reopened":
      return "הפרויקט נפתח מחדש";
    case "task_done":
      // the task's title as the reader sees it now (review L4), never a stored copy
      return taskTitle ? `משימה בוצעה: ${taskTitle}` : "משימה בוצעה";
    default:
      return "עדכון בפרויקט";
  }
}

/** Groups projects by stage in the stages' order, for the board (a project whose stage is missing lands in the first column). */
export function boardColumns<P extends { stageId: string }>(stages: ProjectStage[], projects: P[]): Array<{ stage: ProjectStage; projects: P[] }> {
  const ordered = [...stages].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  const known = new Set(ordered.map((stage) => stage.id));
  return ordered.map((stage, index) => ({
    stage,
    projects: projects.filter((project) => project.stageId === stage.id || (index === 0 && !known.has(project.stageId))),
  }));
}

/**
 * Owner (933) ב: the board of a template is its own stages once it has any; a project with no template, or a template with
 * none of its own, stands on the business-wide board (stages with no template). The same rule as app.project_board_of.
 * Answers the board's key: the template's id, or null for the business-wide board.
 */
export function boardOf(stages: Pick<ProjectStage, "templateId">[], templateId: string | null): string | null {
  return templateId !== null && stages.some((stage) => stage.templateId === templateId) ? templateId : null;
}

/** The stages of a board (the template's own, else the business-wide ones), in the board's order. */
export function boardStages<S extends ProjectStage>(stages: S[], templateId: string | null): S[] {
  const board = boardOf(stages, templateId);
  return stages.filter((stage) => stage.templateId === board).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
}

/** The boards there are: the business-wide one first, then each template that has stages of its own (by the given order). */
export function boardsOf<T extends { id: string; name: string }>(stages: Pick<ProjectStage, "templateId">[], templates: T[]): Array<{ key: string | null; name: string }> {
  const own = new Set(stages.map((stage) => stage.templateId).filter((id): id is string => id !== null));
  return [{ key: null, name: "כללי" }, ...templates.filter((template) => own.has(template.id)).map((template) => ({ key: template.id, name: template.name }))];
}

/** The projects on a board: a template's board shows its projects; the business-wide one every project whose board is it. */
export function projectsOnBoard<P extends { templateId: string | null }>(stages: Pick<ProjectStage, "templateId">[], projects: P[], board: string | null): P[] {
  return projects.filter((project) => boardOf(stages, project.templateId) === board);
}

/**
 * Owner (975) ב: the records a project file's view is noted on (sensitive mode), in order: its contact, its company, its
 * deal (the ones the project names); the first the person reads takes it.
 */
export function projectFileViewOrder(project: {
  contactId: string | null;
  companyId: string | null;
  dealId: string | null;
}): Array<["contact" | "company" | "deal", string]> {
  const order: Array<["contact" | "company" | "deal", string | null]> = [
    ["contact", project.contactId],
    ["company", project.companyId],
    ["deal", project.dealId],
  ];
  return order.filter((entry): entry is ["contact" | "company" | "deal", string] => entry[1] !== null);
}
