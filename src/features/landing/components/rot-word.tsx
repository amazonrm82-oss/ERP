"use client";

import { useEffect, useState } from "react";

import styles from "./landing.module.css";
import { LANDING_MOTION_EVENT, type LandingMotionDetail } from "./motion";

/** The words that take turns in "כל ה___ של העסק" (the prototype's order). */
export const ROT_WORDS = ["לידים", "לקוחות", "עסקאות", "כסף"] as const;
/** One word every 1.4 s, round and round (owner, 29 December 2026: after "כסף" it starts again from "לידים"). */
export const ROT_SWAP_MS = 1400;

/** The next word's place: after the last word comes the first again. */
export function nextRotIndex(index: number): number {
  return (index + 1) % ROT_WORDS.length;
}

/**
 * The swapping word. Every word sits in the same grid cell, so the cell is as wide as the widest word and the sentence never
 * moves; only the current word is visible (the others are `visibility: hidden`, never a fading copy over it), and it comes in
 * with a short fade that starts at a readable opacity, so the sentence is whole at every moment (issue 29, 1.2). The page's
 * pause and prefers-reduced-motion drop the fade (landing.module.css); under reduced motion the hero shows a fixed sentence
 * instead (owner (1067) א, `HERO_STILL_LEAD` in sections.tsx).
 * It loops for as long as the page is open, so (WCAG 2.2.2) it stops with the page's one pause
 * button (`PauseButton`, through LANDING_MOTION_EVENT) and resumes with it. The server and prefers-reduced-motion
 * show the first word; screen readers get every word once.
 */
export function RotWord() {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(true);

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
    const timer = window.setInterval(() => setIndex(nextRotIndex), ROT_SWAP_MS);
    return () => window.clearInterval(timer);
  }, [reduced, paused]);

  const shown = reduced ? 0 : index;
  return (
    <>
      <span className="sr-only">{ROT_WORDS.join(", ")}</span>
      <span aria-hidden="true" className={styles.rot}>
        {ROT_WORDS.map((word, i) => (
          <span key={word} data-on={String(i === shown)}>
            {word}
          </span>
        ))}
      </span>
    </>
  );
}
