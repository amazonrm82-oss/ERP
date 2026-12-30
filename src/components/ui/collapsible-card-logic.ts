// issue #32 1.4: when a collapsed card section shows its body. Pure, so the rules are tested without a browser.

// "auto" until the person opens or closes it: then it is open only while it holds something (a count above 0, a tag,
// a sent document); "open" / "closed" once the person chose, or once something forced it open
export type CollapsibleState = "auto" | "open" | "closed";

export function collapsibleExpanded(state: CollapsibleState, hasContent: boolean): boolean {
  return state === "open" || (state === "auto" && hasContent);
}

// the state the page draws before the browser knows what streamed in: content known on the server opens it, else the
// CSS judges a streamed card's own content mark ([data-has-content])
export function collapsibleDomState(state: CollapsibleState, hasContent: boolean): CollapsibleState {
  return state === "auto" && hasContent ? "open" : state;
}

// the id a link points at (location.hash), or null; a malformed escape is taken as written
export function hashTarget(hash: string): string | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

// what opens a collapsed section by itself: a validation message or a field marked invalid inside it
export const COLLAPSIBLE_ERROR_SELECTOR = '[role="alert"]:not(:empty), [aria-invalid="true"]';
