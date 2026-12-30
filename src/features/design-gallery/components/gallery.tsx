"use client";

import { useState, type ReactNode } from "react";

import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { Button, IconButton } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { CollapsibleCard } from "@/components/ui/collapsible-card";
import { BarList, ChartBar, Meter } from "@/components/ui/chart";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Calendar, DateField } from "@/components/ui/date-picker";
import { Dialog, LeaveDialog } from "@/components/ui/dialog";
import { Sheet, type SheetHeight } from "@/components/ui/sheet";
import { SidePanel } from "@/components/ui/side-panel";
import { EmptyState, FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, Input, Select, SelectField, Switch, TextareaField, TextField } from "@/components/ui/field";
import { FilterBar, FilterField } from "@/components/ui/filter-bar";
import * as Icons from "@/components/ui/icons";
import { BellIcon, PencilIcon, PlusIcon, TrashIcon } from "@/components/ui/icons";
import { LockedState } from "@/components/ui/locked-state";
import { PageHeader } from "@/components/ui/page-header";
import { LinkSelect } from "@/components/ui/link-select";
import { MoreActions } from "@/components/ui/more-actions";
import { Popover } from "@/components/ui/popover";
import { SearchPicker, type SearchPickerResult } from "@/components/ui/search-picker";
import { ReorderButtons } from "@/components/ui/reorder-buttons";
import { ListSkeleton, Skeleton } from "@/components/ui/skeleton";
import { ListCard, ListCards, RowHeader, Table, TableFoot, Td, Th, Tr } from "@/components/ui/table";
import { IntentLink } from "@/components/ui/intent-link";
import { TextLink } from "@/components/ui/text-link";
import { ToastProvider, ToastView, useToast } from "@/components/ui/toast";
import { FormGuard } from "@/components/ui/unsaved-changes";
import { buttonClasses, iconButtonClasses } from "@/components/ui/button";
import { BrandScope } from "@/features/branding/components/brand-scope";
import { OrgLogo } from "@/features/branding/components/org-logo";
import { brandPalette } from "@/features/branding/color";
import sampleLogo from "@/assets/mexuz-logo.png";
import { HolidayLegend, HolidayMarks } from "@/features/calendar-days/components/holiday-marks";
import { holidaysOn } from "@/features/calendar-days/holidays";
import { FlowCard, FlowConnector, FlowEnd, FlowSection } from "@/features/automations/components/flow-parts";
import { FlowView } from "@/features/automations/components/flow-view";
import { SidebarNav } from "@/features/shell/components/nav";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-lead font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-3">{children}</div>;
}

// a business id for the sidebar sample: its links lead nowhere real
const GALLERY_ORG = "00000000-0000-4000-8000-000000000000";

// a colour that passes, one too light for white text, one too dark for the dark theme
const BRAND_SAMPLES = ["#0f7b6c", "#ffd400", "#5b2a86"];

const ok = async () => ({ ok: true as const });
const failing = async () => ({ ok: false as const, message: "לא הצלחנו להעביר לסל. נסו שוב." });

// the search picker's sample people, searched in the browser (the real pickers search on the server)
const SAMPLE_PEOPLE = [
  { id: "p1", label: "דנה כהן", detail: "052-1234567" },
  { id: "p2", label: "דני לוי", detail: "dani@example.co.il" },
  { id: "p3", label: "Daniel Green", detail: "054-7654321 · daniel@example.com" },
  { id: "p4", label: "רונית אברהם", detail: null },
];
async function sampleSearch(query: string): Promise<SearchPickerResult> {
  const q = query.toLowerCase();
  return { hits: SAMPLE_PEOPLE.filter((person) => `${person.label} ${person.detail ?? ""}`.toLowerCase().includes(q)) };
}

/** Every shared component in every state (DSN-08). Rendered once per theme by the page. */
export function DesignGallery({ theme }: { theme: "light" | "dark" }) {
  return (
    <ToastProvider>
      <GalleryBody theme={theme} />
    </ToastProvider>
  );
}

function GalleryBody({ theme }: { theme: "light" | "dark" }) {
  const toast = useToast();
  const [on, setOn] = useState(true);
  const [dialog, setDialog] = useState<"dialog" | "sheet" | null>(null);
  const [panel, setPanel] = useState(false);
  const [sheet, setSheet] = useState<SheetHeight | null>(null);
  const [items, setItems] = useState(["חדש", "בטיפול", "נסגר"]);
  const [day, setDay] = useState("2026-10-09");
  const p = (name: string) => `${theme}-${name}`;

  function move(index: number, direction: -1 | 1) {
    setItems((list) => {
      const next = [...list];
      [next[index], next[index + direction]] = [next[index + direction], next[index]];
      return next;
    });
  }

  return (
    <div className="flex flex-col gap-8">
      <Section title="אייקונים">
        <p className="text-sm text-ink-soft">קו אחד בעובי 1.75. &quot;חזרה&quot; ו&quot;קדימה&quot; מתהפכים לבד לפי כיוון הקריאה.</p>
        <ul className="grid grid-cols-4 gap-2 sm:grid-cols-8">
          {Object.entries(Icons).map(([name, Icon]) => (
            <li key={name} className="flex flex-col items-center gap-1 rounded-md border border-line bg-surface p-2 text-center">
              <Icon className="size-6" />
              <span dir="ltr" className="text-2xs text-ink-soft break-all">
                {name.replace(/Icon$/, "")}
              </span>
            </li>
          ))}
        </ul>
      </Section>

      {/* issue #30: the computer sidebar in its three groups (night blue in light, as before in dark) */}
      <Section title="תפריט צד">
        <div className="w-58 rounded-lg border border-nav-line bg-nav p-3">
          <SidebarNav orgId={GALLERY_ORG} counts={{ waiting: 7 }} approvals label={`תפריט צד (${theme})`} />
        </div>
      </Section>

      <Section title="כפתורים">
        <Row>
          <Button>ראשי</Button>
          <Button variant="secondary">משני</Button>
          <Button variant="ghost">שקוף</Button>
          <Button variant="danger">מחיקה</Button>
          <Button variant="danger-ghost">
            <TrashIcon className="size-4.5" />
            לסל
          </Button>
        </Row>
        <Row>
          <Button size="sm">קטן</Button>
          <Button disabled>מושבת</Button>
          <Button loading>שומרים…</Button>
          <Button variant="secondary" loading>
            טוען
          </Button>
          <span className={buttonClasses("primary", "md", "outline-2 outline-offset-2 outline-accent")}>במיקוד</span>
        </Row>
        <Row>
          <IconButton label="עריכה" icon={<PencilIcon className="size-5" />} />
          <IconButton label="הוספה" variant="secondary" icon={<PlusIcon className="size-5" />} />
          <IconButton label="מחיקה" variant="danger-ghost" icon={<TrashIcon className="size-5" />} />
          <IconButton label="מושבת" disabled icon={<PencilIcon className="size-5" />} />
        </Row>
      </Section>

      <Section title="שדות">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="שם מלא" name={p("name")} placeholder="לדוגמה: דנה כהן" />
          <TextField label="טלפון" name={p("phone")} dir="ltr" defaultValue="052-1234567" hint="מספר נייד או קווי" />
          <TextField label="דוא״ל" name={p("email")} dir="ltr" defaultValue="dana@" error="כתובת הדוא״ל לא תקינה" required />
          <TextField label="מושבת" name={p("disabled")} defaultValue="לא ניתן לשינוי" disabled />
          <SelectField label="סטטוס" name={p("status")} defaultValue="new">
            <option value="new">חדש</option>
            <option value="working">בטיפול</option>
          </SelectField>
          <DateField label="תאריך יעד" name={p("due")} value={day} onChange={setDay} hint="השבוע מתחיל ביום ראשון" />
          <DateField label="תאריך ריק" name={p("empty")} />
          <DateField label="תאריך עם שגיאה" name={p("bad")} error="יש לבחור תאריך" required />
          <TextareaField label="הערה" name={p("note")} className="sm:col-span-2" />
        </div>
        <div className="flex flex-col gap-2">
          <Checkbox label="לשלוח תזכורת" name={p("remind")} defaultChecked />
          <Checkbox label="לא מסומן, עם הסבר" name={p("other")} hint="ההסבר מופיע מתחת לתווית" />
          <Checkbox label="מושבת" name={p("off")} disabled />
          <Switch label={on ? "התראות פעילות" : "התראות כבויות"} checked={on} onCheckedChange={setOn} />
          <Switch label="מתג מושבת" checked={false} onCheckedChange={() => {}} disabled />
        </div>
      </Section>

      <Section title="תגיות וקישור">
        <Row>
          <Badge>ניטרלי</Badge>
          <Badge tone="accent">חדש</Badge>
          <Badge tone="success">נסגר בהצלחה</Badge>
          <Badge tone="warning">באיחור</Badge>
          <Badge tone="danger">אבוד</Badge>
          <TextLink href="#">קישור בטקסט</TextLink>
          <IntentLink href="#" className="text-accent underline underline-offset-4">קישור בשורת רשימה</IntentLink>
        </Row>
      </Section>

      <Section title="הודעות">
        <FormError message="לא הצלחנו לשמור. נסו שוב." />
        <FormNotice message="השינויים נשמרו." />
        <ToastView message="הליד נשמר" tone="success" onClose={() => {}} />
        <ToastView message="אין הרשאה לפעולה הזו" tone="error" onClose={() => {}} />
        <Row>
          <Button variant="secondary" onClick={() => toast("נשמר")}>
            הודעה צפה
          </Button>
          <Button variant="secondary" onClick={() => toast("משהו השתבש", "error")}>
            הודעת שגיאה צפה
          </Button>
        </Row>
      </Section>

      <Section title="חלון, מגירה, חלון קופץ ואישור">
        <Row>
          <Button variant="secondary" onClick={() => setDialog("dialog")}>
            פתיחת חלון
          </Button>
          <Button variant="secondary" onClick={() => setDialog("sheet")}>
            פתיחת מגירה
          </Button>
          <Button variant="secondary" onClick={() => setPanel(true)}>
            פתיחת פאנל צד
          </Button>
          <Button variant="secondary" onClick={() => setSheet("content")}>
            גיליון לפי התוכן
          </Button>
          <Button variant="secondary" onClick={() => setSheet("tall")}>
            גיליון גבוה
          </Button>
          <Popover
            label="התראות"
            triggerLabel="התראות"
            // issue #30 (2.9): an icon-only trigger may show its name on hover
            triggerTooltip
            trigger={<BellIcon className="size-5" />}
            triggerClassName={iconButtonClasses("ghost")}
          >
            {(close) => (
              <div className="p-4">
                <p className="font-medium">התראות</p>
                <p className="mt-1 text-sm text-ink-soft">החלון נצמד לשולי המסך בטלפון.</p>
                <Button size="sm" variant="secondary" className="mt-3" onClick={close}>
                  סגירה
                </Button>
              </div>
            )}
          </Popover>
          {/* issue #30: "עוד פעולות", a screen's secondary actions (they stay mounted, so their own windows keep working) */}
          <MoreActions>
            <Button size="sm" variant="secondary" onClick={() => toast("הדפסה")}>
              הדפסה
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setSheet("tall")}>
              גיליון גבוה
            </Button>
          </MoreActions>
          <ConfirmButton title="להעביר את הליד לסל המחזור?" description="אפשר לשחזר משם במשך 30 יום." confirmLabel="כן, להעביר" action={ok} onDone={() => toast("הועבר לסל")}>
            אישור שמצליח
          </ConfirmButton>
          <ConfirmButton title="להעביר את הליד לסל המחזור?" confirmLabel="כן, להעביר" action={failing}>
            אישור שנכשל
          </ConfirmButton>
        </Row>
        <Dialog
          open={dialog !== null}
          onClose={() => setDialog(null)}
          variant={dialog ?? "dialog"}
          title={dialog === "sheet" ? "מגירה תחתונה" : "חלון"}
          description="Escape או לחיצה מחוץ לחלון סוגרים אותו."
          footer={
            <>
              <Button variant="secondary" onClick={() => setDialog(null)}>
                ביטול
              </Button>
              <Button onClick={() => setDialog(null)}>שמירה</Button>
            </>
          }
        >
          <TextField label="שם" name={p("dialog-name")} />
        </Dialog>
        {/* the app's one bottom sheet ("עוד", every sheet dialog, the side panel on a phone): to its content, or 88% */}
        <Sheet
          open={sheet !== null}
          onClose={() => setSheet(null)}
          height={sheet ?? "content"}
          title={sheet === "tall" ? "גיליון גבוה" : "גיליון לפי התוכן"}
          description="גוררים את הידית למטה, Escape או לחיצה מחוץ לגיליון סוגרים אותו."
          footer={
            <Button variant="secondary" onClick={() => setSheet(null)}>
              סגירה
            </Button>
          }
        >
          {sheet === "tall" ? (
            <div className="space-y-3 text-md">
              {Array.from({ length: 12 }, (_, i) => (
                <p key={i}>שורה {i + 1}: בטלפון הגיליון הגבוה תופס 88% מהמסך, והתוכן נגלל בתוכו.</p>
              ))}
            </div>
          ) : (
            <p className="text-md">בטלפון הגיליון נפתח לגובה התוכן שלו, כמו &quot;עוד&quot; בסרגל התחתון.</p>
          )}
        </Sheet>
        {/* UX-01: beside the page on a computer (the page stays active), a sheet on a phone */}
        <SidePanel
          open={panel}
          onClose={() => setPanel(false)}
          title="פאנל צד"
          subtitle={<span dir="ltr">050-1234567</span>}
          footer={
            <Button variant="secondary" onClick={() => setPanel(false)}>
              סגירה
            </Button>
          }
        >
          <p className="text-md">במחשב הפאנל עומד בצד והדף שלידו ממשיך לעבוד. בטלפון הוא מגירה תחתונה.</p>
        </SidePanel>
      </Section>

      <Section title="מיקוד אחרי מחיקה (FXA-08)">
        <FocusSample />
      </Section>

      <Section title="שינויים שלא נשמרו">
        <UnsavedSample prefix={p("unsaved")} />
      </Section>

      <Section title="בחירה בחיפוש">
        <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
          <SearchPicker label="איש קשר" name={p("picker-empty")} initial={null} search={sampleSearch} hint="הקלידו &quot;דנ&quot; כדי לראות תוצאות." />
          <SearchPicker label="איש קשר לאספקה" name={p("picker-picked")} initial={{ id: "p1", label: "דנה כהן" }} search={sampleSearch} />
          <SearchPicker label="איש קשר" name={p("picker-error")} initial={null} search={sampleSearch} required clearable={false} error="יש לבחור איש קשר." />
        </div>
      </Section>

      <Section title="בורר תאריך">
        <Card className="max-w-sm p-4">
          <Calendar selected={day} today="2026-10-09" onPick={setDay} onClear={() => setDay("")} />
        </Card>
      </Section>

      <Section title="חגים ביומן">
        <div className="grid max-w-md grid-cols-4 gap-1">
          {["2026-09-12", "2026-09-20", "2026-12-05", "2026-04-21"].map((cell) => (
            <div key={cell} className="min-h-16 min-w-0 rounded-md border border-line bg-surface p-1">
              <p className="text-caption text-ink-soft">{Number(cell.slice(8, 10))}</p>
              <HolidayMarks holidays={holidaysOn(cell)} compact />
            </div>
          ))}
        </div>
        <HolidayMarks holidays={holidaysOn("2026-04-22")} className="max-w-xs" />
        <HolidayLegend />
      </Section>

      <Section title="כותרת עמוד">
        <Card>
          <CardBody>
            <PageHeader title="הזמנות" description="ההזמנות של העסק, מהטיוטה ועד המסירה." actions={<Button size="sm">הזמנה חדשה</Button>} />
            <PageHeader
              title="מעקב אחרי ליד חדש"
              back={{ href: "#", label: "כל האוטומציות" }}
              badges={<Badge tone="success">פעילה</Badge>}
              meta={
                <>
                  <Badge tone="warning">בתוקף עד מחר</Badge>
                  <span>נוצרה על ידי דנה כהן</span>
                </>
              }
            />
          </CardBody>
        </Card>
      </Section>

      <Section title="שורת סינון">
        <FilterBar label="סינון הזמנות לדוגמה" action="/admin/design" clearHref="/admin/design">
          <FilterField label="מצב">
            <Select name="status" defaultValue="" className="w-40">
              <option value="">הכול</option>
              <option value="new">חדשה</option>
            </Select>
          </FilterField>
          <FilterField label="מתאריך">
            <Input type="date" name="from" className="w-40" />
          </FilterField>
        </FilterBar>
        {/* issue #30: tabs drawn as one dropdown of the same links (the conversations' status and channel); works without script */}
        <div className="mt-3">
          <LinkSelect
            label="מצב השיחה"
            items={[
              { href: "/admin/design", label: "הכול", current: true },
              { href: "/admin/design?tab=mine", label: "שלי", current: false },
            ]}
          />
        </div>
      </Section>

      <Section title="כרטיס, טבלה וכרטיסי רשימה">
        <Card>
          <CardHeader title="כרטיס" action={<Button size="sm">פעולה</Button>} />
          <CardBody>תוכן הכרטיס.</CardBody>
        </Card>
        {/* issue #32 1.4: a secondary card shown collapsed; its title opens it */}
        <CollapsibleCard titleId="gallery-collapsible-title">
          <Card aria-labelledby="gallery-collapsible-title">
            <CardHeader id="gallery-collapsible-title" title="כרטיס מקופל (0)" action={<Button size="sm">פעולה</Button>} />
            <CardBody>תוכן הכרטיס.</CardBody>
          </Card>
        </CollapsibleCard>
        <Table caption="לידים">
          <thead>
            <tr>
              <Th>שם</Th>
              <Th>טלפון</Th>
              <Th>סטטוס</Th>
            </tr>
          </thead>
          <tbody>
            <Tr>
              <Td>דנה כהן</Td>
              <Td dir="ltr" className="text-end">
                052-1234567
              </Td>
              <Td>
                <Badge tone="accent">חדש</Badge>
              </Td>
            </Tr>
            <Tr>
              <Td>יוסי לוי</Td>
              <Td dir="ltr" className="text-end">
                03-7654321
              </Td>
              <Td>
                <Badge tone="warning">בטיפול</Badge>
              </Td>
            </Tr>
          </tbody>
        </Table>
        <Table caption="עסקאות לפי נציג, עם שורת סיכום">
          <thead>
            <tr>
              <Th>נציג</Th>
              <Th>עסקאות</Th>
              <Th>סכום</Th>
            </tr>
          </thead>
          <tbody>
            <Tr>
              <RowHeader>דנה כהן</RowHeader>
              <Td>4</Td>
              <Td>₪12,500</Td>
            </Tr>
            <Tr>
              <RowHeader>יוסי לוי</RowHeader>
              <Td>2</Td>
              <Td>₪6,000</Td>
            </Tr>
          </tbody>
          <TableFoot>
            <tr>
              <RowHeader>סך הכול</RowHeader>
              <Td>6</Td>
              <Td>₪18,500</Td>
            </tr>
          </TableFoot>
        </Table>
        <ListCards label="לידים">
          <ListCard href="#" title="דנה כהן" subtitle={<span dir="ltr">052-1234567</span>} meta={<Badge tone="accent">חדש</Badge>} />
          <ListCard href="#" title="שם ארוך מאוד של חברה שלא נכנס בשורה אחת בטלפון" subtitle="יוסי לוי" meta={<Badge tone="warning">בטיפול</Badge>} />
        </ListCards>
      </Section>

      <Section title="סידור">
        <ul className="flex flex-col gap-1">
          {items.map((item, i) => (
            <li key={item} className="flex items-center justify-between rounded-md border border-line bg-surface ps-3">
              {item}
              <ReorderButtons name={item} first={i === 0} last={i === items.length - 1} onMove={(d) => move(i, d)} />
            </li>
          ))}
        </ul>
      </Section>

      <Section title="בונה אוטומציות (AUT-13)">
        <div className="max-w-xl">
          <FlowCard title="כאשר: ליד חדש נוצר" />
          <FlowConnector />
          <FlowCard
            title="צעד 1 · המתנה עד שתנאי מתקיים"
            kind={<Badge tone="warning">המתנה</Badge>}
            actions={
              <>
                <Button variant="ghost" size="sm" aria-expanded={false}>
                  העברה אל…
                </Button>
                <IconButton label="הסרת צעד 1" icon={<TrashIcon className="size-4.5" />} />
              </>
            }
          >
            <p className="text-sm text-ink-soft">עד 3 ימים, עד שהליד בסטטוס &quot;בטיפול&quot;.</p>
            <FlowSection title="אם התנאי לא התקיים עד הסוף">
              <FlowCard title="צעד 2 · יצירת משימה" />
              <FlowEnd>כאן ההרצה נגמרת</FlowEnd>
            </FlowSection>
          </FlowCard>
          <FlowConnector />
          <FlowCard title="צעד 3 · פיצול" kind={<Badge tone="accent">פיצול</Badge>}>
            <FlowSection title="ענף 1: אם">
              <FlowCard title="צעד 4 · שליחת התראה" />
            </FlowSection>
            <FlowSection title="אחרת">
              <p className="text-sm text-ink-soft">אין צעדים בענף הזה.</p>
            </FlowSection>
          </FlowCard>
          <FlowConnector />
          <FlowEnd>סוף</FlowEnd>
        </div>
      </Section>

      <Section title="אוטומציה לקריאה בלבד (AUT-13)">
        <div className="max-w-xl">
          <FlowView
            steps={[
              { type: "create_note", body: "x" },
              { type: "branch_if", conditions: [] },
              { type: "create_task", title: "x" },
              { type: "branch_else" },
              { type: "branch_end" },
            ]}
            texts={["הוספת הערה: \"פנייה חדשה\"", "פיצול: אם: הסכום לפחות 10,000", "יצירת משימה: \"להתקשר\", לאחראי", "אחרת", "סוף הפיצול"]}
          />
        </div>
      </Section>

      <Section title="תרשימים (DSN-13)">
        <p className="text-sm text-ink-soft">כל תרשים מראה את המספרים גם בטקסט. מצב חריג מסומן גם בפסים ובמילים, לא רק בצבע.</p>
        <div className="grid gap-4 lg:grid-cols-2">
          <Card aria-labelledby="gallery-bars">
            <CardHeader id="gallery-bars" title="עמודות להשוואה" />
            <CardBody>
              <BarList
                label="לידים לפי מקור"
                items={[
                  { key: "site", label: "אתר", value: 128, valueText: "128" },
                  { key: "fb", label: "פייסבוק", value: 74, valueText: "74" },
                  { key: "ref", label: "המלצה", value: 31, valueText: "31" },
                  { key: "phone", label: "טלפון", value: 2, valueText: "2" },
                  { key: "none", label: "ללא מקור", value: 0, valueText: "0" },
                ]}
              />
            </CardBody>
          </Card>
          <Card aria-labelledby="gallery-meters">
            <CardHeader id="gallery-meters" title="מדים והתקדמות" />
            <CardBody className="space-y-4">
              <div>
                <p className="mb-1.5 flex justify-between text-sm">
                  <span>משתמשים</span>
                  <span className="tabular-nums text-ink-soft">3 מתוך 10</span>
                </p>
                <Meter label="משתמשים" value={3} max={10} valueText="3 מתוך 10" />
              </div>
              <div>
                <p className="mb-1.5 flex justify-between text-sm">
                  <span>טפסים</span>
                  <span className="font-semibold tabular-nums text-danger">9 מתוך 10 · קרוב למכסה</span>
                </p>
                <Meter label="טפסים" value={9} max={10} tone="alert" valueText="9 מתוך 10, קרוב למכסה" />
              </div>
              <div>
                <p className="mb-1.5 flex justify-between text-sm">
                  <span>יעד החודש</span>
                  <span className="tabular-nums">100% · הושג</span>
                </p>
                <Meter decorative value={100} max={100} tone="done" />
              </div>
              <div>
                <p className="mb-1.5 text-sm">מייבאים… 420 מתוך 1,000 שורות.</p>
                <Meter kind="progress" label="התקדמות הייבוא" value={420} max={1000} valueText="420 מתוך 1,000 שורות" />
              </div>
            </CardBody>
          </Card>
        </div>
        <Card aria-labelledby="gallery-report-bars">
          <CardHeader id="gallery-report-bars" title="עמודה בתוך טבלת דוח" />
          <Table caption="עסקאות שנסגרו לפי נציג" hideCaption>
            <thead>
              <tr>
                <Th>נציג</Th>
                <Th className="text-end">עסקאות שנסגרו</Th>
              </tr>
            </thead>
            <tbody>
              {[
                ["דנה כהן", 12],
                ["יוסי לוי", 7],
                ["רונית אברהם", 1],
              ].map(([name, deals]) => (
                <Tr key={name}>
                  <Td>
                    {name}
                    <ChartBar value={deals as number} max={12} className="mt-1" />
                  </Td>
                  <Td className="text-end tabular-nums">{deals}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Card>
      </Section>

      <Section title="מצב ריק וטעינה">
        <Card>
          <EmptyState icon={<Icons.InboxIcon />} title="עוד אין לידים" description="לידים מטפסים, מייבוא או מהוספה ידנית יופיעו כאן." action={<Button>הוספת ליד</Button>} />
        </Card>
        <div className="grid gap-3 sm:grid-cols-3">
          <Card>
            <EmptyState compact kind="search" title="לא נמצאו לידים" description="נסו מילה אחרת או נקו את הסינון." />
          </Card>
          <Card>
            <EmptyState compact kind="locked" title="אין גישה" description="המסך הזה פתוח למנהלים." />
          </Card>
          <Card>
            <EmptyState compact kind="done" title="אין משימות פתוחות להיום" />
          </Card>
        </div>
        <LockedState title="פנו לבעלים של העסק" description="מסך שלא פתוח לכם, או יכולת שלא כלולה בחבילה של העסק." />
        <Skeleton className="h-6 w-40" />
        <ListSkeleton rows={2} />
      </Section>

      <Section title="מיתוג העסק בדפי הלקוח (FLD-04)">
        <p className="text-sm text-ink-soft">
          הצבע של העסק מחליף את צבע ההדגשה רק בדפים שהלקוח רואה. צבע שלא עומד בניגודיות 4.5:1 מתוקן לגוון הקרוב שעומד.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          {BRAND_SAMPLES.map((color) => (
            <BrandScope key={color} color={color}>
              <Card className="flex flex-col gap-3 p-4">
                <OrgLogo url={sampleLogo.src} alt="לוגו לדוגמה" className="h-6 max-w-32" />
                <p className="text-sm text-ink-soft">
                  נבחר <span dir="ltr">{color}</span>
                  {brandPalette(color, theme).corrected ? " · תוקן לקריאות" : ""}
                </p>
                <TextField label="שם מלא" name={p(`brand-${color}`)} defaultValue="דנה כהן" />
                <Row>
                  <Button size="sm">שליחת הפרטים</Button>
                  <TextLink href="#">קישור</TextLink>
                  <Badge tone="accent">תגית</Badge>
                </Row>
              </Card>
            </BrandScope>
          ))}
        </div>
      </Section>
    </div>
  );
}

const FOCUS_SAMPLE_ROWS = ["דנה כהן", "יוסי לוי", "מיכל אברהם"];

/**
 * FXA-08: delete a row with the keyboard; focus moves to the next row (else the previous one, else the page heading),
 * never back to the top of the page. "לא עכשיו" gives focus back to the button that asked.
 */
function FocusSample() {
  const [rows, setRows] = useState(FOCUS_SAMPLE_ROWS);
  const remove = (name: string) => async () => {
    setRows((list) => list.filter((row) => row !== name));
    return { ok: true as const };
  };
  return (
    <div className="flex max-w-xl flex-col gap-3">
      <ul className="flex flex-col divide-y divide-line rounded-md border border-line">
        {rows.map((name) => (
          <li key={name} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <span>{name}</span>
            <span className="flex flex-wrap gap-2">
              <ActionButton action={remove(name)} pendingText="מוחקים…" variant="danger-ghost" confirm="למחוק את השורה?" srLabel={name}>
                מחיקה
              </ActionButton>
              <ConfirmButton title={`להעביר את ${name} לסל המחזור?`} confirmLabel="כן, להעביר" action={remove(name)}>
                לסל המחזור
              </ConfirmButton>
            </span>
          </li>
        ))}
      </ul>
      {rows.length < FOCUS_SAMPLE_ROWS.length ? (
        <Button variant="secondary" size="sm" className="self-start" onClick={() => setRows(FOCUS_SAMPLE_ROWS)}>
          החזרת השורות
        </Button>
      ) : null}
    </div>
  );
}

/** REC-11: a guarded form; change the name and follow the link, or open the warning itself. */
function UnsavedSample({ prefix }: { prefix: string }) {
  const [saved, setSaved] = useState<{ ok: true } | null>(null);
  const [asking, setAsking] = useState(false);
  return (
    <Card className="max-w-sm p-4">
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          setSaved({ ok: true });
        }}
      >
        <FormGuard state={saved} />
        <TextField label="שם" name={`${prefix}-name`} defaultValue="דנה כהן" hint="שנו את השם ולחצו על הקישור: נשאל לפני היציאה." />
        <TextLink href="/admin" className="self-start">מעבר לדף אחר</TextLink>
        <Row>
          <Button type="submit" size="sm">
            שמירה
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setAsking(true)}>
            הצגת האזהרה
          </Button>
        </Row>
      </form>
      {asking ? <LeaveDialog onStay={() => setAsking(false)} onLeave={() => setAsking(false)} /> : null}
    </Card>
  );
}
