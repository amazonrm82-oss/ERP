// Screenshot comparison of the main screens and the design gallery at 360px and 1280px (DSN-18).
// LOCAL ONLY (it signs up a sample business on the local Supabase stack, like tests/e2e/screens.mjs).
//
//   node tests/visual/run.mjs compare   photograph, compare with tests/visual/baseline/, exit 1 on a change
//   node tests/visual/run.mjs update    photograph and replace tests/visual/baseline/ with the new shots
//   node tests/visual/run.mjs compare --dry   no browser: list the shots and what would be compared
//
// With no baseline at all, `compare` only hands over the fresh shots (exit 0): the first
// baselines must come from CI, because the runner renders differently from a laptop.
// Output (VISUAL_OUT, default tests/visual/out): actual/ every shot, diff/ red marks on what
// changed, expected/ the baseline of each changed shot, summary.md.
import { existsSync } from "node:fs";
import { appendFile, copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { comparePngBuffers, DEFAULTS, planComparison, verdict } from "./compare.mjs";
import { MASK, MASK_PATTERNS, STABLE_CSS, stabilizePage } from "./stabilize.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BASELINE = resolve(process.env.VISUAL_BASELINE ?? join(HERE, "baseline"));
const OUT = resolve(process.env.VISUAL_OUT ?? join(HERE, "out"));
export const WIDTHS = [360, 1280];

// The sample business's screens (tests/e2e/sample.mjs sampleScreens) and the design gallery.
export const SCREEN_NAMES = [
  "home", "leads", "leads-board", "lead", "deals", "deal", "tasks", "calendar", "contacts", "contact",
  "companies", "setup", "settings", "settings-business", "login", "onboarding", "design-gallery",
];

// UX-01 phone fix (owner's iPhone test, 10 November 2026): the lead side panel open as the phone's bottom sheet, at
// two phone sizes, photographed as the screen shows it (not the full page: the sheet covers the page).
export const SHEET_SHOTS = [
  { name: "lead-peek-sheet", width: 360, height: 640 },
  { name: "lead-peek-sheet", width: 390, height: 844 },
];
const sheetShotName = (shot) => `${shot.name}-${shot.width}x${shot.height}.png`;

// E2E-05 (owner, 2 December 2026): screens built after the first baselines. The two business screens and the public
// booking page are on a second sample business (seedNewScreens), so a team, a booking page or a rule never changes the
// main screens' shots; the platform screens are the staff member's. `element` photographs one card, not the page.
export const NEW_SCREENS = [
  { name: "automation-builder", as: "owner" }, // AUT-13: a rule with a wait and a branch, in the builder
  { name: "booking-settings", as: "owner" }, // CAL-15: a team booking page in the settings
  { name: "booking-public", as: "anon" }, // CAL-15: the team page the customer opens
  { name: "admin-templates", as: "staff", path: "/admin/templates" }, // ADM-06
  { name: "admin-rollout", as: "staff", path: "/admin/rollout" }, // ADM-06
  { name: "admin-health", as: "staff", path: "/admin/health" }, // TRU-05
  { name: "admin-org-health", as: "staff", element: '[aria-labelledby="health"]' }, // TRU-05: the second business's card
  { name: "admin-costs", as: "staff", path: "/admin/costs" }, // ADM-07
  // E2E-06 (owner, 2 December 2026): on a THIRD sample business (seedAccessScreens), since their two extra members would
  // change the second business's health card. `click` opens a window first; `element` then photographs only that window.
  { name: "custom-roles", as: "access" }, // PRM-03: the list of custom roles
  { name: "custom-role", as: "access" }, // PRM-03: one role's matrix
  { name: "pipeline-access", as: "access" }, // PRM-04: a sales process given to one member
  // REC-12: a lead's share window (since issue #30 the button waits in the card's "עוד פעולות", opened first)
  { name: "record-share", as: "access", menu: "עוד פעולות", click: /^שיתוף( \(\d+\))?$/, element: "dialog[open]" },
  { name: "developers", as: "anon", path: "/developers", element: "#developers-top" }, // API-06: the public developer docs (top part)
  // RVW-242 (weekly review 2026-12-27): wave 5's main screens, on a FOURTH sample business (seedWave5Screens) with the wave 5
  // plan keys on, so no older shot changes.
  { name: "expenses", as: "wave5" }, // EXP-01: the month's expenses
  { name: "projects-board", as: "wave5" }, // PRJ-01: the projects board
  { name: "project", as: "wave5" }, // PRJ-02 / PRJ-04: a project's card with its hours
  { name: "tickets", as: "wave5" }, // TKT-01: the tickets list
  { name: "ticket", as: "wave5" }, // TKT-02: one ticket
  { name: "knowledge", as: "wave5" }, // TKT-05: the knowledge base
  { name: "campaign", as: "wave5" }, // CMP-01: a campaign draft before its recipients are prepared
  { name: "consent-report", as: "wave5" }, // CNS-11: the consents and unsubscribes report
];

// Extra things hidden on one screen when masking text is not enough (CSS selectors; the place is kept).
// Add one here, with the reason, rather than raising a threshold.
const HIDE = {
  // the page's link carries its random token
  "booking-settings": ["input[readonly]"],
  // counts of every business in the database (the browser flow's included)
  "admin-health": [".mb-5.grid"],
};

// Regions removed (display: none) because their HEIGHT changes from run to run.
const DROP = {
  // the free times depend on the day and hour of the run (and on holidays in that week)
  "booking-public": ['section[aria-labelledby="booking-times"] ol', 'section[aria-labelledby="booking-times"] > p.text-md'],
  // one row per business in the database, the browser flow's included
  "admin-health": ['[aria-labelledby="health-list"]'],
  "admin-costs": ['[role="region"][aria-label="עלויות לפי ארגון"]', 'nav[aria-label="דפים"]'],
};

const mode = process.argv[2];
const dry = process.argv.includes("--dry");
if (mode !== "compare" && mode !== "update") {
  console.error("usage: node tests/visual/run.mjs compare|update [--dry]");
  process.exit(2);
}

async function pngs(dir) {
  return existsSync(dir) ? (await readdir(dir)).filter((n) => n.endsWith(".png")).sort() : [];
}

const shotNames = [
  ...SCREEN_NAMES.flatMap((s) => WIDTHS.map((w) => `${s}-${w}.png`)),
  ...SHEET_SHOTS.map(sheetShotName),
  ...NEW_SCREENS.flatMap((s) => WIDTHS.map((w) => `${s.name}-${w}.png`)),
];

if (dry) {
  const plan = planComparison(await pngs(BASELINE), shotNames);
  console.log(
    `mode: ${mode}; ${shotNames.length} shots (${SCREEN_NAMES.length + NEW_SCREENS.length} screens x ${WIDTHS.join("/")}px + ${SHEET_SHOTS.length} phone sheets)`,
  );
  console.log(`baseline: ${BASELINE}`);
  if (plan.seed) console.log("no baseline yet: compare would only hand over fresh shots");
  console.log(`compare: ${plan.pairs.length}, new: ${plan.added.length}, gone: ${plan.removed.length}`);
  console.log(`threshold: a channel moves > ${DEFAULTS.channelTolerance}/255; fail above ${(DEFAULTS.maxDiffRatio * 100).toFixed(2)}% of pixels`);
  process.exit(0);
}

const { chromium } = await import("playwright");
const { APP, createSample, createStaff, refuseRemote, sampleScreens, seedAccessScreens, seedNewScreens, seedWave5Screens, signIn } = await import("../e2e/sample.mjs");
refuseRemote("the screenshot comparison");

await rm(OUT, { recursive: true, force: true });
for (const d of ["actual", "diff", "expected"]) await mkdir(join(OUT, d), { recursive: true });

const browser = await chromium.launch({
  executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
  env: { ...process.env, LANG: process.env.LANG || "C.UTF-8" },
  // the same rendering on every run: no GPU, sRGB, no font hinting differences between runs
  args: ["--disable-gpu", "--force-color-profile=srgb", "--font-render-hinting=none", "--disable-lcd-text"],
});

async function newPage(width, height = 800) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    locale: "he-IL",
    timezoneId: "Asia/Jerusalem",
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  // The device bar on My day (GAP-01) reads Notification.permission. Headless Chromium used to start at
  // "denied" and newer builds start at "default", which shows a longer line ("off") and moves the page.
  // Pin it to the state the baselines were made with, so the shot does not depend on the browser build.
  await context.addInitScript(() => {
    if ("Notification" in window) Object.defineProperty(Notification, "permission", { get: () => "denied" });
  });
  return context.newPage();
}

async function photograph(page, name, width, { file: fileName, fullPage = true, element } = {}) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.evaluate(stabilizePage, { css: STABLE_CSS, patterns: MASK_PATTERNS, mask: MASK, hide: HIDE[name] ?? [], drop: DROP[name] ?? [] });
  // two frames: the masked text is laid out before the picture is taken
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const file = join(OUT, "actual", fileName ?? `${name}-${width}.png`);
  // caret: "initial": the caret is already hidden by STABLE_CSS, injected after hydration
  if (element) await page.locator(element).screenshot({ path: file, animations: "disabled", caret: "initial" });
  else await page.screenshot({ path: file, fullPage, animations: "disabled", caret: "initial" });
  return file;
}

// Each screen as a function that opens it on a page of the given width and photographs it,
// so a shot that differs can be taken again once (a late request, not a real change).
const takers = new Map();
const setup = await newPage(1280);
const sample = await createSample(setup);
await setup.context().close();
const staffSetup = await newPage(1280);
await createStaff(staffSetup);
const staffCookies = await staffSetup.context().cookies();
await staffSetup.context().close();
const paths = await sampleScreens(sample.orgId);
const listed = [...Object.keys(paths), "design-gallery"].sort().join(",");
if (listed !== [...SCREEN_NAMES].sort().join(",")) throw new Error(`SCREEN_NAMES is out of step with sampleScreens(): ${listed}`);

for (const width of WIDTHS) {
  const owner = await newPage(width);
  await signIn(owner, sample.email);
  const staff = await newPage(width);
  await staff.context().addCookies(staffCookies);
  for (const name of SCREEN_NAMES) {
    const take = async () => {
      if (name === "design-gallery") {
        await staff.goto(`${APP}/admin/design`);
        await staff.getByText("כל הרכיבים המשותפים").first().waitFor();
        return photograph(staff, name, width);
      }
      const path = paths[name];
      if (!path) throw new Error(`no path for screen ${name}`);
      if (name === "login") await owner.context().clearCookies();
      await owner.goto(`${APP}${path}`);
      const file = await photograph(owner, name, width);
      if (name === "login") await signIn(owner, sample.email);
      return file;
    };
    await take();
    takers.set(`${name}-${width}.png`, take);
  }
}

// the phone sheet: the leads list with the first sample lead's panel open (?peek=)
const peekLead = paths.lead.split("/").pop();
for (const shot of SHEET_SHOTS) {
  const owner = await newPage(shot.width, shot.height);
  await signIn(owner, sample.email);
  const take = async () => {
    await owner.goto(`${APP}${paths.leads}?peek=${peekLead}`);
    await owner.locator("dialog[data-side-panel][open]").waitFor();
    return photograph(owner, shot.name, shot.width, { file: sheetShotName(shot), fullPage: false });
  };
  await take();
  takers.set(sheetShotName(shot), take);
}

// E2E-05: the newer screens. The second business's owner signs in once, before any shot, so a count of sign-ins
// (TRU-05's card) is the same on the first take and on a retake.
const second = await newPage(1280);
const secondSample = await createSample(second);
await second.context().close();
const newPaths = await seedNewScreens(secondSample.orgId, secondSample.email);
newPaths["admin-org-health"] = `/admin/orgs/${secondSample.orgId}`;
const secondSetup = await newPage(1280);
await signIn(secondSetup, secondSample.email);
const secondCookies = await secondSetup.context().cookies();
await secondSetup.context().close();
// E2E-06: the third business, for the access screens
const third = await newPage(1280);
const thirdSample = await createSample(third);
await third.context().close();
Object.assign(newPaths, await seedAccessScreens(thirdSample.orgId));
const thirdSetup = await newPage(1280);
await signIn(thirdSetup, thirdSample.email);
const thirdCookies = await thirdSetup.context().cookies();
await thirdSetup.context().close();
// RVW-242: the fourth business, for wave 5's screens
const fourth = await newPage(1280);
const fourthSample = await createSample(fourth);
await fourth.context().close();
Object.assign(newPaths, await seedWave5Screens(fourthSample.orgId, fourthSample.email));
const fourthSetup = await newPage(1280);
await signIn(fourthSetup, fourthSample.email);
const fourthCookies = await fourthSetup.context().cookies();
await fourthSetup.context().close();
for (const width of WIDTHS) {
  const pages = { owner: await newPage(width), staff: await newPage(width), anon: await newPage(width), access: await newPage(width), wave5: await newPage(width) };
  await pages.owner.context().addCookies(secondCookies);
  await pages.staff.context().addCookies(staffCookies);
  await pages.access.context().addCookies(thirdCookies);
  await pages.wave5.context().addCookies(fourthCookies);
  for (const screen of NEW_SCREENS) {
    const page = pages[screen.as];
    const path = screen.path ?? newPaths[screen.name];
    if (!path) throw new Error(`no path for screen ${screen.name}`);
    const take = async () => {
      await page.goto(`${APP}${path}`);
      if (screen.menu) await page.getByRole("button", { name: screen.menu, exact: true }).click();
      if (screen.click) await page.getByRole("button", { name: screen.click }).click();
      if (screen.element) await page.locator(screen.element).waitFor();
      return photograph(page, screen.name, width, { element: screen.element });
    };
    await take();
    takers.set(`${screen.name}-${width}.png`, take);
  }
}

const summary = [];
let exitCode = 0;
if (mode === "update") {
  await mkdir(BASELINE, { recursive: true });
  const plan = planComparison(await pngs(BASELINE), shotNames);
  for (const gone of plan.removed) await rm(join(BASELINE, gone));
  for (const name of shotNames) await copyFile(join(OUT, "actual", name), join(BASELINE, name));
  summary.push(`## Screenshots: baselines refreshed`, "", `${shotNames.length} shots written to \`${BASELINE}\` and \`${join(OUT, "actual")}\`.`);
  if (plan.removed.length) summary.push("", `Removed: ${plan.removed.join(", ")}`);
} else {
  const plan = planComparison(await pngs(BASELINE), shotNames);
  if (plan.seed) {
    summary.push(
      "## Screenshots: no baseline yet",
      "",
      `Nothing was compared. The ${shotNames.length} fresh shots are in the artifact (\`actual/\`):`,
      "copy them into `tests/visual/baseline/` and commit (tests/visual/README.md).",
    );
    console.log(`::warning::no screenshot baseline in tests/visual/baseline: nothing compared; fresh shots handed over`);
  } else {
    const results = [];
    for (const name of plan.pairs) {
      const expected = await readFile(join(BASELINE, name));
      let result = comparePngBuffers(expected, await readFile(join(OUT, "actual", name)));
      if (!result.ok) {
        // once more: a late font, image or request is not a change in appearance
        await takers.get(name)();
        result = comparePngBuffers(expected, await readFile(join(OUT, "actual", name)));
      }
      results.push({ name, ...result });
      if (!result.ok) {
        if (result.diffPng) await writeFile(join(OUT, "diff", name), result.diffPng);
        await copyFile(join(BASELINE, name), join(OUT, "expected", name));
      }
    }
    const { ok, failed } = verdict(plan, results);
    summary.push(`## Screenshots: ${ok ? "no change" : `${failed.length} changed`}`, "");
    summary.push("| shot | differing pixels | size |", "| --- | --- | --- |");
    for (const r of results) {
      const size = r.sizeMismatch ? `${r.baselineSize} -> ${r.actualSize}` : r.actualSize;
      summary.push(`| ${r.ok ? "" : "**"}${r.name}${r.ok ? "" : "**"} | ${(r.ratio * 100).toFixed(3)}% (${r.diffPixels}) | ${size} |`);
    }
    for (const n of plan.added) {
      summary.push(`| ${n} | new, no baseline | |`);
      console.log(`::warning::${n} has no baseline yet; refresh the baselines (tests/visual/README.md)`);
    }
    for (const n of plan.removed) console.log(`::warning::baseline ${n} has no screen any more; refresh the baselines`);
    if (!ok) {
      exitCode = 1;
      summary.push(
        "",
        "An unexpected change in appearance. The artifact holds `actual/`, `expected/` and `diff/` (red = changed).",
        "If the change is intended, refresh the baselines (tests/visual/README.md).",
      );
      for (const r of failed) {
        const why = r.sizeMismatch ? `size ${r.baselineSize} -> ${r.actualSize}` : `${(r.ratio * 100).toFixed(3)}% of pixels`;
        console.log(`::error::screenshot ${r.name} changed: ${why}`);
      }
    }
  }
}

await browser.close();
const text = summary.join("\n") + "\n";
await writeFile(join(OUT, "summary.md"), text);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, text);
console.log(text);
process.exitCode = exitCode;
