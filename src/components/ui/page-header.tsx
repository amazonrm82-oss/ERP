import Link from "next/link";
import type { ReactNode } from "react";

import { BackIcon } from "@/components/ui/icons";

type PageHeaderProps = {
  title: string;
  description?: string;
  // link back to the parent list
  back?: { href: string; label: string };
  actions?: ReactNode;
  // badges that belong to the title (active, off, a kind), shown right after it and read with it
  badges?: ReactNode;
  // a second line under the title for what is not plain text: a status badge with a date, who changed it last
  meta?: ReactNode;
};

export function PageHeader({ title, description, back, actions, badges, meta }: PageHeaderProps) {
  return (
    <header className="mb-5 sm:mb-6">
      {back ? (
        <Link href={back.href} className="mb-2 inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink print:hidden">
          {/* "back" points against the reading direction: right in RTL */}
          <BackIcon className="size-4" />
          {back.label}
        </Link>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          {badges ? (
            <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold leading-tight text-balance break-words">
              <span className="min-w-0">{title}</span>
              {badges}
            </h1>
          ) : (
            <h1 className="text-2xl font-semibold leading-tight text-balance break-words">{title}</h1>
          )}
          {description ? <p className="mt-1 text-md text-ink-soft">{description}</p> : null}
          {meta ? <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-soft">{meta}</div> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
    </header>
  );
}
