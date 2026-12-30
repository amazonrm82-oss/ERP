"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/** The bar's menus are <details> (keyboard and screen readers know them). Issue 31 (1.1): Escape closes an open one and returns
 * the focus to its summary, a click outside closes it, and a new page closes them all (the help center keeps the bar between
 * its pages). */
export const NAV_DISCLOSURE_ATTR = "data-nav-disclosure";
/** A menu that also closes when the keyboard's focus leaves it (the bar's dropdown on the computer). */
export const NAV_CLOSE_ON_BLUR_ATTR = "data-nav-close-on-blur";

export function NavDisclosures() {
  const pathname = usePathname();
  useEffect(() => {
    document.querySelectorAll<HTMLDetailsElement>(`details[${NAV_DISCLOSURE_ATTR}][open]`).forEach((d) => (d.open = false));
  }, [pathname]);
  useEffect(() => {
    const opened = () => [...document.querySelectorAll<HTMLDetailsElement>(`details[${NAV_DISCLOSURE_ATTR}][open]`)];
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
    // issue 31 (review 7): the computer's "ענפים" menu closes when the focus leaves it (Tab past its last link). Only a focus
    // that moved to another element counts: a click on a link that takes no focus (Safari) leaves relatedTarget null and must
    // still reach its link; a click elsewhere is the click listener's.
    const onFocusOut = (event: FocusEvent) => {
      const to = event.relatedTarget;
      if (!(to instanceof Node)) return;
      for (const d of opened()) if (d.hasAttribute(NAV_CLOSE_ON_BLUR_ATTR) && d.contains(event.target as Node) && !d.contains(to)) d.open = false;
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onClick);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);
  return null;
}
