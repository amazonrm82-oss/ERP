-- =============================================================================
-- RVW-251 (weekly review of 27 December 2026): the tickets list and the knowledge base search the folded text
-- =============================================================================
-- Two computed fields like public.search_text of the lists (FXC-11, 020055): security invoker, no SET clause (inlined; the
-- advisor's function_search_path_mutable on them is expected), closed to anon. The app filters `search_text.like` with
-- searchNorm() through textSearchFilter() (src/lib/search.ts), so the two screens fold niqqud, quotes and final letters as
-- every other list does and no longer build an ilike filter by hand. Tickets: the subject; articles: the title and the
-- body. Both lists are capped and read one business, so no index.
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

create or replace function public.search_text(public.tickets) returns text
language sql stable
as $$
  select app.search_norm(($1).subject)
$$;

create or replace function public.search_text(public.kb_articles) returns text
language sql stable
as $$
  select app.search_norm(($1).title || ' ' || ($1).body)
$$;

revoke all on function public.search_text(public.tickets) from public, anon;
revoke all on function public.search_text(public.kb_articles) from public, anon;
grant execute on function public.search_text(public.tickets) to authenticated;
grant execute on function public.search_text(public.kb_articles) to authenticated;

notify pgrst, 'reload schema';
