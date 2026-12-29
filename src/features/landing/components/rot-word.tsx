"use client";

import { useEffect, useRef, useState } from "react";

import styles from "./landing.module.css";
import { LANDING_MOTION_EVENT, type LandingMotionDetail } from "./motion";

/** The words that take turns in "כל ה___ של העסק" (the prototype's order). */
export const ROT_WORDS = ["לידים", "לקוחות", "עסקאות", "כסף"] as const;
/** One word every 1.4 s, round and round (owner, 29 December 2026: after "כסף" it starts again from "לידים"). */
export const ROT_SWAP_MS = 1400;

/** How long the cell takes to widen before a longer word is shown (it slides over the same time, landing.module.css). */
export const ROT_GROW_MS = 250;

/** Issue 29 (1.2): a longer word waits until the cell has widened for it, so it is never cut; a shorter one is shown at once
 * and the cell then narrows to it. Without measured widths the word is shown at once in the widest cell. */
export function rotGrowsFirst(current: number, next: number, widths: readonly number[] | null): boolean {
  return widths !== null && (widths[next] ?? 0) > (widths[current] ?? 0);
}

/** The next word's place: after the last word comes the first again. */
export function nextRotIndex(index: number): number {
  return (index + 1) % ROT_WORDS.length;
}

/**
 * The swapping word. Every word sits in the same grid cell; only the current word is visible (the others are
 * `visibility: hidden`, never a fading copy over it) and it comes in with a short fade that starts at a readable opacity. The
 * cell's width follows the word (measured): before a longer word the cell first widens (`rotGrowsFirst`), after a shorter one
 * it narrows, so a word is never cut or drawn over "של" and no gap stays after a short word; the sentence is whole at every
 * moment (issue 29, 1.2). Before the measurement (server render) the cell is as wide as the widest word. The page's
 * pause and prefers-reduced-motion drop the fade (landing.module.css); under reduced motion the hero shows a fixed sentence
 * instead (owner (1067) א, `HERO_STILL_LEAD` in sections.tsx).
 * It loops for as long as the page is open, so (WCAG 2.2.2) it stops with the page's one pause
 * button (`PauseButton`, through LANDING_MOTION_EVENT) and resumes with it. The server and prefers-reduced-motion
 * show the first word; screen readers get every word once.
 */
export function RotWord() {
  const [index, setIndex] = useState(0);
  // the word whose width the cell takes; runs ahead of `index` only while the cell widens for a longer word
  const [box, setBox] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(true);
  // each word's own width, so the cell fits the word shown and no gap is left after a short word
  const [widths, setWidths] = useState<number[] | null>(null);
  const cell = useRef<HTMLSpanElement>(null);
  const widthsRef = useRef<number[] | null>(null);
  useEffect(() => {
    widthsRef.current = widths;
  }, [widths]);

  useEffect(() => {
    const measure = () => {
      const spans = cell.current ? Array.from(cell.current.children) : [];
      const next = spans.map((el) => Math.ceil(el.getBoundingClientRect().width));
      setWidths(next.length === ROT_WORDS.length && next.every((w) => w > 0) ? next : null);
    };
    measure();
    void document.fonts?.ready.then(measure);
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReduced(query.matches);
    apply();
    query.addEventListener("change", apply);
    const onMotion = (event: Event) => setPaused((event as CustomEvent<LandingMotionDetail>).detail.paused);
    window.addEventListener(LANDING_MOTION_EVENT, onMotion);
    return () => {
      query.removeEventListener("change", apply);
      window.removeEventListener(LANDING_MOTION_EVENT, onMotion);
    };
  }, []);

  useEffect(() => {
    if (reduced || paused) return;
    let current = index;
    let shownNow = index;
    let grow: number | undefined;
    const timer = window.setInterval(() => {
      const next = nextRotIndex(current);
      const growsFirst = rotGrowsFirst(current, next, widthsRef.current);
      current = next;
      setBox(next);
      const show = () => {
        shownNow = next;
        setIndex(next);
      };
      if (growsFirst) grow = window.setTimeout(show, ROT_GROW_MS);
      else show();
    }, ROT_SWAP_MS);
    return () => {
      window.clearInterval(timer);
      if (grow !== undefined) window.clearTimeout(grow);
      // a widening that did not finish is dropped, so the cell fits the word shown again
      setBox(shownNow);
    };
    // `index` is read once when the loop (re)starts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced, paused]);

  const shown = reduced ? 0 : index;
  // paused (or reduced) the cell always fits the word shown
  const fit = reduced || paused ? shown : box;
  return (
    <>
      <span className="sr-only">{ROT_WORDS.join(", ")}</span>
      <span ref={cell} aria-hidden="true" className={styles.rot} style={widths ? { inlineSize: `${Math.max(widths[fit], widths[shown])}px` } : undefined}>
        {ROT_WORDS.map((word, i) => (
          <span key={word} data-on={String(i === shown)}>
            {word}
          </span>
        ))}
      </span>
    </>
  );
}
