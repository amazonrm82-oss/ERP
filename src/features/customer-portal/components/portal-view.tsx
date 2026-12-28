import type { ReactNode } from "react";

import { formatDate, formatMoney } from "@/lib/format";

import { portalEmpty, portalOpenPath, type PortalProject, type PublicPortal } from "../public";

type Props = { token: string; portal: PublicPortal };

function Section({ id, title, more, children }: { id: string; title: string; more: number; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h2 id={id} className="text-md font-semibold text-ink">
        {title}
      </h2>
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface">{children}</ul>
      {more > 0 ? <p className="text-sm text-ink-soft">ועוד {more}. לפרטים פנו לעסק.</p> : null}
    </section>
  );
}

/** A read-only row: what the customer approved or ordered, with no page of its own to open. */
function PlainRow({ title, details, status }: { title: string; details: string; status: string }) {
  return (
    <li className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3">
      <span className="min-w-0">
        <span className="block font-medium text-ink">
          <bdi>{title}</bdi>
        </span>
        <span className="block text-sm text-ink-soft">{details}</span>
      </span>
      <span className="text-sm text-ink-soft">{status}</span>
    </li>
  );
}

function Row({ href, external, title, details, action }: { href: string; external?: boolean; title: string; details: string; action: string }) {
  return (
    <li>
      <a
        href={href}
        rel={external ? "noopener noreferrer nofollow" : "nofollow noreferrer"}
        target={external ? "_blank" : undefined}
        className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 hover:bg-canvas"
      >
        <span className="min-w-0">
          <span className="block font-medium text-ink">
            <bdi>{title}</bdi>
          </span>
          <span className="block text-sm text-ink-soft">{details}</span>
        </span>
        <span className="text-sm font-medium text-accent-strong">
          {action}
          {external ? <span className="sr-only"> (נפתח בחלון חדש)</span> : null}
        </span>
      </a>
    </li>
  );
}

/** Owner (1012) ב: a project's status, read-only, with the fields its status page shows. */
function ProjectRow({ project }: { project: PortalProject }) {
  const dates = [
    project.startDate ? `התחלה ${formatDate(project.startDate)}` : "",
    project.completedOn ? `הושלם ${formatDate(project.completedOn)}` : project.dueDate ? `יעד ${formatDate(project.dueDate)}` : "",
  ].filter(Boolean);
  const progress = project.tasksTotal > 0 ? `${project.tasksDone} מתוך ${project.tasksTotal} משימות הושלמו` : "";
  return (
    <li className="space-y-1 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="font-medium text-ink">
          <bdi>{project.name}</bdi>
        </span>
        {project.stage ? <span className="text-sm text-ink-soft">{project.stageDone ? `${project.stage} (הושלם)` : project.stage}</span> : null}
      </div>
      {progress || dates.length > 0 ? <p className="text-sm text-ink-soft">{[progress, ...dates].filter(Boolean).join(" · ")}</p> : null}
      {project.note ? (
        <p className="whitespace-pre-line text-sm text-ink">
          <bdi>{project.note}</bdi>
          {project.noteOn ? <span className="block text-ink-soft">{`עודכן ב-${formatDate(project.noteOn)}`}</span> : null}
        </p>
      ) : null}
    </li>
  );
}

/**
 * PTL-02..PTL-04: what is waiting for the customer, by section. A quote or document opens its own customer page
 * through the portal (a link made for this portal); a payment link opens the provider's page in a new tab.
 */
export function PortalView({ token, portal }: Props) {
  if (portalEmpty(portal)) {
    return (
      <p role="status" className="rounded-lg border border-line bg-surface px-4 py-6 text-center text-sm text-ink-soft">
        אין כרגע משהו שמחכה לכם. כשהעסק ישלח הצעה, מסמך או תשלום, הם יופיעו כאן.
      </p>
    );
  }
  const { quotes, documents, payments, acceptedQuotes, orders, projects } = portal;
  return (
    <div className="space-y-6">
      {payments && payments.items.length > 0 ? (
        <Section id="portal-payments" title="תשלומים" more={payments.more}>
          {payments.items.map((p, index) => (
            <Row
              key={`${p.url}-${index}`}
              href={p.url}
              external
              title={p.title || "תשלום"}
              details={[formatMoney(p.amountAgorot), p.expiresOn ? `לתשלום עד ${formatDate(p.expiresOn)}` : ""].filter(Boolean).join(" · ")}
              action="לתשלום"
            />
          ))}
        </Section>
      ) : null}
      {quotes && quotes.items.length > 0 ? (
        <Section id="portal-quotes" title="הצעות מחיר" more={quotes.more}>
          {quotes.items.map((q) => (
            <Row
              key={q.ref}
              href={portalOpenPath(token, q.ref)}
              title={[q.title || "הצעת מחיר", q.number ? `מס' ${q.number}` : ""].filter(Boolean).join(" · ")}
              details={[formatMoney(q.totalAgorot), q.validUntil ? `בתוקף עד ${formatDate(q.validUntil)}` : ""].filter(Boolean).join(" · ")}
              action="לצפייה"
            />
          ))}
        </Section>
      ) : null}
      {documents && documents.items.length > 0 ? (
        <Section id="portal-documents" title="מסמכים" more={documents.more}>
          {documents.items.map((d) => (
            <Row
              key={d.ref}
              href={portalOpenPath(token, d.ref)}
              title={[d.typeLabel, d.number ? `מס' ${d.number}` : ""].filter(Boolean).join(" ")}
              details={[formatDate(d.docDate), formatMoney(d.amountAgorot)].filter(Boolean).join(" · ")}
              action="לצפייה"
            />
          ))}
        </Section>
      ) : null}
      {acceptedQuotes && acceptedQuotes.items.length > 0 ? (
        <Section id="portal-accepted-quotes" title="הצעות שאישרתם" more={acceptedQuotes.more}>
          {acceptedQuotes.items.map((q) => (
            <Row
              key={q.ref}
              href={portalOpenPath(token, q.ref)}
              title={[q.title || "הצעת מחיר", q.number ? `מס' ${q.number}` : ""].filter(Boolean).join(" · ")}
              details={[formatMoney(q.totalAgorot), q.acceptedOn ? `אושרה ב-${formatDate(q.acceptedOn)}` : "אושרה"].filter(Boolean).join(" · ")}
              action="לצפייה"
            />
          ))}
        </Section>
      ) : null}
      {orders && orders.items.length > 0 ? (
        <Section id="portal-orders" title="הזמנות" more={orders.more}>
          {orders.items.map((o, index) => {
            const title = ["הזמנה", o.number ? `מס' ${o.number}` : ""].filter(Boolean).join(" ");
            const details = [formatDate(o.orderDate), formatMoney(o.totalAgorot), o.statusLabel].filter(Boolean).join(" · ");
            return o.ref ? (
              <Row key={o.ref} href={portalOpenPath(token, o.ref)} title={title} details={details} action="לצפייה" />
            ) : (
              <PlainRow key={`${o.number ?? "order"}-${index}`} title={title} details={details} status={o.statusLabel} />
            );
          })}
        </Section>
      ) : null}
      {projects && projects.items.length > 0 ? (
        <Section id="portal-projects" title="פרויקטים" more={projects.more}>
          {projects.items.map((p, index) => (
            <ProjectRow key={`${p.name}-${index}`} project={p} />
          ))}
        </Section>
      ) : null}
    </div>
  );
}
