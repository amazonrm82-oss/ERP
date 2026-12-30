"use client";

import { useEffect, useState } from "react";

import { SIGNUP_CLICK_PATH } from "../measure";
import styles from "./landing.module.css";

/** Whether the bar shows: never while the hero or the contact form is on the screen (issue 29, 2.3). */
export function stickyBarShown(heroVisible: boolean, contactVisible: boolean): boolean {
  return !heroVisible && !contactVisible;
}

/**
 * Issue 29 (2.3): on a phone, a bar fixed at the bottom with the page's own "הרשמה" and the footer's own WhatsApp link, so a
 * sign-up is one tap away on a long page. It is hidden (and out of the tab order) while the hero or the contact form is on the
 * screen, so it never covers the form's send button, and it stays above the phone's home indicator (safe area). Hidden on
 * the computer (CSS). Nothing is counted here: "הרשמה" is the page's counting link.
 */
export function StickyBar({ signupHref, whatsappHref, whatsappLabel }: { signupHref: string; whatsappHref: string; whatsappLabel: string }) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const hero = document.getElementById("hero-title")?.closest("section") ?? null;
    // issue 31 (2.2): the whole closing section (its sign-up half beside the form), not the form alone
    const contact = document.getElementById("contact")?.closest("section") ?? null;
    if (!hero || !contact || typeof IntersectionObserver === "undefined") return;
    const visible = new Map<Element, boolean>([
      [hero, true],
      [contact, false],
    ]);
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) visible.set(entry.target, entry.isIntersecting);
      setShown(stickyBarShown(visible.get(hero) ?? true, visible.get(contact) ?? false));
    });
    observer.observe(hero);
    observer.observe(contact);
    return () => observer.disconnect();
  }, []);

  return (
    <div className={styles.sticky} data-shown={String(shown)} hidden={!shown}>
      <a href={signupHref} rel={signupHref.startsWith(SIGNUP_CLICK_PATH) ? "nofollow" : undefined} className={`${styles.btn} ${styles.primary}`}>
        הרשמה
      </a>
      <a href={whatsappHref} dir="ltr" className={`${styles.btn} ${styles.ghost}`}>
        {whatsappLabel}
      </a>
    </div>
  );
}
