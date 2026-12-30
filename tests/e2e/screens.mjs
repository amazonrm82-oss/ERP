// Screenshots of the main screens with sample data, at 360px and 1280px, for the
// design pass (DSN-14: "before" and "after" of every screen). LOCAL ONLY.
//   node tests/e2e/screens.mjs <out-dir> [screen ...]
// E2E_SHOTS_VIEWPORT=1 photographs only the first screen (for the landing page, LND-02).
// The first run signs up a sample business and fills it with data (tests/e2e/sample.mjs); its
// address is kept in <out-dir>/../screens-state.json, so later runs photograph the same data.
// The comparison of these screens on every push is tests/visual/run.mjs (DSN-18).
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { chromium } from "playwright";

import { APP, createSample, refuseRemote, sampleScreens, signIn, sql } from "./sample.mjs";

refuseRemote("this script");

const [outDir, ...only] = process.argv.slice(2);
if (!outDir) throw new Error("usage: node tests/e2e/screens.mjs <out-dir> [screen ...]");
const stateFile = join(dirname(outDir), "screens-state.json");

const browser = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM_PATH || undefined });

async function newPage(width) {
  // LND-02 review: the landing page shots are taken at 2x so they stay sharp on phones and high-density laptops
  const context = await browser.newContext({ viewport: { width, height: 800 }, locale: "he-IL", deviceScaleFactor: process.env.E2E_SHOTS_VIEWPORT ? 2 : 1 });
  return context.newPage();
}

await mkdir(outDir, { recursive: true });
let state = existsSync(stateFile) ? JSON.parse(await readFile(stateFile, "utf8")) : null;
if (state) {
  const [row] = await sql("select 1 from public.organizations where id = $1", [state.orgId]);
  if (!row) state = null;
}
if (!state) {
  const page = await newPage(1280);
  state = await createSample(page);
  await page.context().close();
  await writeFile(stateFile, JSON.stringify(state));
}
// UX-05: a sample made before the tour existed gets the same mark as a new one (createSample), so no shot shows the tour
await sql("update public.profiles set guide_tour_seen_at = coalesce(guide_tour_seen_at, now()) where email = $1", [state.email]);

// LND-02 (owner 1068): the landing page shots show a business whose setup is done, without the device's notification bar
if (process.env.E2E_SHOTS_VIEWPORT) await sql("update public.organizations set setup_step = null where id = $1", [state.orgId]);
const SCREENS = await sampleScreens(state.orgId);
// issue #32 (owner 1107): the company card too, for the check of shared components on the three record cards
{
  const [row] = await sql("select id from public.companies where organization_id = $1 order by created_at, id limit 1", [state.orgId]);
  if (row) SCREENS.company = `/o/${state.orgId}/companies/${row.id}`;
}
const names = only.length ? only : Object.keys(SCREENS);
const WIDTHS = process.env.E2E_SHOTS_WIDTHS ? process.env.E2E_SHOTS_WIDTHS.split(",").map(Number) : [360, 1280];
for (const width of WIDTHS) {
  const page = await newPage(width);
  await signIn(page, state.email);
  for (const name of names) {
    const path = SCREENS[name];
    if (!path) throw new Error(`unknown screen ${name}`);
    if (name === "login") await page.context().clearCookies();
    await page.goto(`${APP}${path}`);
    await page.waitForLoadState("networkidle");
    if (process.env.E2E_SHOTS_VIEWPORT) {
      const hideChecklist = page.getByRole("button", { name: "הסתרה", exact: true });
      if (await hideChecklist.count()) {
        await hideChecklist.first().click();
        await page.waitForLoadState("networkidle");
      }
      const close = page.getByRole("button", { name: "סגירת ההודעה במכשיר הזה" });
      if (await close.count()) {
        await close.first().click();
        await page.waitForTimeout(200);
      }
    }
    await page.screenshot({ path: join(outDir, `${name}-${width}.png`), fullPage: !process.env.E2E_SHOTS_VIEWPORT, caret: "initial" });
    if (name === "login") await signIn(page, state.email);
  }
  await page.context().close();
}
await browser.close();
console.log(`screens: ${names.length} x ${WIDTHS.length} widths -> ${outDir}`);
