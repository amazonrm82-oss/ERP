import styles from "./landing.module.css";

// Owner (1068) ב: "ככה זה נראה" right under the hero, before "שלושה דברים". Real screenshots of the system with sample data
// (WebP, same origin, captured at double density and shown at the declared 1x size, so they stay sharp on high-density screens and are never upscaled). On a computer each pair is the computer shot with the phone shot beside it; on a phone
// only the phone shots, one below the other (the computer shots are hidden below 820px, the page's phone breakpoint).
// Every picture has width/height (no layout shift), lazy loading and a Hebrew text that says what is seen.

export type LandingShot = { src: string; width: number; height: number; alt: string };
export type LandingShotPair = { key: string; computer: LandingShot; phone: LandingShot };

export const SCREENSHOTS_TITLE = "ככה זה נראה";
export const SCREENSHOTS_CAPTION = "צילום מסך מהמערכת, עם נתוני דוגמה";

export const LANDING_SCREENSHOTS: LandingShotPair[] = [
  {
    key: "my-day",
    computer: {
      src: "/landing/my-day-computer.webp",
      width: 1280,
      height: 800,
      alt: "צילום מסך של 'היום שלי' במחשב: רשימת 'מה הלאה' עם לידים שמחכים למענה, לצד תפריט המערכת",
    },
    phone: {
      src: "/landing/my-day-phone.webp",
      width: 360,
      height: 800,
      alt: "צילום מסך של 'היום שלי' בטלפון: רשימת 'מה הלאה' עם לידים שמחכים למענה, ותפריט תחתון",
    },
  },
  {
    key: "deals",
    computer: {
      src: "/landing/deals-board-computer.webp",
      width: 1280,
      height: 800,
      alt: "צילום מסך של לוח העסקאות במחשב: עמודות לפי שלב בתהליך המכירה וכרטיסי עסקה עם סכומים",
    },
    phone: {
      src: "/landing/deals-board-phone.webp",
      width: 360,
      height: 800,
      alt: "צילום מסך של לוח העסקאות בטלפון: סיכום העסקאות הפתוחות, עמודות לפי שלב וכרטיסי עסקה עם סכומים",
    },
  },
];

function Shot({ shot, className }: { shot: LandingShot; className: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a pre-sized WebP from public/, already compressed; width and height are set
    <img
      src={shot.src}
      width={shot.width}
      height={shot.height}
      alt={shot.alt}
      loading="lazy"
      decoding="async"
      className={`${styles.shotImg} ${className}`}
    />
  );
}

export function Screenshots() {
  return (
    <section aria-labelledby="screens-title" className={styles.sec}>
      <div className={styles.wrap}>
        <h2 id="screens-title" className="text-ln-h2">
          {SCREENSHOTS_TITLE}
        </h2>
        <p className={`${styles.lead} mt-4`}>{SCREENSHOTS_CAPTION}</p>
        <div className={styles.shotPairs}>
          {LANDING_SCREENSHOTS.map((pair) => (
            <div key={pair.key} className={styles.shotPair}>
              <Shot shot={pair.computer} className={styles.shotComputer} />
              <Shot shot={pair.phone} className={styles.shotPhone} />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
