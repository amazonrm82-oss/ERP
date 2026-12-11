-- =============================================================================
-- public.money_allocation_candidates without JIT
-- =============================================================================
-- The allocation window's candidates (PAY-02) are read under the caller's RLS by an invoker function. With analyzed
-- tables (test 257 analyzes its bulk fixture) the planner's estimate passes the JIT thresholds, and on a server that
-- has JIT one call took 18 seconds to compile (measured on the local test database, PostgreSQL 16; CI's PostgreSQL 17
-- timed test 249 out at 30 seconds). The same rule as 021094 (money_allocation_state) and 021144 (report_money_waiting):
-- a large invoker read under RLS carries `set jit = off`. The hosted project has JIT off and unavailable, so this
-- changes nothing there but the stored setting. Body, signature, security mode and grants are unchanged. Safe to run
-- twice.

alter function public.money_allocation_candidates(uuid, uuid, uuid) set jit = off;
