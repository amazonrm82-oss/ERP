import Link from "next/link";
import type { ReactNode } from "react";

import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Table, Td, Th, Tr } from "@/components/ui/table";
import { API_MAX_BODY_BYTES } from "@/features/public-api/request";
import { paths } from "@/lib/paths";

import {
  API_KEY_PLACEHOLDER,
  API_OBJECT_NAMES,
  API_OBJECT_NOTES,
  curlExample,
  FIELD_TYPE_LABELS,
  fieldType,
  WEBHOOK_HEADERS,
  webhookFacts,
  type ApiAction,
  type HttpMethod,
  type OpenApiDocument,
} from "../openapi";
import type { ApiObject } from "@/features/public-api/fields";

// API-06: the public developer documentation, rendered here from the OpenAPI document (never a third-party renderer).
// Hebrew RTL; code, paths and JSON left to right. Every example is made up; the key is a placeholder.

type Operation = {
  operationId: string;
  summary: string;
  description: string;
  "x-mexuz-object": ApiObject;
  "x-mexuz-action": ApiAction;
  parameters: (
    | { $ref: string }
    | { name: string; in: string; description?: string }
  )[];
  requestBody?: { content: { "application/json": { example: unknown } } };
  responses: Record<
    string,
    | {
        description?: string;
        content?: { "application/json": { example: unknown } };
      }
    | { $ref: string }
  >;
};

const METHOD_TONE: Record<HttpMethod, BadgeTone> = {
  get: "accent",
  post: "success",
  patch: "warning",
  delete: "danger",
};

function Code({ label, children }: { label: string; children: string }) {
  return (
    // FXA-09: the box that scrolls sideways is reachable and named
    <pre
      dir="ltr"
      tabIndex={0}
      aria-label={label}
      className="mt-2 overflow-x-auto rounded-lg border border-line bg-canvas p-3 text-start font-mono text-sm leading-6 whitespace-pre text-ink"
    >
      <code>{children}</code>
    </pre>
  );
}

function Ltr({ children }: { children: ReactNode }) {
  return (
    <code
      dir="ltr"
      className="rounded bg-canvas px-1 font-mono text-sm text-ink"
    >
      {children}
    </code>
  );
}

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="scroll-mt-6 border-t border-line pt-8"
    >
      <h2 id={id} className="text-2xl font-semibold">
        {title}
      </h2>
      <div className="mt-3 space-y-3 text-md leading-7 text-ink-soft">
        {children}
      </div>
    </section>
  );
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

/** A record cut to its first fields (the full record is shown once, on "get", and in the fields table). */
function shortRecord(record: unknown): unknown {
  if (!record || typeof record !== "object" || Array.isArray(record)) return record;
  const entries = Object.entries(record as Record<string, unknown>);
  return entries.length > 4 ? { ...Object.fromEntries(entries.slice(0, 4)), "…": "…" } : record;
}

/** An example answer as shown: the whole record for "get", a short one elsewhere. */
function shownAnswer(answer: unknown, action: ApiAction): unknown {
  if (action === "get" || !answer || typeof answer !== "object") return answer;
  const body = answer as { data?: unknown };
  return { ...body, data: Array.isArray(body.data) ? body.data.map(shortRecord) : shortRecord(body.data) };
}

/** The page body. `base` is the full address of the API when the site's address is known, else the path. */
export function DeveloperDocs({
  doc,
  base,
}: {
  doc: OpenApiDocument;
  base: string;
}) {
  const objects = doc.tags.map((tag) => tag.name as ApiObject);
  const operations = Object.entries(doc.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, op]) => ({
      path,
      method: method as HttpMethod,
      op: op as unknown as Operation,
    })),
  );
  const schemas = doc.components.schemas as Record<
    string,
    { properties?: Record<string, { description?: string; enum?: string[] }> }
  >;
  const webhooks = webhookFacts();
  const webhookSample = Object.values(doc.webhooks)[0] as
    | { post?: { requestBody?: { content: { "application/json": { example: unknown } } } } }
    | undefined;
  const schemaKey = (object: ApiObject, suffix = "") =>
    `${object.charAt(0).toUpperCase()}${object.slice(1)}${suffix}`;
  const rateStatus = doc["x-mexuz-error-codes"].find(
    (error) => error.code === "rate_limited",
  )?.status;
  const errorExample = {
    error: {
      code: "unknown_field",
      message: "A field is unknown or cannot be written: color",
    },
  };

  return (
    <article className="space-y-8">
      {/* DSN-18 photographs this top part only (the whole page is long) */}
      <div id="developers-top" className="space-y-8">
        <header className="max-w-3xl">
          <h1 className="text-3xl font-semibold">תיעוד למפתחים</h1>
          <p className="mt-3 text-lg leading-8 text-ink-soft">
            {String(doc.info.description)}
          </p>
          <p className="mt-3 text-md text-ink-soft">
            כל מה שבעמוד הזה נוצר מהמפרט עצמו, שזמין גם כקובץ OpenAPI 3.1:{" "}
            <a
              href={paths.developersOpenApi}
              className="text-accent-strong underline underline-offset-4"
            >
              <span dir="ltr">openapi.json</span>
            </a>
            . הערכים בדוגמאות מומצאים.
          </p>
        </header>

        <nav
          aria-label="תוכן העמוד"
          className="rounded-lg border border-line bg-surface p-4"
        >
          <h2 className="text-base font-semibold">בעמוד הזה</h2>
          <ul className="mt-2 grid gap-x-6 gap-y-1 text-md sm:grid-cols-2">
            {[
              ["auth", "התחברות"],
              ["base", "כתובת וגרסה"],
              ["limits", "מגבלות קצב"],
              ["errors", "שגיאות"],
              ["paging", "עמודים, סדר וסינון"],
              ["writes", "כתיבה ומניעת כפילויות"],
            ].map(([id, label]) => (
              <li key={id}>
                <a
                  href={`#${id}`}
                  className="text-accent-strong underline-offset-4 hover:underline"
                >
                  {label}
                </a>
              </li>
            ))}
            {objects.map((object) => (
              <li key={object}>
                <a
                  href={`#obj-${object}`}
                  className="text-accent-strong underline-offset-4 hover:underline"
                >
                  {API_OBJECT_NAMES[object].many}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>

      <Section id="auth" title="התחברות">
        <p>
          כל בקשה נושאת מפתח API בכותרת <Ltr>Authorization</Ltr>. בעלי העסק
          ומנהלי מערכת יוצרים מפתח במערכת, בהגדרות, תחת &quot;מפתחות API&quot;.
          המפתח מוצג פעם אחת בלבד, ונשמר אצלנו רק בגרסה מגובבת. שמרו אותו בשרת
          שלכם, לעולם לא בדפדפן או בקוד שנשלח ללקוחות.
        </p>
        <p>
          מפתח שייך למשתמש אחד ופועל רק בתוך ההרשאות שלו (צוותים, נראות, תפקיד,
          תהליכי מכירה). אפשר לצמצם אותו לסוגי רשומות ולקריאה בלבד. מפתח של
          משתמש שהושעה מפסיק לעבוד מיד.
        </p>
        <Code label="דוגמה לכותרת התחברות">{`Authorization: Bearer ${API_KEY_PLACEHOLDER}`}</Code>
        <p>
          הממשק מיועד לשרתים בלבד: אין בו CORS ואין עוגיות. כל התשובות הן JSON.
          מפתח חסר או לא תקין נענה ב-401.
        </p>
      </Section>

      <Section id="base" title="כתובת וגרסה">
        <p>כל הנתיבים בעמוד הזה יחסיים לכתובת הבסיס:</p>
        <Code label="כתובת הבסיס">{base}</Code>
        <p>
          הגרסה היא חלק מהנתיב (<Ltr>v1</Ltr>). סכומים הם מספרים שלמים באגורות,
          מועדים בתבנית ISO 8601 ומזהים בתבנית uuid.
        </p>
      </Section>

      <Section id="limits" title="מגבלות קצב">
        <p>
          ה-API כלול בחבילות הבאות. המגבלה לדקה היא לכל מפתח, והמגבלה היומית לכל
          העסק.
        </p>
        <Table caption="מגבלות קצב לפי חבילה">
          <thead>
            <tr>
              <Th>חבילה</Th>
              <Th>בקשות לדקה (למפתח)</Th>
              <Th>בקשות ביום (לעסק)</Th>
            </tr>
          </thead>
          <tbody>
            {doc["x-mexuz-rate-limits"].map((limit) => (
              <Tr key={limit.plan}>
                <Td>{limit.name}</Td>
                <Td>{limit.perMinute.toLocaleString("he-IL")}</Td>
                <Td>{limit.perDay.toLocaleString("he-IL")}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
        <p>
          מעבר למגבלה התשובה היא {rateStatus} עם הכותרת <Ltr>Retry-After</Ltr>{" "}
          (כמה שניות לחכות). בכל תשובה יש <Ltr>X-RateLimit-Limit</Ltr>,{" "}
          <Ltr>X-RateLimit-Remaining</Ltr>, <Ltr>X-RateLimit-Reset</Ltr> לדקה ו-
          <Ltr>X-RateLimit-Limit-Day</Ltr>, <Ltr>X-RateLimit-Remaining-Day</Ltr>{" "}
          ליום. כל בקשה נספרת, גם כזו שנדחתה. ניסיונות חוזרים עם מפתח לא תקין
          נחסמים זמנית.
        </p>
      </Section>

      <Section id="errors" title="שגיאות">
        <p>
          שגיאה מוחזרת תמיד באותו מבנה: קוד קבוע שאפשר לבדוק בקוד, הודעה
          באנגלית, ולפעמים hint עם הכלל שדחה את הבקשה.
        </p>
        <Code label="דוגמה לתשובת שגיאה">{json(errorExample)}</Code>
        <Table caption="קודי שגיאה">
          <thead>
            <tr>
              <Th>HTTP</Th>
              <Th>קוד</Th>
              <Th>משמעות</Th>
            </tr>
          </thead>
          <tbody>
            {doc["x-mexuz-error-codes"].map((error) => (
              <Tr key={error.code}>
                <Td>{error.status}</Td>
                <Td>
                  <Ltr>{error.code}</Ltr>
                </Td>
                <Td className="min-w-56">{error.text}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Section>

      <Section id="paging" title="עמודים, סדר וסינון">
        <p>
          רשימה מחזירה <Ltr>data</Ltr>, <Ltr>has_more</Ltr> ו-
          <Ltr>next_cursor</Ltr>. כדי לקבל את העמוד הבא שלחו את{" "}
          <Ltr>next_cursor</Ltr> כפרמטר <Ltr>cursor</Ltr>, עם אותם סדר וסינון.
        </p>
        <Table caption="פרמטרים של רשימה">
          <thead>
            <tr>
              <Th>פרמטר</Th>
              <Th>הסבר</Th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(
              doc.components.parameters as Record<
                string,
                { name: string; in: string; description?: string }
              >,
            )
              .filter(([, param]) => param.in === "query")
              .map(([key, param]) => (
                <Tr key={key}>
                  <Td>
                    <Ltr>{param.name}</Ltr>
                  </Td>
                  <Td className="min-w-56">{param.description}</Td>
                </Tr>
              ))}
          </tbody>
        </Table>
        <p>
          כל פרמטר אחר הוא סינון לפי שוויון, מתוך רשימת שדות הסינון של כל סוג
          רשומה. דוא&quot;ל מושווה בלי הבדל אותיות, טלפון לפי התבנית הבינלאומית
          שלו. פרמטר לא מוכר נדחה ב-400.
        </p>
        <Code label="דוגמה לרשימה מסוננת">
          {curlExample(
            "get",
            "/leads?limit=50&sort=-updated_at&owner_id=3f6c2a1e-8b4d-4c2a-9e1f-1a2b3c4d5e02",
            undefined,
            base,
            false,
          )}
        </Code>
      </Section>

      <Section id="writes" title="כתיבה ומניעת כפילויות">
        <p>
          גוף בקשה הוא אובייקט JSON של עד {API_MAX_BODY_BYTES / 1024} KB. שדה
          שאינו ברשימת השדות לכתיבה נדחה ב-422, כך ששגיאת כתיב לא נבלעת בשקט.
          שינוי (PATCH) משנה רק את השדות שנשלחו.
        </p>
        <p>
          בכל כתיבה אפשר לשלוח <Ltr>Idempotency-Key</Ltr>: אותו מפתח עם אותה
          בקשה ב-24 השעות הבאות מחזיר את אותה תשובה, בלי לבצע שוב, עם הכותרת{" "}
          <Ltr>Idempotent-Replayed: true</Ltr>. אותו מפתח עם בקשה אחרת נענה 409.
        </p>
        <p>
          <Ltr>upsert</Ltr> מחפש רשומה קיימת לפי שדה התאמה (למשל{" "}
          <Ltr>external_id</Ltr>, המזהה שלכם) ומעדכן אותה, או יוצר חדשה. כך אפשר
          לסנכרן מערכת אחרת בלי ליצור כפילויות.
        </p>
        <p>
          כדי לדעת על שינויים בלי לשאול כל הזמן, אפשר לקבל{" "}
          <a
            href="#webhooks"
            className="text-accent-strong underline underline-offset-4"
          >
            webhooks
          </a>
          .
        </p>
      </Section>

      {objects.map((object) => {
        const names = API_OBJECT_NAMES[object];
        const read = Object.keys(schemas[schemaKey(object)]?.properties ?? {});
        const write = Object.keys(
          schemas[schemaKey(object, "Create")]?.properties ?? {},
        );
        const ops = operations.filter(
          (entry) => entry.op["x-mexuz-object"] === object,
        );
        const listOp = ops.find(
          (entry) => entry.op["x-mexuz-action"] === "list",
        );
        const filters = (listOp?.op.parameters ?? []).flatMap((param) =>
          "name" in param ? [param.name] : [],
        );
        const fields = [...new Set([...read, ...write])];
        return (
          <Section key={object} id={`obj-${object}`} title={names.many}>
            {API_OBJECT_NOTES[object].length ? (
              <ul className="list-disc space-y-1 ps-5">
                {API_OBJECT_NOTES[object].map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            ) : null}

            <Table caption={`השדות של ${names.one}`}>
              <thead>
                <tr>
                  <Th>שדה</Th>
                  <Th>סוג</Th>
                  <Th>קריאה</Th>
                  <Th>כתיבה</Th>
                  <Th>סינון</Th>
                  <Th>הסבר</Th>
                </tr>
              </thead>
              <tbody>
                {fields.map((field) => (
                  <Tr key={field}>
                    <Td>
                      <Ltr>{field}</Ltr>
                    </Td>
                    <Td className="whitespace-nowrap">
                      {FIELD_TYPE_LABELS[fieldType(field)]}
                    </Td>
                    <Td>
                      {read.includes(field) ? (
                        "כן"
                      ) : (
                        <span className="text-ink-soft">לא</span>
                      )}
                    </Td>
                    <Td>
                      {write.includes(field) ? (
                        "כן"
                      ) : (
                        <span className="text-ink-soft">לא</span>
                      )}
                    </Td>
                    <Td>
                      {filters.includes(field) ? (
                        "כן"
                      ) : (
                        <span className="text-ink-soft">לא</span>
                      )}
                    </Td>
                    <Td className="min-w-48">
                      {schemas[schemaKey(object)]?.properties?.[field]
                        ?.description ??
                        schemas[schemaKey(object, "Create")]?.properties?.[
                          field
                        ]?.description ??
                        ""}
                      {(() => {
                        const values =
                          schemas[schemaKey(object)]?.properties?.[field]
                            ?.enum ??
                          schemas[schemaKey(object, "Create")]?.properties?.[
                            field
                          ]?.enum;
                        return values ? (
                          <span className="block">
                            ערכים מותרים:{" "}
                            {values.map((value, i) => (
                              <span key={value}>
                                {i > 0 ? ", " : null}
                                <Ltr>{value}</Ltr>
                              </span>
                            ))}
                          </span>
                        ) : null;
                      })()}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>

            <div className="space-y-6">
              {ops.map(({ path, method, op }) => {
                const body =
                  op.requestBody?.content["application/json"].example;
                const writes = method !== "get";
                const success = Object.entries(op.responses).find(([status]) =>
                  status.startsWith("2"),
                );
                const answer =
                  success && "content" in success[1]
                    ? success[1].content?.["application/json"].example
                    : undefined;
                return (
                  <div
                    key={`${method} ${path}`}
                    id={op.operationId}
                    className="rounded-lg border border-line bg-surface p-4"
                  >
                    <h3 className="flex flex-wrap items-center gap-2 text-lg font-semibold text-ink">
                      <Badge tone={METHOD_TONE[method]}>
                        <span dir="ltr">{method.toUpperCase()}</span>
                      </Badge>
                      <span dir="ltr" className="font-mono text-md break-all">
                        {path}
                      </span>
                      <span>{op.summary}</span>
                    </h3>
                    <p className="mt-2">{op.description}</p>
                    <p className="mt-3 font-medium text-ink">בקשה לדוגמה</p>
                    <Code label={`בקשה לדוגמה: ${op.summary}`}>
                      {curlExample(
                        method,
                        path.replace(
                          "{id}",
                          "3f6c2a1e-8b4d-4c2a-9e1f-1a2b3c4d5e01",
                        ),
                        body,
                        base,
                        writes,
                      )}
                    </Code>
                    {answer !== undefined && success ? (
                      <>
                        <p className="mt-3 font-medium text-ink">{`תשובה לדוגמה (${success[0]})`}</p>
                        <Code label={`תשובה לדוגמה: ${op.summary}`}>
                          {json(shownAnswer(answer, op["x-mexuz-action"]))}
                        </Code>
                      </>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </Section>
        );
      })}

      <Section id="webhooks" title="Webhooks">
        <p>
          בעלי העסק ומנהלי מערכת מגדירים במערכת, בהגדרות, תחת &quot;Webhooks&quot;,
          כתובת https ציבורית שאליה נשלחת בקשת POST על כל שינוי באירועים שבחרו.
          הכתובת יכולה להשתמש רק בפורט{" "}
          {webhooks.ports.map((port, i) => (
            <span key={port}>
              {i > 0 ? " או " : null}
              <Ltr>{String(port)}</Ltr>
            </span>
          ))}
          , ולא עוקבים אחרי הפניות.
        </p>
        <Table caption="אירועים">
          <thead>
            <tr>
              <Th>אירוע</Th>
              <Th>מתי</Th>
            </tr>
          </thead>
          <tbody>
            {webhooks.events.map((entry) => (
              <Tr key={entry.event}>
                <Td>
                  <Ltr>{entry.event}</Ltr>
                </Td>
                <Td className="min-w-48">{entry.text}</Td>
              </Tr>
            ))}
            <Tr>
              <Td>
                <Ltr>{webhooks.automationStep.event}</Ltr>
              </Td>
              <Td className="min-w-48">{webhooks.automationStep.text}</Td>
            </Tr>
          </tbody>
        </Table>
        <p>
          הגוף מכיל מזהים וקודים בלבד. את הרשומה עצמה קוראים דרך ה-API. השדה{" "}
          <Ltr>data.source</Ltr> אומר מי עשה את השינוי:{" "}
          {webhooks.sources.map((entry, i) => (
            <span key={entry.source}>
              {i > 0 ? ", " : null}
              <Ltr>{entry.source}</Ltr> ({entry.text})
            </span>
          ))}
          . כשהשינוי נעשה דרך ה-API, <Ltr>data.api_key_id</Ltr> הוא מזהה
          המפתח (לא המפתח עצמו), כך שאפשר להתעלם משינויים שעשיתם בעצמכם. את
          מזהה המפתח רואים במערכת, בהגדרות, תחת &quot;מפתחות API&quot;: ליד כל
          מפתח ברשימה וגם מיד כשהוא נוצר.
        </p>
        {webhookSample?.post?.requestBody ? (
          <Code label="גוף לדוגמה של webhook">
            {json(webhookSample.post.requestBody.content["application/json"].example)}
          </Code>
        ) : null}
        <Table caption="כותרות">
          <thead>
            <tr>
              <Th>כותרת</Th>
              <Th>הסבר</Th>
            </tr>
          </thead>
          <tbody>
            {WEBHOOK_HEADERS.map((header) => (
              <Tr key={header.name}>
                <Td>
                  <Ltr>{header.name}</Ltr>
                </Td>
                <Td className="min-w-56">{header.text}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
        <p>
          תשובה 2xx היא הצלחה. אחרי כישלון מנסים שוב עד {webhooks.maxTries}{" "}
          פעמים בסך הכול, אחרי{" "}
          {webhooks.retryMinutes
            .map((minutes) =>
              minutes < 60 ? `${minutes} דקות` : `${minutes / 60} שעות`,
            )
            .join(", ")}
          . {webhooks.finalRule} יעד שנכשל במשך 24 שעות נכבה, והבעלים ומנהלי המערכת מקבלים הודעה.
          ליעד אחד ממתינים לכל היותר{" "}
          {webhooks.pendingMax.toLocaleString("he-IL")} משלוחים; מעבר לזה הישנים
          ביותר נמחקים. יומן המשלוחים נשמר {webhooks.logDays} יום. הסדר בין
          משלוחים אינו מובטח.
        </p>
      </Section>

      <p className="border-t border-line pt-6 text-md text-ink-soft">
        שאלות על החיבור?{" "}
        <Link
          href={paths.help}
          className="text-accent-strong underline underline-offset-4"
        >
          מרכז העזרה
        </Link>
        .
      </p>
    </article>
  );
}
