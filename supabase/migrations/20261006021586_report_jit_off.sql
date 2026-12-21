-- RVW-191 follow-up (test stability, 21 December 2026): five security invoker money and report functions run without JIT,
-- like report_money_waiting (021144), money_allocation_state (021094) and the AI functions (021475). Under RLS their
-- estimates can pass every JIT threshold when the planner's statistics are stale (seen in the local test database after a
-- bulk fixture was analyzed and then deleted: report_goal_progress took about 21 s a call, money_customer_credit about 1 s,
-- order_money_state about 0.7 s, all JIT compilation). The hosted project has JIT off and unavailable, so production
-- behaves the same; this makes every environment agree with the project's rule (CLAUDE.md, "a large invoker report under RLS
-- carries set jit = off").
--
-- Only a setting changes: no body, signature, grant or owner. Safe to run twice. No statement starts with drop.

alter function public.report_goal_progress(uuid, text, date, uuid) set jit = off;
alter function public.money_customer_credit(uuid, uuid, uuid, uuid) set jit = off;
alter function public.money_apply_credit(uuid, uuid, bigint) set jit = off;
alter function public.order_money_state(uuid, uuid[]) set jit = off;
alter function public.customer_ledger(uuid, uuid, uuid, date, date) set jit = off;
