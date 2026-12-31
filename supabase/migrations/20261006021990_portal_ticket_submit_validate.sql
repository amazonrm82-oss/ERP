-- TKT-02 portal tickets: validates the opened_via check re-added NOT VALID in 021989
alter table public.tickets validate constraint tickets_opened_via_check;
