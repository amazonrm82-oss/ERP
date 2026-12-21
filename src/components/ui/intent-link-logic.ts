/**
 * When an IntentLink prefetches (see intent-link.tsx).
 *
 * Next 16 prefetches every <Link> that enters the viewport, and for our dynamic record pages that renders the
 * page down to its loading boundary, generateMetadata included (auth, org_context and a record read per link).
 * A list of 50 rows cost about 150 server calls before anyone clicked. An IntentLink prefetches only after the
 * person shows intent (pointer over it, a touch, keyboard focus).
 *
 * - The caller's explicit `prefetch` (true, false, "auto") always wins: that is a deliberate choice.
 * - Otherwise: `false` until intent, then `null` (Next's default prefetch), as the prefetching guide shows.
 */
export type PrefetchValue = boolean | "auto" | null | undefined;

export function intentPrefetch(callerPrefetch: PrefetchValue, intent: boolean): PrefetchValue {
  if (callerPrefetch !== undefined && callerPrefetch !== null) return callerPrefetch;
  return intent ? null : false;
}
