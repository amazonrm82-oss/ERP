import Image from "next/image";
import type { ReactNode } from "react";
import Link from "next/link";

import { SkipLink } from "@/components/skip-link";
import { ChatIcon, PhoneIcon } from "@/components/ui/icons";
import { PUBLISHED_BLOG_POSTS } from "@/features/blog/posts";
import { LEGAL_DOCUMENTS } from "@/features/legal/documents";
import { SMS_PACKS } from "@/features/sms-balance/packs";
import { formatNumber } from "@/lib/format";
import { paths } from "@/lib/paths";
import { SUPPORT } from "@/lib/support";
import { SUPPORT_PHONE } from "@/lib/support-phone";
import logoDark from "@/assets/mexuz-logo-dark.png";

import { adSourcesSoon, leadSourcesSentence, type AdSourcesReady } from "../ad-sources";
import { FOOTER_COLUMN_TITLES, FOOTER_COMPANY, FOOTER_PRODUCT, NAV_FEATURES, NAV_HELP, NAV_INDUSTRIES, NAV_INDUSTRIES_LABEL, NAV_PRICING } from "../site-nav";
import { TRIAL_DAYS } from "../pricing";
import { SIGNUP_CLICK_PATH } from "../measure";
import { CurrentLink, IndustriesSummary } from "./current-link";
import { HeroCanvas } from "./hero-canvas";
import { NavDisclosures } from "./nav-disclosures";
import styles from "./landing.module.css";
import { PauseButton } from "./pause-button";
import { RotWord } from "./rot-word";

// LND-20 v2: the landing page's sections, one to one with the owner's approved prototype (texts and order). Names, phones
// and amounts in the product pictures are demo data.

/** LND-14: a counting link (/go/signup) is a plain <a rel="nofollow">, never prefetched; any other link stays a <Link>. The home
 * page and the inner marketing pages pass their counting link; legal texts and developers keep /signup. */
export function SignupLink({ href, className, children }: { href: string; className: string; children: ReactNode }) {
  if (href.startsWith(SIGNUP_CLICK_PATH)) {
    return (
      <a href={href} rel="nofollow" className={className}>
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={className}>
      {children}
    </Link>
  );
}

/** `pricingHref`: the home page carries its visit's source to the price list's page (issue 31, 1.3). */
export function LandingNav({ signupHref = paths.signup, pricingHref = NAV_PRICING.href }: { signupHref?: string; pricingHref?: string } = {}) {
  return (
    <header className={styles.nav}>
      {/* WEB-04: the first stop of the keyboard on every page with this bar */}
      <SkipLink />
      <div className={`${styles.wrap} ${styles.navInner}`}>
        <Link href={paths.landing} aria-label="Mexuz, לדף הבית" className="rounded-md">
          <Image src={logoDark} alt="" priority className={styles.logo} sizes="160px" />
        </Link>
        {/* 1051 (owner): the capabilities and the price list beside sign-in; issue 31 (1.1), owner (1088) א: the industries menu
            and the help center too. Below 560px they are all in the one menu (issue 29, 2.1). */}
        <nav aria-label="ניווט באתר" className={styles.navLinks}>
          <CurrentLink href={NAV_FEATURES.href}>{NAV_FEATURES.label}</CurrentLink>
          <details className={styles.navDrop} data-nav-disclosure="" data-nav-close-on-blur="">
            <IndustriesSummary>{NAV_INDUSTRIES_LABEL}</IndustriesSummary>
            <ul>
              {NAV_INDUSTRIES.map((item) => (
                <li key={item.href}>
                  <CurrentLink href={item.href}>{item.label}</CurrentLink>
                </li>
              ))}
            </ul>
          </details>
          <CurrentLink href={pricingHref}>{NAV_PRICING.label}</CurrentLink>
          <CurrentLink href={NAV_HELP.href}>{NAV_HELP.label}</CurrentLink>
        </nav>
        <nav aria-label="כניסה והרשמה" className={styles.navActions}>
          <Link href={paths.login} className={`${styles.btn} ${styles.ghost} ${styles.navLogin}`}>
            כניסה
          </Link>
          <SignupLink href={signupHref} className={`${styles.btn} ${styles.primary}`}>
            הרשמה
          </SignupLink>
          {/* issue 29 (2.1): below 560px the bar is one row; the site's links and sign-in move into this menu
              (owner (1085) ב: "תפריט", the word a first-time visitor looks for) */}
          <details className={styles.navMenu} data-nav-disclosure="">
            <summary className={`${styles.btn} ${styles.ghost}`}>תפריט</summary>
            <ul>
              <li>
                <CurrentLink href={NAV_FEATURES.href}>{NAV_FEATURES.label}</CurrentLink>
              </li>
              <li>
                <span className={styles.navGroup} id="nav-menu-industries">
                  {NAV_INDUSTRIES_LABEL}
                </span>
                <ul aria-labelledby="nav-menu-industries">
                  {NAV_INDUSTRIES.map((item) => (
                    <li key={item.href}>
                      <CurrentLink href={item.href}>{item.label}</CurrentLink>
                    </li>
                  ))}
                </ul>
              </li>
              <li>
                <CurrentLink href={pricingHref}>{NAV_PRICING.label}</CurrentLink>
              </li>
              <li>
                <CurrentLink href={NAV_HELP.href}>{NAV_HELP.label}</CurrentLink>
              </li>
              <li>
                <Link href={paths.login}>כניסה</Link>
              </li>
            </ul>
          </details>
        </nav>
        <NavDisclosures />
      </div>
    </header>
  );
}

function ProductMock() {
  const rows = [
    { name: "משה כהן", phone: "050-1234567", status: "בשיחה" },
    { name: "שירה אברהם", phone: "052-7654321", status: "הצעה נשלחה" },
    { name: "דוד מזרחי", phone: "054-1112233", status: "פגישה" },
  ];
  return (
    <div className={styles.stage} role="img" aria-label='הדגמה: ליד נכנס לרשימה, התראה בטלפון, הנציג לוקח אותו'>
      <div className={styles.laptop} aria-hidden="true">
        <div className={styles.screen}>
          <aside className={styles.side}>
            <Image src={logoDark} alt="" className={styles.logo} sizes="110px" />
            <div>היום שלי</div>
            <div className={styles.on}>לידים</div>
            <div>אנשי קשר</div>
            <div>עסקאות</div>
            <div>משימות</div>
            <div>יומן</div>
            <div>דוחות</div>
          </aside>
          <div className={styles.main}>
            <h4>לידים</h4>
            <p className={styles.sub}>לידים שעוד לא סוננו. כשמתאים, ממירים לאיש קשר ולעסקה.</p>
            <span className={styles.timer}>לא נענה · 00:42</span>
            <div className={`${styles.row} ${styles.rowIn}`}>
              <span className={styles.nm}>אורית נחום</span>
              <span className={styles.ph}>050-7788990</span>
              <span className={`${styles.st} ${styles.stNew}`}>חדש</span>
              <span className={`${styles.st} ${styles.stMine}`}>בטיפול: רונית</span>
            </div>
            {rows.map((row) => (
              <div key={row.name} className={styles.row}>
                <span className={styles.nm}>{row.name}</span>
                <span className={styles.ph}>{row.phone}</span>
                <span className={styles.st}>{row.status}</span>
              </div>
            ))}
            <div className={styles.done}>✓ רונית לקחה את הליד</div>
          </div>
        </div>
        <div className={styles.base} />
      </div>
      <div className={styles.phone} aria-hidden="true">
        <div className={styles.pscreen}>
          <div className={styles.toast}>
            <b>ליד חדש: אורית נחום</b>
            <span className={styles.toastT}>מהאתר · מטבח מודולרי · לפני רגע</span>
            <div className={styles.take}>
              <span>אחר כך</span>
              <span className={styles.go}>לקחתי</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Owner (1067) א: what a visitor who asked for less motion reads instead of the swapping word. */
export const HERO_STILL_LEAD = "כל הלידים, הלקוחות, העסקאות והכסף של העסק במקום אחד. בעברית, בטלפון ובמחשב.";

export function Hero({ signupHref = paths.signup }: { signupHref?: string } = {}) {
  return (
    <section aria-labelledby="hero-title" className={styles.hero}>
      <HeroCanvas />
      <div aria-hidden="true" className={`${styles.orb} ${styles.orbA}`} />
      <div aria-hidden="true" className={`${styles.orb} ${styles.orbB}`} />
      <div aria-hidden="true" className={`${styles.orb} ${styles.orbC}`} />
      <div className={styles.wrap}>
        <span className={styles.tag}>
          <i aria-hidden="true" /> {TRIAL_DAYS} ימי ניסיון חינם · בלי כרטיס אשראי
        </span>
        <h1 id="hero-title" className="text-ln-h1">
          ליד נכנס.
          <br />
          תוך <span className={styles.mark}>דקה</span> מישהו מתקשר.
        </h1>
        <p className={`${styles.heroLead} text-ln-lead`}>
          <span className={styles.leadMoving}>
            כל ה<RotWord /> של העסק, במקום אחד. בעברית, בטלפון ובמחשב.
          </span>
          <span className={styles.leadStill}>{HERO_STILL_LEAD}</span>
        </p>
        <div className={styles.ctas}>
          <SignupLink href={signupHref} className={`${styles.btn} ${styles.primary}`}>
            הרשמה לתקופת ניסיון
          </SignupLink>
          <a href="#contact" className={`${styles.btn} ${styles.ghost}`}>
            שנחזור אליכם
          </a>
        </div>
        <p className={styles.hint}>מתחילים ב-5 דקות. אפשר לייבא את מה שיש לכם באקסל.</p>
        <ProductMock />
      </div>
    </section>
  );
}

/** DRAFT list of business kinds (the prototype's), until there are customer logos. Written twice so the strip never ends. */
export const MARQUEE_KINDS = ["מספרות", "קליניקות", "קבלנים", "סטודיו ואולפנים", "מטבחים ונגרות", "מכוני כושר", "סוכנויות ביטוח", "משרדי תיווך", "מורים פרטיים", "חנויות"];

export function Marquee() {
  return (
    <div className={styles.marq}>
      <p className="sr-only">מתאים ל{MARQUEE_KINDS.join(", ")}.</p>
      <div className={styles.track} aria-hidden="true">
        {[...MARQUEE_KINDS, ...MARQUEE_KINDS].map((kind, i) => (
          <span key={`${kind}-${i}`}>{kind}</span>
        ))}
      </div>
    </div>
  );
}

/** 1052: the sources sentence follows the lead-ad platforms' readiness (booleans from the server). */
function steps(ads: AdSourcesReady) {
  return [
    { title: "נרשמים ומזמינים את הצוות", text: "שם לעסק, הזמנה במייל לעובדים, וייבוא הלקוחות מאקסל אם יש." },
    { title: "מחברים את מקורות הלידים", text: leadSourcesSentence(ads) },
    { title: "הצוות עובד מהטלפון", text: 'התראה על כל ליד, "לקחתי" בלחיצה, חיוג ו-WhatsApp מהרשימה, ו"היום שלי" לכל אחד.' },
  ];
}

export function Steps({ ads }: { ads: AdSourcesReady }) {
  const STEPS = steps(ads);
  return (
    <section aria-labelledby="steps-title" className={styles.sec}>
      <div className={styles.wrap}>
        <span className={styles.eyebrow}>איך זה עובד</span>
        <h2 id="steps-title" className="mt-3 text-ln-h2">
          שלושה צעדים, ואף ליד לא נופל בין הכיסאות
        </h2>
        <ol className={styles.steps}>
          {STEPS.map((step, i) => (
            <li key={step.title} className={styles.step}>
              <div aria-hidden="true" className={`${styles.stepN} text-ln-step`}>
                {i + 1}
              </div>
              <h3 className="mt-1.5 text-ln-h3">{step.title}</h3>
              <p>{step.text}</p>
              {/* issue 29 (1.4): the sources step leads to the contact form while a lead-ad platform is "בקרוב" */}
              {i === 1 && adSourcesSoon(ads).length > 0 ? (
                <a href="#contact" className={styles.adsSoonLink}>
                  עדכנו אותי כשזה עולה
                </a>
              ) : null}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

const MORE = ["הצעות מחיר", "הזמנות", "תשלומים וגבייה", "דף קביעת תור", "מסמכים לחתימה", "כרטיסיות", "כרטיס ביקור וקוד QR", "אוטומציות", "דוחות", "ייבוא מאקסל", "צוותים והרשאות", "אימות דו-שלבי"];
/** 1056 ב (owner): capabilities a plan holds and a customer uses today; NPS only while a customer message can go out. */
const MORE_NOW = ["אזור אישי ללקוח", "שיעורים קבוצתיים", "רשימת המתנה לתורים", "חבר מביא חבר"];
const MORE_SENDING = ["סקר המלצה (NPS)"];

export function moreChips(sending: boolean): string[] {
  return [...MORE, ...MORE_NOW, ...(sending ? MORE_SENDING : [])];
}

export function ProductBlocks({ sending }: { sending: boolean }) {
  return (
    <section aria-labelledby="blocks-title" className={`${styles.sec} ${styles.alt}`}>
      <div className={styles.wrap}>
        <span className={styles.eyebrow}>מה שחשוב באמת</span>
        <h2 id="blocks-title" className="mt-3 text-ln-h2">
          שלושה דברים שהמערכת עושה בשבילכם כל יום
        </h2>

        <div className={styles.block}>
          <div className={styles.txt}>
            <h3 className="text-ln-h3">לידים: כל פנייה במקום אחד, עם שעון</h3>
            <p>פניות מהאתר, מהטופס ומהטלפון נכנסות לרשימה אחת. ליד שאיש לא ענה לו מקבל שעון, והמנהל רואה את זה לפני שהלקוח הולך למתחרה.</p>
            <ul className={styles.ticks}>
              <li>חיוג ו-WhatsApp בלחיצה מהרשימה</li>
              <li>חלוקה אוטומטית לצוות לפי תור, עומס או כללים</li>
              <li>&quot;לקחתי&quot;: הראשון שלוחץ מקבל את הליד</li>
            </ul>
          </div>
          <div className={styles.shot} role="img" aria-label="רשימת לידים בטלפון עם חיוג ו-WhatsApp לכל ליד">
            <div className={styles.phoneShot} aria-hidden="true">
              <div className={styles.phoneIn}>
                {[
                  ["אורית נחום", "מטבח מודולרי · 3 יח'"],
                  ["גיל ששון", "שיפוץ חדר רחצה"],
                  ["נועה פרידמן", "סטודיו נועה"],
                ].map(([name, line]) => (
                  <div key={name} className={styles.row}>
                    <div>
                      <span className={styles.nm}>{name}</span>
                      <br />
                      <small>{line}</small>
                    </div>
                    <div className={styles.act}>
                      <span>
                        <PhoneIcon className="size-4" />
                      </span>
                      <span>
                        <ChatIcon className="size-4" />
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className={styles.block}>
          <div className={styles.txt}>
            <h3 className="text-ln-h3">עסקאות: לוח שמראה איפה כל שקל תקוע</h3>
            <p>שלבי המכירה שלכם, סכום פתוח בכל שלב, ועסקה שנתקעה יותר מדי זמן מסומנת. גוררים לשלב הבא וממשיכים.</p>
            <ul className={styles.ticks}>
              <li>הצעת מחיר מהקטלוג, PDF ממותג וחתימה מהטלפון</li>
              <li>הצעה שאושרה הופכת להזמנה</li>
              <li>יעד לעסק, לצוות ולנציג</li>
            </ul>
          </div>
          <div className={styles.shot} role="img" aria-label="לוח עסקאות בשלושה שלבים עם סכום פתוח בכל שלב">
            <div className={styles.board} aria-hidden="true">
              <div className={styles.col}>
                <h5>
                  פנייה <b>₪48,000</b>
                </h5>
                <div className={styles.card}>
                  כהן ובניו<small>₪18,000 · 3 ימים</small>
                </div>
                <div className={styles.card}>
                  סטודיו נועה<small>₪30,000 · היום</small>
                </div>
              </div>
              <div className={styles.col}>
                <h5>
                  הצעה <b>₪112,500</b>
                </h5>
                <div className={`${styles.card} ${styles.drag}`}>
                  מזרחי נכסים<small>₪64,500 · נצפתה</small>
                </div>
                <div className={styles.card}>
                  שלום הפקות<small>₪48,000 · 9 ימים ⚠</small>
                </div>
              </div>
              <div className={styles.col}>
                <h5>
                  נסגר <b>₪84,000</b>
                </h5>
                <div className={styles.card}>
                  רוזן אדריכלים<small>₪84,000 · אתמול</small>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className={styles.block}>
          <div className={styles.txt}>
            <h3 className="text-ln-h3">כסף: מספר אחד כל בוקר</h3>
            <p>עסקאות תקועות, הצעות פתוחות וחובות באיחור, מסוכמים לשקל אחד. לכל שורה יש פעולה אחת, ותזכורות הגבייה יוצאות לבד.</p>
            <ul className={styles.ticks}>
              <li>רישום תשלומים, צ&apos;קים והחזרים</li>
              <li>כרטסת לקוח וחובות לפי גיל</li>
              <li>כרטיסיות שנפתחות עם התשלום</li>
            </ul>
          </div>
          <div className={`${styles.shot} ${styles.money}`} role="img" aria-label="מסך כסף שמחכה: סכום אחד ושלוש שורות">
            <div aria-hidden="true">
              <div className={`${styles.big} text-ln-money`}>₪224,790</div>
              <div className={styles.cap}>מחכה לכם השבוע</div>
              <div className={styles.moneyRows}>
                <div>
                  <span>הצעות פתוחות (6)</span>
                  <b>₪112,500</b>
                </div>
                <div>
                  <span>עסקאות תקועות (4)</span>
                  <b>₪71,290</b>
                </div>
                <div>
                  <span>חובות באיחור (3)</span>
                  <b>₪41,000</b>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className={styles.more}>
          {moreChips(sending).map((item) => (
            <span key={item}>{item}</span>
          ))}
          <Link href={paths.features}>כל היכולות ←</Link>
        </div>
      </div>
    </section>
  );
}

export const FOUNDER_QUOTE = {
  text: "בניתי את Mexuz כי ראיתי עסקים טובים מפספסים לידים רק כי הטלפון צלצל בזמן הלא נכון. המערכת דואגת שכל פנייה תגיע למישהו, ושאף אחד לא יצטרך לזכור בראש.",
  name: "מתן זזון",
  role: "מייסד Mexuz",
};

export function Quote() {
  return (
    <section aria-label="מהמייסד" className={`${styles.sec} ${styles.secTight} ${styles.alt}`}>
      <div className={styles.wrap}>
        <figure className={styles.quote}>
          <blockquote className="text-ln-quote">&quot;{FOUNDER_QUOTE.text}&quot;</blockquote>
          <figcaption>
            <b>{FOUNDER_QUOTE.name}</b> · {FOUNDER_QUOTE.role}
          </figcaption>
        </figure>
      </div>
    </section>
  );
}

export const SMS_PACKS_SOON_LINE = "רכישת חבילות נפתחת בקרוב.";

/** SMS-06 (owner, 18 November 2026): SMS is bought in prepaid packs in every plan, never a monthly quota; prices from SMS_PACKS.
 * `packsOpen`: whether a real billing provider exists to buy them (owner (339) ב; a boolean from the server, never an env). */
export function smsPacksAnswer(packsOpen = true): string {
  const packs = SMS_PACKS.map((pack) => `${formatNumber(pack.segments)} הודעות ב-${formatNumber(Math.round(pack.priceAgorot / 100))} ₪`);
  const answer = `קונים חבילת הודעות מראש, בכל חבילת מנוי: ${packs.slice(0, -1).join(", ")} או ${packs[packs.length - 1]}, לפני מע"מ. הודעה ארוכה נספרת כשתיים או יותר.`;
  return packsOpen ? answer : `${answer} ${SMS_PACKS_SOON_LINE}`;
}

const SMS_QUESTION = "כמה עולה SMS?";

export const FAQ = [
  { q: "כמה זמן לוקח להתחיל?", a: "נרשמים, נותנים שם לעסק ומוסיפים ליד תוך דקות. ייבוא הלקוחות מאקסל לוקח כרבע שעה, ואפשר לבטל ייבוא." },
  { q: "הנתונים שלי בטוחים?", a: "המידע שלכם שמור במסד נתונים באיחוד האירופי (אירלנד), עם הפרדה מלאה בין עסקים, אימות דו-שלבי ויומן של כל שינוי. אפשר לייצא הכול בכל רגע." },
  { q: "אפשר לייבא ממערכת אחרת?", a: "כן. Excel או CSV, עם מיפוי עמודות, זיהוי כפולים, ויצירת סטטוסים ומקורות שחסרים תוך כדי." },
  { q: "אפשר לבטל בכל עת?", a: "כן, בלי התחייבות. הביטול נכנס לתוקף בסוף התקופה ששולמה, והנתונים זמינים לייצוא לפני הסגירה." },
  { q: "יש WhatsApp?", a: "חיוג ו-WhatsApp בלחיצה מכל ליד ואיש קשר כבר היום, עם תבניות הודעה. הודעות אוטומטיות ב-WhatsApp בדרך." },
  { q: SMS_QUESTION, a: smsPacksAnswer() },
];

/** `smsPacksOpen`: from the server's provider readiness (provider-readiness.ts), so the SMS answer says while packs cannot be
 * bought yet. */
export function Faq({ smsPacksOpen = true }: { smsPacksOpen?: boolean } = {}) {
  return (
    <section aria-labelledby="faq-title" className={`${styles.sec} ${styles.secTight}`}>
      <div className={`${styles.wrap} ${styles.center}`}>
        <span className={styles.eyebrow}>שאלות נפוצות</span>
        <h2 id="faq-title" className="mt-3 text-ln-h2">
          מה שכולם שואלים לפני שמתחילים
        </h2>
        <div className={styles.faq}>
          {FAQ.map((item) => (
            <details key={item.q}>
              <summary>{item.q}</summary>
              <p>{item.q === SMS_QUESTION ? smsPacksAnswer(smsPacksOpen) : item.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

/** Issue 31 (2.2): the self sign-up half of the home page's one closing section (contact-section.tsx `Closing`), with the old
 * closing strip's text and button. */
export function Cta({ signupHref = paths.signup }: { signupHref?: string } = {}) {
  return (
    <div className={`${styles.cta} ${styles.closingPart}`}>
      <h2 id="cta-title" className="text-ln-h2">
        מתחילים בכמה דקות
      </h2>
      <p>נרשמים, נותנים שם לעסק, ומוסיפים את הליד הראשון. אפשר לייבא את מה שיש לכם באקסל.</p>
      <SignupLink href={signupHref} className={`${styles.btn} ${styles.ctaBtn}`}>
        הרשמה לתקופת ניסיון
      </SignupLink>
    </div>
  );
}

/** Issue 31 (1.4, owner (1090) א): the one footer of the marketing site and the help center, in four columns. `pricingHref`: the
 * home page carries its visit's source to the price list's page. `pauseControl`:
 * the page's one pause control for its moving parts, beside the accessibility statement (issue 29, 3.1). */
export function LandingFooter({ pauseControl = false, pricingHref = NAV_PRICING.href }: { pauseControl?: boolean; pricingHref?: string } = {}) {
  const t = FOOTER_COLUMN_TITLES;
  return (
    <footer className={styles.footer}>
      <div className={`${styles.wrap} ${styles.footerInner}`}>
        <nav aria-label="מידע ומסמכים" className={styles.footerCols}>
          <div>
            <h2 id="footer-product" className={styles.footerTitle}>
              {t.product}
            </h2>
            <ul aria-labelledby="footer-product">
              {/* the price list's link carries the home page's source on, as the bar's (issue 31, 1.3) */}
              {FOOTER_PRODUCT.map((link) => (
                <li key={link.href}>
                  <CurrentLink href={link === NAV_PRICING ? pricingHref : link.href}>{link.label}</CurrentLink>
                </li>
              ))}
              {/* WEB-07: only once a post is published (an empty index is noindex and says "בדרך") */}
              {PUBLISHED_BLOG_POSTS.length > 0 ? (
                <li>
                  <CurrentLink href={paths.blog}>בלוג ומדריכים</CurrentLink>
                </li>
              ) : null}
            </ul>
          </div>
          <div>
            <h2 id="footer-industries" className={styles.footerTitle}>
              {t.industries}
            </h2>
            <ul aria-labelledby="footer-industries">
              {NAV_INDUSTRIES.map((link) => (
                <li key={link.href}>
                  <CurrentLink href={link.href}>{link.label}</CurrentLink>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h2 id="footer-company" className={styles.footerTitle}>
              {t.company}
            </h2>
            <ul aria-labelledby="footer-company">
              {FOOTER_COMPANY.map((link) => (
                <li key={link.href}>
                  <CurrentLink href={link.href}>{link.label}</CurrentLink>
                </li>
              ))}
              {/* a way to reach us from every public page (LND-09): the phone (the help center's footer) and WhatsApp */}
              <li>
                <a href={SUPPORT.telHref} dir="ltr">
                  {SUPPORT_PHONE}
                </a>
              </li>
              <li>
                {/* as the help center's footer had it: a new tab, said to screen readers */}
                <a href={SUPPORT.whatsappHref} dir="ltr" target="_blank" rel="noopener noreferrer">
                  WhatsApp {SUPPORT_PHONE}
                  <span className="sr-only">(נפתח בחלון חדש)</span>
                </a>
              </li>
            </ul>
          </div>
          <div>
            <h2 id="footer-legal" className={styles.footerTitle}>
              {t.legal}
            </h2>
            <ul aria-labelledby="footer-legal">
              {LEGAL_DOCUMENTS.map((doc) => (
                <li key={doc.slug}>
                  <CurrentLink href={paths.legal(doc.slug)}>{doc.title}</CurrentLink>
                </li>
              ))}
              {pauseControl ? (
                <li className={styles.pauseItem}>
                  <PauseButton />
                </li>
              ) : null}
            </ul>
          </div>
        </nav>
        <p className={styles.footerBrand}>Mexuz</p>
      </div>
    </footer>
  );
}
