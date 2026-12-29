"use client";

import { Input } from "@/components/ui/field";
import { SearchIcon } from "@/components/ui/icons";
import { cn } from "@/lib/cn";

type Props = {
  value: string;
  onChange: (value: string) => void;
  // sm in the side list, md on the settings page
  size?: "sm" | "md";
  className?: string;
};

/** 1045: the search box over the settings sections. Escape clears it. */
export function SettingsSearch({ value, onChange, size = "md", className }: Props) {
  return (
    <div className={cn("relative", className)}>
      <SearchIcon aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-soft" />
      <Input
        type="search"
        aria-label="חיפוש בהגדרות"
        placeholder="חיפוש בהגדרות"
        autoComplete="off"
        controlSize={size}
        className="ps-9"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.preventDefault();
            onChange("");
          }
        }}
      />
    </div>
  );
}
