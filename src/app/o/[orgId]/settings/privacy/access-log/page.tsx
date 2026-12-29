import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { Input, Select } from "@/components/ui/field";
import { TextLink } from "@/components/ui/text-link";
import {
  ACCESS_KIND_LABELS,
  ACCESS_KINDS,
  ACCESS_RECORD_TYPES,
  accessActionLabel,
  accessCountText,
  accessSubjectLabel,
  isAccessKind,
  isAccessRecordType,
  type AccessItem,
  type AccessRecordType,
} from "@/features/access-log/labels";
import { accessLogNames, listAccessLog } from "@/features/access-log/queries";
import { personalDataAccessLogPath } from "@/features/privacy-center/paths";
import { sensitiveModePath } from "@/features/sensitive-mode/paths";
import { getSensitiveMode } from "@/features/sensitive-mode/queries";
import { SENSITIVE_MODE_TEXTS } from "@/features/sensitive-mode/texts";
import { getPrivacyOfficerId } from "@/features/privacy-officer/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { listMembers } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import type { OrgTerms } from "@/features/terminology/terms";
import { isCalendarDate } from "@/lib/calendar-date";
import { formatDateTime, zoneDate, zonedIso } from "@/lib/format";
import { isUuid, paths } from "@/lib/paths";
import { RECORD_TYPES } from "@/lib/record-types";
import { firstParam } from "@/lib/search";

export const metadata: Metadata = { title: "יומן גישה למידע אישי" };

type Props = {
  params: Promise<{ orgId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const DAY = 86_400_000;

function typeName(type: AccessRecordType, terms: OrgTerms): string {
  return type === "company" ? RECORD_TYPES.company.singular : terms[type].singular;
}

function RecordCell({ item, orgId, terms, records }: { item: AccessItem; orgId: string; terms: OrgTerms; records: Map<string, string> }) {
  const type = item.entityType && isAccessRecordType(item.entityType) ? item.entityType : null;
  if (!type) {
    const subject = accessSubjectLabel(item.entityType);
    return subject ? <span>{subject}</span> : null;
  }
  const name = item.entityId ? records.get(item.entityId) : undefined;
  const page = RECORD_TYPES[type].page;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Badge>{typeName(type, terms)}</Badge>
      {name && item.entityId && page ? (
        <TextLink href={page(orgId, item.entityId)}>{name}</TextLink>
      ) : (
        <span className="text-ink-soft">{item.entityId ? "רשומה שנמחקה או שאין לכם גישה אליה" : ""}</span>
      )}
    </span>
  );
}

// PRK-03: who viewed (PRV-05's view log), who exported (IMP-02, PRV-02) and who deleted or erased (audit) personal
// information, in one list. Owners, admins and the business's active privacy officer (owner 556 ב, read only); privacy, so
// every plan. Read with the user's session (public.personal_data_access_log checks who may read).
export default async function PersonalDataAccessLogPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const context = await getOrgContext(orgId);
  // owner 556 ב: the business's privacy officer reads it too (read only)
  const officer = !isAdminRole(context.role) && (await getPrivacyOfficerId(orgId)) === context.user.id;
  if (!isAdminRole(context.role) && !officer) {
    return (
      <Card>
        <EmptyState kind="locked" title="פנו לבעלים של העסק" description="רק בעלים, מנהלי מערכת ואחראי הפרטיות רואים את יומן הגישה למידע אישי." />
      </Card>
    );
  }
  const zone = context.org.timeZone;
  const query = await searchParams;
  // read once per request on the server (the default period ends today)
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  const today = zoneDate(new Date(now), zone);
  const fromDate = isCalendarDate(firstParam(query.from)) ? firstParam(query.from) : zoneDate(new Date(now - 30 * DAY), zone);
  const toDate = isCalendarDate(firstParam(query.to)) ? firstParam(query.to) : today;
  const userParam = firstParam(query.user);
  const userId = isUuid(userParam) ? userParam : null;
  const typeParam = firstParam(query.type);
  const type = isAccessRecordType(typeParam) ? typeParam : null;
  const kindParam = firstParam(query.kind);
  const kind = isAccessKind(kindParam) ? kindParam : null;
  const page = Math.max(1, Math.min(200, Number(firstParam(query.page)) || 1));
  const from = zonedIso(fromDate, "00:00:00", zone);
  const to = new Date(new Date(zonedIso(toDate, "00:00:00", zone)).getTime() + DAY).toISOString();
  const span = new Date(to).getTime() - new Date(from).getTime();
  const rangeProblem = span <= 0 ? "תאריך הסיום לפני תאריך ההתחלה. בחרו תקופה אחרת." : span > 366 * DAY ? "אפשר להציג עד 366 ימים בפעם אחת. בחרו תקופה קצרה יותר." : null;

  const [log, members, terms, mode] = await Promise.all([
    rangeProblem ? Promise.resolve({ allowed: true, items: [], more: false }) : listAccessLog(orgId, { from, to, userId, type, kind, page }),
    listMembers(orgId),
    getOrgTerms(orgId),
    getSensitiveMode(orgId),
  ]);
  const { people, records } = await accessLogNames(orgId, log.items);
  const base = personalDataAccessLogPath(orgId);
  const pageHref = (p: number) => {
    const q = new URLSearchParams({ from: fromDate, to: toDate });
    if (userId) q.set("user", userId);
    if (type) q.set("type", type);
    if (kind) q.set("kind", kind);
    q.set("page", String(p));
    return `${base}?${q}`;
  };

  return (
    <div className="space-y-5">
      <div className="max-w-2xl space-y-2 text-sm text-ink-soft">
        <p>מי צפה במידע אישי, מי ייצא אותו ומי מחק אותו, ברשימה אחת. ביומן נשמר רק מי, מה ומתי, בלי התוכן עצמו.</p>
        <p>
          {mode.on ? SENSITIVE_MODE_TEXTS.logged : "צפייה ברשומות נרשמת רק כשמצב מידע רגיש פעיל. ייצוא ומחיקה נרשמים תמיד."}{" "}
          <TextLink href={sensitiveModePath(orgId)}>מצב מידע רגיש</TextLink>
        </p>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-3" aria-label="סינון היומן">
        <label>
          <span className="mb-1.5 block text-sm font-medium">פעולה</span>
          <Select name="kind" defaultValue={kind ?? ""} className="w-36">
            <option value="">הכול</option>
            {ACCESS_KINDS.map((value) => (
              <option key={value} value={value}>
                {ACCESS_KIND_LABELS[value]}
              </option>
            ))}
          </Select>
        </label>
        <label>
          <span className="mb-1.5 block text-sm font-medium">סוג רשומה</span>
          <Select name="type" defaultValue={type ?? ""} className="w-36">
            <option value="">הכול</option>
            {ACCESS_RECORD_TYPES.map((value) => (
              <option key={value} value={value}>
                {typeName(value, terms)}
              </option>
            ))}
          </Select>
        </label>
        <label>
          <span className="mb-1.5 block text-sm font-medium">משתמש</span>
          <Select name="user" defaultValue={userId ?? ""} className="w-44">
            <option value="">כולם</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </Select>
        </label>
        <label>
          <span className="mb-1.5 block text-sm font-medium">מתאריך</span>
          <Input type="date" name="from" defaultValue={fromDate} className="w-40" />
        </label>
        <label>
          <span className="mb-1.5 block text-sm font-medium">עד תאריך</span>
          <Input type="date" name="to" defaultValue={toDate} className="w-40" />
        </label>
        <button type="submit" className={buttonClasses("secondary", "md")}>
          הצגה
        </button>
      </form>

      <Card>
        {rangeProblem ? (
          <p className="px-4 py-6 text-ink-soft sm:px-5" role="alert">
            {rangeProblem}
          </p>
        ) : log.items.length === 0 ? (
          <p className="px-4 py-6 text-ink-soft sm:px-5">אין רשומות ביומן לפי הסינון.</p>
        ) : (
          <ul className="divide-y divide-line">
            {log.items.map((item, index) => {
              const who = item.userId ? (people.get(item.userId) ?? "משתמש") : "המערכת";
              const count = accessCountText(item);
              return (
                <li key={`${item.at}-${item.action}-${item.entityId ?? ""}-${index}`} className="space-y-1 px-4 py-3 sm:px-5">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{accessActionLabel(item)}</span>
                    {item.support ? <Badge tone="warning">צוות התמיכה</Badge> : null}
                    <span className="text-ink-soft">· {who}</span>
                  </p>
                  <RecordCell item={item} orgId={orgId} terms={terms} records={records} />
                  <p className="text-sm text-ink-soft">
                    {formatDateTime(item.at)}
                    {count ? ` · ${count}` : ""}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {page > 1 || log.more ? (
        <nav aria-label="דפים" className="flex items-center gap-2 text-sm">
          {page > 1 ? (
            <Link href={pageHref(page - 1)} className={buttonClasses("ghost", "sm")}>
              חדשים יותר
            </Link>
          ) : null}
          {log.more ? (
            <Link href={pageHref(page + 1)} className={buttonClasses("ghost", "sm")}>
              ישנים יותר
            </Link>
          ) : null}
        </nav>
      ) : null}

      <p className="text-sm">
        <TextLink href={paths.settingsAudit(orgId)}>יומן הביקורת המלא</TextLink>
      </p>
    </div>
  );
}
