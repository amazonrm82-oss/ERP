import { adSourceNode, adSourcesSoon, hebrewList, type AdSourcesReady } from "../ad-sources";
import styles from "./landing.module.css";

// LND-20 v2 (4) "מאיפה שלא יגיע": the prototype's diagram, five sources into Mexuz and out to four people. Names and places
// are demo data. The dots run with SVG animateMotion; the page's pause button and prefers-reduced-motion stop them
// (pause-button.tsx, landing.module.css). One picture for screen readers (role img with a label).
const LABEL = "פניות מכל המקורות נכנסות ל-Mexuz ומחולקות לצוות";

// `phone` is the one-word label of the phone's picture; `shortSub` is a second line under it. The last node's lines come from the lead-ad
// platforms' readiness (1052): "בקרוב" only while their provider is not ready.
type Source = { y: number; title: string; sub: string; dur: number; begin: number; phone: string; shortSub?: string };
function sources(ads: AdSourcesReady): Source[] {
  const node = adSourceNode(ads);
  // issue 29 (1.4): what works today first, the lead-ad platforms (often "בקרוב") last, on the computer and on the phone
  const list = [
    { title: "טופס באתר", sub: "וכפתור צף", phone: "אתר" },
    { title: "קוד QR", sub: "שלט, פלייר, רכב", phone: "QR" },
    { title: "כרטיס ביקור דיגיטלי", sub: "וואטסאפ וחיוג", phone: "כרטיס" },
    { title: "דף קביעת תור", sub: "הלקוח בוחר שעה", phone: "תורים" },
    { title: "פייסבוק, Google, TikTok", sub: node.sub, phone: "פרסום", shortSub: node.phoneSub || undefined },
  ];
  return list.map((s, i) => ({ ...s, y: 50 + i * 80, dur: 2.2 + i * 0.35, begin: i * 0.5 }));
}
const PEOPLE = [
  { y: 70, name: "רונית", role: 'מכירות · ראשל"צ', dur: 2.0, begin: 1.0 },
  { y: 165, name: "יוסי", role: "מכירות · ירושלים", dur: 2.4, begin: 1.6 },
  { y: 260, name: "דנה", role: "שירות", dur: 2.8, begin: 2.2 },
  { y: 355, name: "צוות ב'", role: "לפי תור", dur: 3.2, begin: 2.8 },
];

function Wire({ d, dur, begin, r }: { d: string; dur: number; begin: number; r: number }) {
  return (
    <>
      <path className={styles.path} d={d} />
      <path className={`${styles.path} ${styles.live}`} d={d} />
      <circle className={styles.dot} r={r}>
        <animateMotion dur={`${dur}s`} repeatCount="indefinite" begin={`${begin}s`} path={d} />
      </circle>
    </>
  );
}

function Pulse({ cx, cy, r, from, to }: { cx: number; cy: number; r: number; from: number; to: number }) {
  return (
    <circle className={styles.ring} cx={cx} cy={cy} r={r}>
      <animate attributeName="r" values={`${from};${to};${from}`} dur="3s" repeatCount="indefinite" />
      <animate attributeName="stroke-opacity" values=".5;0;.5" dur="3s" repeatCount="indefinite" />
    </circle>
  );
}

function Desktop({ ads }: { ads: AdSourcesReady }) {
  const SOURCES = sources(ads);
  return (
    <svg data-landing-svg className={styles.flowDesk} viewBox="0 0 960 420" role="img" aria-label={LABEL}>
      {SOURCES.map((s) => (
        <g key={s.title}>
          <Wire d={`M710 ${s.y} C 620 ${s.y}, 660 210, 550 210`} dur={s.dur} begin={s.begin} r={5} />
          <rect className={styles.src} x={710} y={s.y - 26} width={230} height={52} rx={12} />
          <text className={styles.srct} x={925} y={s.y - 3} textAnchor="start">
            {s.title}
          </text>
          <text className={styles.srcs} x={925} y={s.y + 16} textAnchor="start">
            {s.sub}
          </text>
        </g>
      ))}
      {PEOPLE.map((p) => (
        <g key={p.name}>
          <Wire d={`M410 210 C 300 210, 340 ${p.y}, 235 ${p.y}`} dur={p.dur} begin={p.begin} r={5} />
          <rect className={styles.who} x={45} y={p.y - 26} width={190} height={52} rx={26} />
          <circle className={styles.whoDot} cx={208} cy={p.y} r={16} />
          <text className={styles.whot} x={184} y={p.y - 3} textAnchor="start">
            {p.name}
          </text>
          <text className={styles.whos} x={184} y={p.y + 15} textAnchor="start">
            {p.role}
          </text>
        </g>
      ))}
      <circle className={styles.hub} cx={480} cy={210} r={72} />
      <Pulse cx={480} cy={210} r={84} from={80} to={96} />
      <text className={styles.hubt} x={480} y={212} textAnchor="middle">
        Mexuz
      </text>
      <text className={styles.hubs} x={480} y={234} textAnchor="middle">
        חלוקה · שעון · התראה
      </text>
      <text className={styles.ok} x={300} y={400} textAnchor="middle">
        ✓ כל ליד אצל מישהו תוך דקה
      </text>
    </svg>
  );
}

/** 1053 (owner): on a phone the labels are page text in the body small size (never below 12px) with fewer words; the SVG
 * only draws the wires and the hub. Five source columns and four people columns line up with the wires' ends. */
function Phone({ ads }: { ads: AdSourcesReady }) {
  const SOURCES = sources(ads);
  const xs = [36, 108, 180, 252, 324];
  const ps = [45, 135, 225, 315];
  return (
    <div className={styles.flowPhone} role="img" aria-label={LABEL}>
      <div aria-hidden="true">
        <ul className={styles.fpTop}>
          {SOURCES.map((s) => (
            <li key={s.title}>
              <span>{s.phone}</span>
              {s.shortSub ? <small>{s.shortSub}</small> : null}
            </li>
          ))}
        </ul>
        <div className={styles.fpMid}>
          <svg data-landing-svg viewBox="0 0 360 240">
            {xs.map((x, i) => (
              <Wire key={x} d={`M${x} 0 C ${x} 70, 180 50, 180 120`} dur={2 + i * 0.3} begin={i * 0.4} r={4} />
            ))}
            {ps.map((x, i) => (
              <Wire key={x} d={`M180 120 C 180 190, ${x} 170, ${x} 240`} dur={2 + i * 0.4} begin={1 + i * 0.5} r={4} />
            ))}
            <circle className={styles.hub} cx={180} cy={120} r={62} />
            <Pulse cx={180} cy={120} r={72} from={68} to={84} />
          </svg>
          <div className={styles.fpHub}>
            <b>Mexuz</b>
            <span>חלוקה והתראה</span>
          </div>
        </div>
        <ul className={styles.fpBottom}>
          {PEOPLE.map((p) => (
            <li key={p.name}>{p.name}</li>
          ))}
        </ul>
        <p className={styles.fpOk}>✓ כל ליד אצל מישהו תוך דקה</p>
      </div>
    </div>
  );
}

/** Issue 29 (1.4): while any lead-ad platform is "בקרוב", one line under the diagram names them and leads to the contact
 * form. Nothing while every platform is ready. */
export function AdsSoonNote({ ads }: { ads: AdSourcesReady }) {
  const soon = adSourcesSoon(ads);
  if (soon.length === 0) return null;
  return (
    <p className={styles.adsSoon}>
      {hebrewList(soon)}: בקרוב.{" "}
      <a href="#contact" className={styles.adsSoonLink}>
        עדכנו אותי כשזה עולה
      </a>
    </p>
  );
}

export function FlowSection({ ads }: { ads: AdSourcesReady }) {
  return (
    <section aria-labelledby="flow-title" className={styles.flow}>
      <div className={styles.wrap}>
        <div className={styles.flowTop}>
          <span className={styles.eyebrow}>מאיפה שלא יגיע</span>
          <h2 id="flow-title" className="mt-3 text-ln-h2">
            כל פנייה נכנסת למקום אחד, ויוצאת לאדם
          </h2>
        </div>
        <div className={styles.flowbox}>
          <Desktop ads={ads} />
          <Phone ads={ads} />
        </div>
        <AdsSoonNote ads={ads} />
      </div>
    </section>
  );
}
