"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/** The bar's menus are <details> (keyboard and screen readers know them). Issue 31 (1.1): Escape closes an open one and returns
 * the focus to its summary, a click outside closes it, and a new page closes them all (the help center keeps the bar between
 * its pages). */
export const NAV_DISCLOSURE_ATTR = "data-nav-disclosure";

export function NavDisclosures() {
  const pathname = usePathname();
  useEffect(() => {
    document.querySelectorAll<HTMLDetailsElement>(`details[${NAV_DISCLOSURE_ATTR}][open]`).forEach((d) => (d.open = false));
  }, [pathname]);
  useEffect(() => {
    const opened = () => Array.from(document.querySelectorAll<HTMLDetailsElement>(`details[${NAV_DISCLOSURE_ATTR}][open]`));
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      for (const d of opened()) {
        const hadFocus = d.contains(document.activeElement);
        d.open = false;
        if (hadFocus) d.querySelector("summary")?.focus();
      }
    };
    const onClick = (event: MouseEvent) => {
      for (const d of opened()) if (!(event.target instanceof Node && d.contains(event.target))) d.open = false;
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onClick);
    };
  }, []);
  return null;
}
