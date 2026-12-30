// issue #32 1.2: the document's scroll padding while a record card's sticky top part is on the page. The app's own padding
// (globals.css: 4.5rem, the top bar and a little room) plus the part's height, so an anchor never lands under it.
export function jumpPaddingTop(stickyHeight: number): string {
  const height = Number.isFinite(stickyHeight) && stickyHeight > 0 ? Math.ceil(stickyHeight) : 0;
  return height === 0 ? "4.5rem" : `calc(4.5rem + ${height}px)`;
}
