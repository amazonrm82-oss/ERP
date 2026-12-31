// RVW-242 (weekly review 2026-12-27): wave 5's new screens in a real browser, against a LOCAL stack only.
//
// Part of the browser flow (tests/e2e/main-flow.mjs calls runWave5Flow near its end), and runnable alone while the local
// stack and the app run (`npm run stack:start`, the app on port 3000):
//   node tests/e2e/wave5.mjs
//
// One new sample business (tests/e2e/sample.mjs createSample) gets the wave 5 plan keys through its own overrides (they are
// off in every plan, owner question 902), and the modules that are off by default switched on. Each screen is opened as its
// owner, its key Hebrew text checked and one main action done through the screen; no new browser error may appear.
import { fileURLToPath } from "node:url";

import { APP, asUser, businessDay, createSample, enableWave5, refuseRemote, sql } from "./sample.mjs";

// network noise (an aborted prefetch, a missing icon) is not a broken screen; anything else on the console is
const IGNORED_ERRORS = [/Failed to load resource/];

/**
 * @param {object} deps
 * @param {(width: number) => Promise<import("playwright").Page>} deps.newPage a page whose console and page errors go to `errors`
 * @param {string[]} deps.errors the flow's shared list of browser errors
 * @param {(name: string) => void} deps.step prints a step's name
 */
export async function runWave5Flow({ newPage, errors, step }) {
  refuseRemote("the wave 5 browser flow");
  let seen = errors.length;
  // every screen ends with this: a browser error since the last check fails the flow
  const noNewErrors = (where) => {
    const fresh = errors.slice(seen).filter((e) => !IGNORED_ERRORS.some((re) => re.test(e)));
    seen = errors.length;
    if (fresh.length) throw new Error(`${where}: ${fresh.length} browser error(s): ${fresh[0].slice(0, 300)}`);
  };
  const visible = (page, text) => page.getByText(text, { exact: false }).filter({ visible: true }).first();
  const expectText = (page, text) => visible(page, text).waitFor({ timeout: 15000 });
  const heading = (page, name) => page.getByRole("heading", { name, exact: true }).first().waitFor({ timeout: 15000 });
  // polls the local database until `check` holds (a save through a server action lands a moment later)
  const eventually = async (what, check) => {
    for (let i = 0; i < 40; i++) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`${what}: not saved`);
  };

  step("wave 5: a sample business with the wave 5 plan keys on (RVW-242)");
  const setup = await newPage(1280);
  const { email, orgId } = await createSample(setup);
  await enableWave5(orgId);
  const org = `${APP}/o/${orgId}`;
  const [{ id: me }] = await sql("select id from auth.users where email = $1", [email]);
  const one = async (text, params) => (await sql(text, params))[0];
  const contact = await one("select id, company_id from public.contacts where organization_id = $1 and first_name = 'רחל'", [orgId]);
  const deal = await one(
    "select d.id, d.stage_id, s.name as stage from public.deals d join public.stages s on s.id = d.stage_id where d.organization_id = $1 and d.name = 'שיפוץ מטבח, דהן'",
    [orgId],
  );
  // the owner's hours every day, so a booking page may be switched on whatever the day of the run
  const hours = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [{ start: "08:00", end: "20:00" }]]));
  await sql("update public.profiles set working_hours = $2 where id = $1", [me, JSON.stringify(hours)]);
  // what the screens need and the flow does not make through them: a product, a numbered order with a line, a draft quote,
  // a web form, a company under the contact's company, a static segment and a marketing email template; all as the owner
  const seeded = await asUser(me, async (q) => {
    const [{ id: product }] = await q("insert into public.products (organization_id, name, price_agorot) values ($1, 'מנוי שירות שנתי', 120000) returning id", [orgId]);
    await q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [orgId]);
    const [{ id: order }] = await q("insert into public.orders (organization_id, deal_id, contact_id) values ($1, $2, $3) returning id", [orgId, deal.id, contact.id]);
    await q("insert into public.order_lines (organization_id, order_id, name, unit_price_agorot, quantity) values ($1, $2, 'ארון מטבח', 250000, 2)", [orgId, order]);
    await q("select public.order_confirm($1, $2)", [orgId, order]);
    const [{ id: quote }] = await q("insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה למטבח', $2) returning id", [orgId, deal.id]);
    await q("insert into public.forms (organization_id, name) values ($1, 'טופס חבר מביא חבר')", [orgId]);
    await q("insert into public.companies (organization_id, name, parent_company_id, owner_id) values ($1, 'דהן ייזום, סניף צפון', $2, $3)", [orgId, contact.company_id, me]);
    const [{ id: segment }] = await q("insert into public.segments (organization_id, object_type, kind, name) values ($1, 'lead', 'static', 'קהל חורף') returning id", [orgId]);
    for (const { id: lead } of await q("select id from public.leads where organization_id = $1 and email is not null", [orgId])) {
      await q("insert into public.segment_members (organization_id, segment_id, lead_id) values ($1, $2, $3)", [orgId, segment, lead]);
    }
    await q(
      "insert into public.message_templates (organization_id, name, channel, message_type, subject, body) values ($1, 'מבצע חורף', 'email', 'marketing', 'מבצע חורף', 'פרסומת: שלום {שם פרטי}')",
      [orgId],
    );
    return { product, order, quote };
  });
  await setup.context().close();

  const page = await newPage(1280);
  // the business was made by createSample through its own page; this one signs in fresh
  await page.goto(`${APP}/login`);
  await page.getByLabel("אימייל").fill(email);
  await page.getByLabel("סיסמה").fill("Test-pass-12345");
  await page.getByRole("button", { name: "כניסה", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15000 });
  seen = errors.length;

  step("wave 5: expenses, a new expense, and deal profitability (EXP-01, EXP-02)");
  await page.goto(`${org}/expenses`);
  await heading(page, "הוצאות");
  await expectText(page, "סיכום החודש");
  await page.getByRole("button", { name: "הוצאה חדשה" }).click();
  const expenseDialog = page.locator("dialog[open]");
  await expenseDialog.getByLabel("סכום ששולם (₪)").fill("118");
  await expenseDialog.getByLabel("שם הספק").fill("חומרי בניין לוי");
  await expenseDialog.getByRole("button", { name: "שמירה" }).click();
  await expectText(page, "חומרי בניין לוי");
  await eventually("the expense", async () => (await one("select count(*)::int as n from public.expenses where organization_id = $1", [orgId])).n === 1);
  await page.getByRole("link", { name: "רווחיות עסקאות" }).click();
  await heading(page, "רווחיות עסקאות");
  noNewErrors("expenses");

  step("wave 5: a coupon is added in the settings (DSC-03)");
  await page.goto(`${org}/settings/coupons`);
  await expectText(page, "קופונים וקודי הנחה");
  await page.getByRole("button", { name: "קופון חדש" }).click();
  const couponDialog = page.locator("dialog[open]");
  await couponDialog.getByLabel(/^קוד\s*\*?$/).fill("WINTER10");
  await couponDialog.getByLabel(/^שם\s*\*?$/).fill("הנחת חורף");
  await couponDialog.getByLabel("אחוז הנחה").fill("10");
  await couponDialog.getByRole("button", { name: "שמירה" }).click();
  await expectText(page, "WINTER10");
  noNewErrors("coupons");

  step("wave 5: a stage checklist item and a call script, then both on the deal card with its forecast category (PLB-01, PLB-02, GOL-05)");
  await page.goto(`${org}/settings/stage-checklists`);
  await expectText(page, "רשימות תיוג לשלבים");
  const itemForm = page.getByRole("form", { name: `פריט חדש בשלב ${deal.stage}` });
  await itemForm.getByLabel("מה צריך לקרות").fill("לשלוח סקיצה ללקוח");
  await itemForm.getByRole("button", { name: "הוספה" }).click();
  await expectText(page, "לשלוח סקיצה ללקוח");
  await page.goto(`${org}/settings/call-scripts`);
  await expectText(page, "תסריטי שיחה");
  await page.getByLabel(/^כותרת\s*\*?$/).fill("המחיר גבוה מהמתחרים");
  await page.getByLabel("הנוסח").fill("מבינים. בואו נעבור יחד על מה שנכלל במחיר.");
  await page.getByRole("button", { name: "הוספה" }).click();
  await expectText(page, "המחיר גבוה מהמתחרים");
  await page.goto(`${org}/deals/${deal.id}`);
  await expectText(page, "לפני שעוברים שלב");
  await page.getByRole("checkbox", { name: /לשלוח סקיצה ללקוח/ }).check();
  await eventually("the ticked checklist item", async () => (await one("select count(*)::int as n from public.deal_stage_checks where deal_id = $1", [deal.id])).n === 1);
  const scripts = page.locator('[aria-labelledby="deal-scripts-title"]');
  await scripts.getByText("המחיר גבוה מהמתחרים").first().click();
  await scripts.getByText("מה שנכלל במחיר").waitFor();
  // issue #32 1.4: the forecast section starts collapsed while no category is set; its title opens it
  await page.getByRole("button", { name: "תחזית", exact: true }).click();
  await page.getByLabel("קטגוריית תחזית").selectOption("commit");
  await eventually("the forecast category", async () => (await one("select forecast_category as c from public.deals where id = $1", [deal.id])).c === "commit");
  await page.goto(`${org}/reports/leaderboard`);
  await heading(page, "לוח תוצאות");
  noNewErrors("stage checklists, call scripts, forecast categories");

  step("wave 5: a special price, an NPS score, a referral link and a customer portal link on the contact card (PL-04, RET-03, RET-04, PTL-02)");
  await page.goto(`${org}/settings/nps`);
  await expectText(page, "הגדרות הסקר");
  await page.getByLabel("תזכורת חודשית לבעלים ולמנהלי המערכת").check();
  await page.getByRole("button", { name: "שמירה" }).click();
  await expectText(page, "ההגדרות נשמרו.");
  await page.goto(`${org}/contacts/${contact.id}`);
  const prices = page.locator(`[aria-labelledby="special-prices-${contact.id}"]`);
  await prices.getByRole("button", { name: "מחיר מיוחד" }).click();
  const priceDialog = page.locator("dialog[open]");
  await priceDialog.getByRole("combobox", { name: /מוצר/ }).fill("מנוי");
  await priceDialog.getByRole("option", { name: /מנוי שירות שנתי/ }).click();
  await priceDialog.getByLabel("מחיר (₪)").fill("990");
  await priceDialog.getByRole("button", { name: "שמירה" }).click();
  await prices.getByText("מנוי שירות שנתי").waitFor({ timeout: 15000 });
  const nps = page.locator('[aria-labelledby="nps-card-title"]');
  await nps.getByLabel("ציון שהלקוח נתן היום").selectOption("9");
  await nps.getByRole("button", { name: "רישום ציון" }).click();
  await nps.getByText("הציון נשמר.").waitFor({ timeout: 15000 });
  const referral = page.locator('[aria-labelledby="referral-card-title"]');
  await referral.getByRole("button", { name: "יצירת קישור הפניה" }).click();
  await referral.getByRole("button", { name: "העתקת הקישור" }).waitFor({ timeout: 15000 });
  const portal = page.locator(`[aria-labelledby="portal-${contact.id}"]`);
  await portal.getByRole("button", { name: "יצירת קישור לאזור אישי" }).click();
  const portalUrl = await portal.getByLabel("הקישור לאזור האישי").inputValue({ timeout: 15000 });
  if (!/\/f\/portal\/[^/]+$/.test(portalUrl)) throw new Error(`unexpected portal link: ${portalUrl}`);
  noNewErrors("contact card");
  await page.goto(`${org}/reports/nps`);
  await expectText(page, "לפי חודש");
  noNewErrors("NPS report");

  step("wave 5: the customer opens the portal link signed out (PTL-03)");
  const visitor = await newPage(360);
  await visitor.goto(new URL(new URL(portalUrl).pathname, APP).href);
  await visitor.getByText(/אין כרגע משהו שמחכה לכם|הצעות מחיר|מסמכים|תשלומים|הזמנות|הזמנה מס/).first().waitFor({ timeout: 15000 });
  if (await visible(visitor, "הקישור אינו זמין").count()) throw new Error("the portal link answers not found");
  noNewErrors("public portal");
  await visitor.context().close();

  step("wave 5: the group balance card on a company with a branch (BAL-05)");
  await page.goto(`${org}/companies/${contact.company_id}`);
  await expectText(page, "יתרה מאוחדת לקבוצה");
  await expectText(page, "יתרת חוב פתוחה");
  noNewErrors("group balance");

  step("wave 5: alternatives on a draft quote (QUO-21)");
  await page.goto(`${org}/quotes/${seeded.quote}`);
  const alternatives = page.locator('[aria-labelledby="quote-alternatives-title"]');
  await alternatives.getByRole("button", { name: "הצעה בחלופות" }).click();
  await alternatives.getByLabel("חלופה 1").fill("חבילה בסיסית");
  await alternatives.getByLabel("חלופה 2").fill("חבילה מורחבת");
  await alternatives.getByRole("button", { name: "שמירה" }).click();
  await alternatives.getByText("חבילה מורחבת").waitFor({ timeout: 15000 });
  await alternatives.getByText("אין עדיין שורות").first().waitFor();
  noNewErrors("quote alternatives");

  step("wave 5: a delivery on a numbered order, and its delivery note (ORD-07)");
  await page.goto(`${org}/orders/${seeded.order}`);
  const deliveries = page.locator('[aria-labelledby="order-deliveries-title"]');
  await deliveries.getByText("אין עדיין משלוחים בהזמנה.").waitFor({ timeout: 15000 });
  await deliveries.getByRole("button", { name: "משלוח חדש" }).click();
  await deliveries.getByLabel("חברת משלוחים").fill("דואר ישראל");
  await deliveries.getByRole("button", { name: "הוספת המשלוח" }).click();
  await deliveries.getByRole("link", { name: "תעודת המשלוח" }).click();
  await page.waitForURL(/\/deliveries\/[0-9a-f-]{36}$/);
  await expectText(page, "תעודת משלוח");
  await expectText(page, "ארון מטבח");
  noNewErrors("order deliveries");

  step("wave 5: a commission plan, given to the owner; the month's statements and the owner's statement (CMS-01, CMS-04)");
  await page.goto(`${org}/settings/commissions`);
  const newPlan = page.locator('[aria-labelledby="cms-new"]');
  await newPlan.getByLabel("שם התוכנית").fill("עמלת מכירות");
  await newPlan.getByLabel(/^אחוז\s*\*?$/).fill("5");
  await newPlan.getByRole("button", { name: "הוספת התוכנית" }).click();
  await expectText(page, "התוכנית נוספה.");
  const members = page.locator('[aria-labelledby="cms-members"]');
  await members.getByLabel("רונית לוי").selectOption({ label: "עמלת מכירות" });
  await members.getByRole("button", { name: "שמירה" }).first().click();
  await members.getByText("נשמר.").waitFor({ timeout: 15000 });
  await page.goto(`${org}/commissions?month=${businessDay(0).slice(0, 7)}`);
  await heading(page, "עמלות");
  await page.locator("table").getByRole("link", { name: "רונית לוי" }).click();
  await heading(page, "עמלות רונית לוי");
  noNewErrors("commissions");

  step("wave 5: a project is opened, shows on the board, and takes hours (PRJ-01, PRJ-02, PRJ-04)");
  await page.goto(`${org}/projects/new`);
  await page.getByLabel("שם הפרויקט").fill("התקנת מטבח, דהן");
  await page.getByRole("button", { name: "פתיחת פרויקט" }).click();
  await page.waitForURL(/\/projects\/[0-9a-f-]{36}$/);
  await heading(page, "התקנת מטבח, דהן");
  const time = page.locator('[aria-labelledby="project-time"]');
  await time.getByLabel("משך (שעות:דקות)").fill("1:30");
  await time.getByRole("button", { name: "רישום שעות" }).click();
  await time.getByText("השעות נשמרו.").waitFor({ timeout: 15000 });
  await page.goto(`${org}/projects`);
  await heading(page, "פרויקטים");
  await expectText(page, "התקנת מטבח, דהן");
  await page.goto(`${org}/time`);
  await heading(page, "השעות שלי");
  await expectText(page, "הרישומים שלי");
  noNewErrors("projects");

  step("wave 5: a ticket is opened from the tickets list; an article in the knowledge base (TKT-01, TKT-02, TKT-05)");
  await page.goto(`${org}/tickets`);
  await heading(page, "פניות שירות");
  await page.goto(`${org}/tickets/new`);
  await page.getByLabel("נושא").fill("הארון במטבח לא נסגר");
  await page.getByRole("button", { name: "פתיחת פנייה" }).click();
  await page.waitForURL(/\/tickets\/[0-9a-f-]{36}$/);
  await expectText(page, "הארון במטבח לא נסגר");
  await expectText(page, "פרטי הפנייה");
  await page.goto(`${org}/knowledge`);
  await heading(page, "מאגר ידע");
  await page.getByRole("link", { name: "מאמר חדש" }).click();
  await page.getByLabel(/^כותרת\s*\*?$/).fill("איך מתאמים ביקור טכנאי");
  await page.getByLabel("תוכן").fill("לבדוק את היומן, לאשר מול הלקוח ולשלוח תזכורת.");
  await page.getByRole("button", { name: "שמירת המאמר" }).click();
  await page.waitForURL(/\/knowledge\/[0-9a-f-]{36}$/);
  await expectText(page, "איך מתאמים ביקור טכנאי");
  noNewErrors("tickets and knowledge base");

  step("wave 5: a campaign draft, then its recipients prepared and estimated (CMP-01)");
  await page.goto(`${org}/campaigns`);
  await heading(page, "קמפיינים");
  const newCampaign = page.locator('[aria-labelledby="campaign-new"]');
  await newCampaign.getByLabel("שם הקמפיין").fill("מבצע חורף ללקוחות");
  await newCampaign.getByLabel("סגמנט").selectOption({ label: "קהל חורף (לידים)" });
  await newCampaign.getByLabel("תבנית").selectOption({ label: "מבצע חורף" });
  await newCampaign.getByRole("button", { name: "שמירה כטיוטה" }).click();
  await newCampaign.getByRole("link", { name: "פתיחת הקמפיין" }).click();
  await page.waitForURL(/\/campaigns\/[0-9a-f-]{36}$/);
  await expectText(page, "עוד לא הוכנה רשימת נמענים");
  await page.getByRole("button", { name: "הכנת נמענים והערכה" }).click();
  await expectText(page, "נמענים יקבלו את ההודעה");
  noNewErrors("campaigns");

  step("wave 5: the consents report changes its period (CNS-11)");
  await page.goto(`${org}/settings/privacy/consents`);
  await expectText(page, "בתקופה");
  await page.getByRole("link", { name: "90 ימים" }).click();
  await page.waitForURL(/days=90/);
  await expectText(page, "בתקופה");
  noNewErrors("consent report");

  step("wave 5: booking settings show the waitlist and the deposit; a page with a waitlist is made (CAL-16)");
  await page.goto(`${org}/settings/booking`);
  await page.getByRole("button", { name: "דף קביעת תור חדש" }).click();
  const bookingDialog = page.locator("dialog[open]");
  await bookingDialog.getByLabel("מקדמה בש״ח (לא חובה)").waitFor();
  await bookingDialog.getByLabel("כותרת הדף").fill("פגישת ייעוץ במטבח");
  await bookingDialog.getByLabel("סוג הפגישה").selectOption({ index: 1 });
  await bookingDialog.getByLabel("רשימת המתנה").check();
  await bookingDialog.getByRole("button", { name: "יצירת הדף" }).click();
  await expectText(page, "פגישת ייעוץ במטבח");
  await eventually("the waitlist switch", async () => (await one("select count(*)::int as n from public.booking_pages where organization_id = $1 and waitlist_enabled", [orgId])).n === 1);
  await page.reload();
  await page.locator('[aria-labelledby="booking-waitlist-title"]').getByText("אין כרגע ממתינים.").waitFor({ timeout: 15000 });
  noNewErrors("booking waitlist and deposits");

  step("wave 5: the cancellation policy is switched on (PKG-04)");
  await page.goto(`${org}/settings/cancellation-policy`);
  await expectText(page, "איך זה עובד");
  await page.getByLabel("המדיניות פועלת").check();
  await page.getByRole("button", { name: "שמירה" }).click();
  await expectText(page, "המדיניות נשמרה.");
  noNewErrors("cancellation policy");

  step("wave 5: a class is made for tomorrow and a contact joins it (PKG-05)");
  await page.goto(`${org}/calendar/classes`);
  await heading(page, "שיעורים וסשנים קבוצתיים");
  await page.getByLabel("שם השיעור").fill("סדנת עיצוב מטבח");
  await page.getByLabel(/^תאריך\s*\*?$/).fill(businessDay(1));
  await page.getByRole("button", { name: "יצירת השיעור" }).click();
  await expectText(page, "השיעור נוצר.");
  await page.getByRole("link", { name: "סדנת עיצוב מטבח" }).click();
  await page.waitForURL(/\/calendar\/classes\/[0-9a-f-]{36}$/);
  await heading(page, "סדנת עיצוב מטבח");
  await page.getByRole("combobox", { name: /איש קשר/ }).fill("רחל");
  await page.getByRole("option", { name: /רחל דהן/ }).click();
  await page.getByRole("button", { name: "הוספה לשיעור" }).click();
  await expectText(page, "איש הקשר נרשם לשיעור.");
  noNewErrors("classes");

  step("wave 5: an owner of two businesses sees both on one screen (CHN-06)");
  await asUser(me, (q) => q("select public.create_organization($1)", ["לוי שיפוצים, סניף דרום"]));
  await page.goto(`${APP}/app`);
  await page.getByRole("link", { name: /כל העסקים שלי במסך אחד/ }).click();
  await page.waitForURL(/\/app\/overview$/);
  await heading(page, "כל העסקים שלי");
  await expectText(page, "לוי שיפוצים ובנייה");
  await expectText(page, "לוי שיפוצים, סניף דרום");
  noNewErrors("businesses overview");
  await page.context().close();
  console.log("wave 5 screens: ok");
}

// alone: `node tests/e2e/wave5.mjs` (the local stack and the app must run)
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    env: { ...process.env, LANG: process.env.LANG || "C.UTF-8" },
  });
  const errors = [];
  const newPage = async (width) => {
    const context = await browser.newContext({ viewport: { width, height: 800 }, locale: "he-IL" });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text()}`));
    return page;
  };
  try {
    await runWave5Flow({ newPage, errors, step: (name) => console.log(`\n== ${name}`) });
    console.log("\nWAVE 5 OK");
  } catch (error) {
    console.log("\nWAVE 5 FAILED:", error.message);
    process.exitCode = 1;
    const pages = browser.contexts().flatMap((c) => c.pages());
    const last = pages[pages.length - 1];
    if (last) console.log("url:", last.url(), "\n", (await last.locator("main, body").first().innerText()).slice(0, 800));
  } finally {
    await browser.close();
  }
}
