// PLB-02: the call scripts a business starts with (DRAFT wording), mirrored by app.seed_call_scripts in migration
// call_scripts (unit test call-scripts reads it). A business renames, changes or deletes them.

export const CALL_SCRIPT_KINDS = ["script", "objection"] as const;
export type CallScriptKind = (typeof CALL_SCRIPT_KINDS)[number];

export const CALL_SCRIPT_KIND_LABELS: Record<CallScriptKind, string> = { script: "תסריט שיחה", objection: "תשובה להתנגדות" };

export const CALL_SCRIPT_TITLE_MAX = 120;
export const CALL_SCRIPT_BODY_MAX = 5000;
export const CALL_SCRIPTS_MAX = 200;

export const DEFAULT_CALL_SCRIPTS: ReadonlyArray<{ kind: CallScriptKind; title: string; body: string }> = [
  { kind: "script", title: "פתיחת שיחה", body: "שלום, מדבר/ת [שם] מ[העסק].\nפניתם אלינו לגבי [הנושא]. יש לכם שתי דקות?\nמה הביא אתכם לפנות דווקא עכשיו?" },
  { kind: "objection", title: '"זה יקר לי"', body: "מבינים. לעומת מה זה מרגיש יקר?\nבואו נבדוק יחד מה חשוב לכם ומה ייתן לכם את הערך הכי גדול." },
  { kind: "objection", title: '"אני צריך/ה לחשוב על זה"', body: "בטח. מה עוד חסר לכם כדי להחליט?\nמתי נוח שנדבר שוב?" },
];

export function isCallScriptKind(value: unknown): value is CallScriptKind {
  return typeof value === "string" && (CALL_SCRIPT_KINDS as readonly string[]).includes(value);
}

export type CallScript = { id: string; stageId: string | null; kind: CallScriptKind; title: string; body: string; position: number; isActive: boolean };

/** What the deal card shows for a stage: the active scripts of the stage and of every stage, scripts before objections. */
export function scriptsForStage(scripts: CallScript[], stageId: string): CallScript[] {
  return scripts
    .filter((s) => s.isActive && (s.stageId === null || s.stageId === stageId))
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "script" ? -1 : 1) || (a.stageId === null ? 1 : 0) - (b.stageId === null ? 1 : 0) || a.position - b.position || a.id.localeCompare(b.id));
}
