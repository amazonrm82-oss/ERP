-- TKT-02 (021971): the opened_via check re-added NOT VALID there is validated here, in its own transaction (RVW-136)
alter table public.tickets validate constraint tickets_opened_via_check;
