import type { Metadata } from "next";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Meter } from "@/components/ui/chart";
import { Table, Td, Th, Tr } from "@/components/ui/table";
import { AI_OUTCOME_LABELS, aiActionLabel } from "@/features/ai/actions";
import { AiSwitchForm } from "@/features/ai/components/ai-switch-form";
import { AiKnowledgeForm } from "@/features/ai/components/ai-knowledge-form";
import { AiToneForm } from "@/features/ai/components/ai-tone-form";
import { getAiAvailability, getAiSettings, getAiUsageSummary, listAiUsage } from "@/features/ai/queries";
import { AI_TONE_LABELS } from "@/features/ai/tone";
import { AI_TEXTS, aiNotYetText } from "@/features/ai/texts";
import { isAdminRole } from "@/features/settings/permissions";
import { getOrgContext, getUserNames } from "@/features/shell/queries";
import { formatDateTime, formatNumber } from "@/lib/format";

export const metadata: Metadata = { title: "AI" };

type Props = { params: Promise<{ orgId: string }> };

// AI-01 / AI-02: the business's AI switch (owners and admins), the month's credits by person (owners and admins), and the
// usage log (owners and admins see everyone's, a person their own). Read with the user's session; no text is ever shown,
// because none is kept.
export default async function AiSettingsPage({ params }: Props) {
  const { orgId } = await params;
  const context = await getOrgContext(orgId);
  const admin = isAdminRole(context.role);
  const [availability, { enabled, tone, toneNote, knowledge }, summary, lines] = await Promise.all([
    // review M1: a failed read never breaks the page; the line is then left out (the database still refuses a credit)
    getAiAvailability().catch(() => null),
    getAiSettings(orgId),
    admin ? getAiUsageSummary(orgId) : Promise.resolve(null),
    listAiUsage(orgId),
  ]);
  const names = await getUserNames([...(summary?.byUser.map((u) => u.userId) ?? []), ...lines.map((l) => l.userId)]);
  const nameOf = (id: string | null) => (id ? (names.get(id) ?? "משתמש") : "משתמש שעזב");

  return (
    <div className="space-y-5">
      <p className="max-w-2xl text-sm text-ink-soft">{AI_TEXTS.explainDraft}</p>
      {/* (714) ב: AI waits for its own subprocessor entry */}
      {availability === null || availability.inForce ? null : (
        <p role="status" className="max-w-2xl rounded-md border border-line bg-surface p-3 text-md font-medium">
          {aiNotYetText(availability.opensOn)}
        </p>
      )}

      <Card aria-labelledby="ai-switch-title">
        <CardHeader id="ai-switch-title" title="AI בעסק" action={<Badge tone={enabled ? "success" : "neutral"}>{enabled ? "פעיל" : "כבוי"}</Badge>} />
        <CardBody className="space-y-4 text-md">
          {admin ? <AiSwitchForm orgId={orgId} on={enabled} /> : <p className="text-sm text-ink-soft">{AI_TEXTS.adminsOnly}</p>}
          {/* AI-04: the tone of message drafts */}
          <div className="border-t border-line pt-4">
            {admin ? (
              <AiToneForm orgId={orgId} tone={tone} toneNote={toneNote} />
            ) : (
              <div className="space-y-1 text-sm text-ink-soft">
                <p>
                  {AI_TEXTS.toneTitle}: {tone ? AI_TONE_LABELS[tone] : AI_TEXTS.toneNone}
                </p>
                <p className="break-words whitespace-pre-line">
                  {AI_TEXTS.toneNoteTitle}: {toneNote ?? AI_TEXTS.toneNoteNone}
                </p>
              </div>
            )}
          </div>
          {/* AIX-05: what reply drafts to customers may answer from */}
          <div className="border-t border-line pt-4">
            {admin ? (
              <AiKnowledgeForm orgId={orgId} knowledge={knowledge} />
            ) : (
              <p className="break-words whitespace-pre-line text-sm text-ink-soft">
                {AI_TEXTS.knowledgeTitle}: {knowledge ?? AI_TEXTS.knowledgeNone}
              </p>
            )}
          </div>
        </CardBody>
      </Card>

      {summary ? (
        <Card aria-labelledby="ai-credits-title">
          <CardHeader id="ai-credits-title" title="קרדיטים החודש" />
          <CardBody className="space-y-4 text-md">
            {summary.quota === null ? (
              <p>נוצלו {formatNumber(summary.used)} קרדיטים החודש. בחבילה אין תקרה.</p>
            ) : (
              <>
                <p>
                  נוצלו {formatNumber(summary.used)} מתוך {formatNumber(summary.quota)} קרדיטים החודש.
                  {summary.used >= summary.quota ? " המכסה נגמרה: פעולות AI ייעצרו עד תחילת החודש הבא או עד הגדלת החבילה." : ""}
                </p>
                <Meter
                  value={summary.used}
                  max={Math.max(summary.quota, 1)}
                  tone={summary.used >= summary.quota ? "alert" : "bar"}
                  label="ניצול קרדיטי AI החודש"
                  valueText={`${formatNumber(summary.used)} מתוך ${formatNumber(summary.quota)}`}
                />
              </>
            )}
            {/* AUT-14 (701) ב: the automations' own share, 20% of the month's credits */}
            <p className="text-sm text-ink-soft">
              {summary.automationCap === null
                ? `צעדי AI באוטומציות השתמשו החודש ב-${formatNumber(summary.automationUsed)} קרדיטים.`
                : `צעדי AI באוטומציות: ${formatNumber(summary.automationUsed)} מתוך ${formatNumber(summary.automationCap)} קרדיטים החודש (20% מהמכסה, בנפרד מהמכסה של המשתמשים).`}
            </p>
            {summary.byUser.length === 0 ? (
              <p className="text-sm text-ink-soft">עוד לא הופעלה פעולת AI החודש.</p>
            ) : (
              <Table caption="קרדיטים לפי משתמש">
                <thead>
                  <tr>
                    <Th>משתמש</Th>
                    <Th>פעולות</Th>
                    <Th>קרדיטים</Th>
                  </tr>
                </thead>
                <tbody>
                  {summary.byUser.map((u) => (
                    <Tr key={u.userId ?? "gone"}>
                      <Td>{nameOf(u.userId)}</Td>
                      <Td>{formatNumber(u.actions)}</Td>
                      <Td>{formatNumber(u.credits)}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>
      ) : null}

      <Card aria-labelledby="ai-log-title">
        <CardHeader id="ai-log-title" title={admin ? "יומן שימוש" : "השימוש שלי"} />
        <CardBody className="space-y-3 text-md">
          <p className="text-sm text-ink-soft">היומן שומר מי, מתי, איזו פעולה וכמה קרדיטים, 12 חודשים. הטקסט עצמו לא נשמר.</p>
          {lines.length === 0 ? (
            <p className="text-sm text-ink-soft">אין עדיין שימוש.</p>
          ) : (
            <Table caption="50 הפעולות האחרונות" hideCaption>
              <thead>
                <tr>
                  <Th>מתי</Th>
                  {admin ? <Th>מי</Th> : null}
                  <Th>פעולה</Th>
                  <Th>קרדיטים</Th>
                  <Th>תוצאה</Th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <Tr key={l.id}>
                    <Td className="whitespace-nowrap">{formatDateTime(l.createdAt)}</Td>
                    {admin ? <Td>{l.byAutomation ? "אוטומציה" : nameOf(l.userId)}</Td> : null}
                    <Td>
                      {aiActionLabel(l.action)}
                      {l.inputTrimmed ? <span className="block text-sm text-ink-soft">נשלח רק החלק החדש של טקסט ארוך</span> : null}
                    </Td>
                    <Td>{l.creditsReturned ? 0 : formatNumber(l.credits)}</Td>
                    <Td>{AI_OUTCOME_LABELS[l.outcome] ?? l.outcome}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
