import { asAdmin } from "./helpers";

/**
 * RVW-191 ז: brings the planner's statistics back in line with the tables as they are now.
 *
 * Files run one after another on one database, and each ends by deleting every organization (closePool). A file that
 * analyzed a bulk fixture (tests 257, 260, 296, 347, 371, 424, 425, 433, ... analyze tens of thousands of rows) leaves
 * statistics that still describe those rows after they are gone, until autovacuum gets to the tables. A following file
 * that calls a large invoker function without `set jit = off` then gets an estimate above the JIT thresholds, and the
 * local and CI servers (both have JIT) spend seconds compiling a plan for a handful of rows: with autovacuum held off,
 * `report_goal_progress` took about 21 s a call and `money_customer_credit` about 1 s, so test 289's goal tests timed out
 * and test 238 ran close to its limit. Whether autovacuum had caught up depended on the order and pace of the files,
 * which is why those tests failed only sometimes. A file that leans on such a function calls this first, so its plans
 * are made for the rows it really has. (The hosted project has JIT off and unavailable; see the report of RVW-191 for
 * the functions themselves.)
 */
export async function freshPlannerStats(): Promise<void> {
  await asAdmin(async (q) => {
    await q("analyze");
  });
}
