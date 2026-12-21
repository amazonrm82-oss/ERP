"use client";

import Link from "next/link";
import { useState, type ComponentPropsWithRef } from "react";

import { intentPrefetch } from "./intent-link-logic";

type LinkProps = ComponentPropsWithRef<typeof Link>;

/**
 * A drop-in for next/link for links repeated in rows, cards and boards: it does not prefetch when it scrolls into
 * view, only once the person shows intent (mouse over, touch, focus). Every Link prop, ref and handler passes through;
 * the caller's own onMouseEnter / onTouchStart / onFocus still run. Single links (menus, back buttons) keep next/link.
 */
export function IntentLink({ prefetch, onMouseEnter, onTouchStart, onFocus, ...props }: LinkProps) {
  const [intent, setIntent] = useState(false);
  return (
    <Link
      {...props}
      prefetch={intentPrefetch(prefetch, intent)}
      onMouseEnter={(event) => {
        setIntent(true);
        onMouseEnter?.(event);
      }}
      onTouchStart={(event) => {
        setIntent(true);
        onTouchStart?.(event);
      }}
      onFocus={(event) => {
        setIntent(true);
        onFocus?.(event);
      }}
    />
  );
}
