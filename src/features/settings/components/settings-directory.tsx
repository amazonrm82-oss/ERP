"use client";

import Link from "next/link";
import { useState } from "react";

import { EmptyState } from "@/components/ui/feedback";
import { ForwardIcon } from "@/components/ui/icons";

import { filterSettingsGroups, settingsMatchCountText, settingsNoMatchText } from "../search";
import { settingsGroups, type SettingsAccess } from "../sections";
import { SettingsSearch } from "./settings-search";

/**
 * The settings page's grouped list (FXU-13) with its search box (1045). The groups are worked out here from the access the
 * server judged, as the side list does, so the icons stay components and nothing is fetched again.
 */
export function SettingsDirectory({ orgId, access }: { orgId: string; access: SettingsAccess }) {
  const [query, setQuery] = useState("");
  const groups = filterSettingsGroups(settingsGroups(orgId, access), query);
  const searching = query.trim().length > 0;
  const count = groups.reduce((sum, group) => sum + group.sections.length, 0);
  return (
    <>
      <SettingsSearch value={query} onChange={setQuery} className="mb-6 max-w-md" />
      <p role="status" aria-live="polite" className="sr-only">
        {searching ? (count > 0 ? settingsMatchCountText(count) : settingsNoMatchText(query)) : ""}
      </p>
      {searching && count === 0 ? (
        <div className="mb-6 rounded-lg border border-line bg-surface">
          <EmptyState kind="search" title={settingsNoMatchText(query)} description="נסו מילה אחרת, למשל שם של מסך או של רשימה." />
        </div>
      ) : (
        // columns, not a grid: the groups differ in length, so each one follows the one above it without a gap
        <div className="gap-6 lg:columns-2">
          {groups.map((group, index) => (
            <section key={group.label} aria-labelledby={`settings-group-${index}`} className="mb-6 break-inside-avoid">
              <h2 id={`settings-group-${index}`} className="mb-2 text-lead font-semibold">
                {group.label}
              </h2>
              <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
                {group.sections.map((section) => (
                  <li key={section.href}>
                    <Link href={section.href} className="flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-canvas">
                      <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
                        <section.icon className="size-5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium text-ink">{section.label}</span>
                        <span className="block text-sm text-ink-soft">{section.description}</span>
                      </span>
                      <ForwardIcon className="size-5 shrink-0 text-ink-soft" />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
