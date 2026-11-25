// DSN-20: a performance budget for the public pages, so the marketing site and a customer's lead form load fast on a phone.
// LOCAL ONLY (the app and its database on this machine, as in CI's e2e job, after the browser flow).
//
//   node tests/e2e/perf-budget.mjs            measure, print a table, exit 1 when a page is over its budget
//
// Each page is loaded RUNS times in a fresh browser context (nothing cached), at a phone's size (360x780, touch) with the
// CPU slowed down CPU_SLOWDOWN times. Measured per load:
//   - LCP: Largest Contentful Paint, from the browser's own `largest-contentful-paint` entries (buffered);
//   - JS: the bytes of every script file transferred (resource timing `transferSize`, else `encodedBodySize`).
// A page's figure is the median LCP and the largest JS of its runs. Inline scripts inside the HTML (the RSC payload) are
// part of the document, not of JS; the document's own bytes are printed but not budgeted.
//
// The /f/<token> page needs a live web form: PERF_FORM_TOKEN, else the newest active web form in the local database
// (the browser flow made several). The app is E2E_APP_URL (default http://localhost:3000); the database E2E_DB_URL.
//
// Measured on a worker's machine (25 November 2026, `next start` against the local Supabase stack, these settings, two
// runs of the script; JS is gzip as served):
//   /            LCP 448-504 ms   JS 169.4 KB in 11 files
//   /features    LCP 248-308 ms   JS 164.0 KB in 11 files
//   /about       LCP 260-304 ms   JS 164.0 KB in 11 files
//   /status      LCP 192-328 ms   JS 164.0 KB in 11 files
//   /f/<token>   LCP 236-264 ms   JS 177.3 KB in 12 files
// The budgets below leave room for a slower CI runner (LCP) and for normal growth (JS); a page over them is a real
// regression to look at, not a number to raise. Raising a budget is a reviewed change with the reason next to it.
import { chromium } from "playwright";

import { APP, refuseRemote, sql } from "./sample.mjs";

refuseRemote("the performance budget");

const RUNS = 3;
const CPU_SLOWDOWN = 4;
const KB = 1024;

/** Budget per page: LCP in milliseconds, JS in bytes transferred. */
export const BUDGETS = {
  // 2.5 s is the "good" LCP line of Core Web Vitals; the landing page has the hero canvas and the product picture
  "/": { lcpMs: 2500, jsBytes: 230 * KB },
  "/features": { lcpMs: 2000, jsBytes: 220 * KB },
  "/about": { lcpMs: 2000, jsBytes: 220 * KB },
  "/status": { lcpMs: 2000, jsBytes: 220 * KB },
  // a customer's lead form: the page most visitors of a business see, often from an ad on a phone
  "/f/<token>": { lcpMs: 2000, jsBytes: 230 * KB },
};

async function formToken() {
  if (process.env.PERF_FORM_TOKEN) return process.env.PERF_FORM_TOKEN;
  const rows = await sql(
    `select f.token from public.forms f join public.organizations o on o.id = f.organization_id
      where f.kind = 'form' and f.is_active and o.status in ('active', 'trial')
      order by f.created_at desc limit 10`,
  );
  // the newest one whose page really shows a form (a form of a business with closed pages shows a notice instead)
  for (const { token } of rows) {
    const html = await (await fetch(`${APP}/f/${token}`)).text();
    if (html.includes("<form")) return token;
  }
  throw new Error("no active web form in the local database: run the browser flow first, or set PERF_FORM_TOKEN");
}

const browser = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM_PATH || undefined });

async function measureOnce(url) {
  const context = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, locale: "he-IL" });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
  const response = await page.goto(url, { waitUntil: "load" });
  if (!response || !response.ok()) throw new Error(`${url} answered ${response?.status()}`);
  await page.waitForLoadState("networkidle");
  const result = await page.evaluate(
    () =>
      new Promise((resolve) => {
        let lcp = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) lcp = Math.max(lcp, entry.renderTime || entry.loadTime || entry.startTime);
        }).observe({ type: "largest-contentful-paint", buffered: true });
        setTimeout(() => {
          const size = (entry) => entry.transferSize || entry.encodedBodySize || 0;
          const scripts = performance.getEntriesByType("resource").filter((e) => e.initiatorType === "script" || /\.m?js(\?|$)/.test(e.name));
          const nav = performance.getEntriesByType("navigation")[0];
          resolve({ lcp, js: scripts.reduce((sum, e) => sum + size(e), 0), scripts: scripts.length, doc: nav ? size(nav) : 0 });
        }, 1000);
      }),
  );
  await context.close();
  return result;
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

const token = await formToken();
const pages = { "/": "/", "/features": "/features", "/about": "/about", "/status": "/status", "/f/<token>": `/f/${token}` };
const failures = [];
const lines = [];
try {
  for (const [name, path] of Object.entries(pages)) {
    const runs = [];
    for (let i = 0; i < RUNS; i++) runs.push(await measureOnce(`${APP}${path}`));
    const lcp = Math.round(median(runs.map((r) => r.lcp)));
    const js = Math.max(...runs.map((r) => r.js));
    const budget = BUDGETS[name];
    if (!budget) throw new Error(`no budget for ${name}`);
    if (lcp === 0) failures.push(`${name}: no LCP entry was recorded`);
    if (lcp > budget.lcpMs) failures.push(`${name}: LCP ${lcp} ms > ${budget.lcpMs} ms`);
    if (js > budget.jsBytes) failures.push(`${name}: JS ${(js / KB).toFixed(1)} KB > ${(budget.jsBytes / KB).toFixed(0)} KB`);
    lines.push(
      `${name.padEnd(12)} LCP ${String(lcp).padStart(5)} ms (budget ${budget.lcpMs})   JS ${(js / KB).toFixed(1).padStart(6)} KB in ${runs[0].scripts} files (budget ${budget.jsBytes / KB})   document ${(runs[0].doc / KB).toFixed(1)} KB`,
    );
  }
} finally {
  await browser.close();
}

console.log(`DSN-20 performance budget: ${RUNS} loads per page, 360x780, CPU x${CPU_SLOWDOWN}, ${APP}`);
for (const line of lines) console.log(line);
if (failures.length) {
  for (const f of failures) console.error(`over budget: ${f}`);
  process.exit(1);
}
console.log("every public page is within its budget");
