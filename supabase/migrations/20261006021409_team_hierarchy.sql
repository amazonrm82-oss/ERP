-- =============================================================================
-- Team hierarchy: parent team guard (PRM-05, wave 4)
-- =============================================================================
-- teams.parent_team_id exists since 0001 (composite foreign key to a team of the
-- same organization, on delete set null; check teams_not_own_parent). Every
-- access rule that follows it (app.manages_team, app.user_can_read_record, the
-- goal, mention, deputy and notice walks) stops after 10 levels. Until PRM-05 no
-- screen set it; now owners and admins pick a parent team ("צוות אב") on the
-- teams screen.
--
-- One trigger, teams_parent_tree, the pattern of companies_parent_tree (CON-07):
-- security definer, so the walk sees the whole tree; every writer. A constraint
-- trigger, AFTER ... DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW, so a
-- multi-row update is judged by the tree it leaves (the row's parent is read
-- back from the table). When the parent is set or changed it refuses
--   - a cycle: a team may not sit under itself or under one of its own
--     sub-teams (hint team:parent_cycle; a team as its own direct parent is
--     already refused by teams_not_own_parent, 23514). The cycle is looked for
--     first, up to 64 steps, so a long loop in old data is called a cycle, not
--     a depth problem;
--   - a tree deeper than 5 levels: the levels above the team plus the levels of
--     its own subtree may not pass 5 (hint team:parent_depth). 5 is our choice
--     (the spec gives no number); it stays well inside the 10 levels the access
--     walks follow, so a manager always sees the whole subtree. Mirrored by
--     TEAM_MAX_DEPTH in src/features/settings/team-tree.ts.
--
-- Concurrency. The trigger first takes a per-organization advisory lock, so two
-- writes that would together close a cycle are judged one after the other. Under
-- READ COMMITTED (PostgREST, every app path) each statement of the walk reads a
-- fresh snapshot after the lock, so the second write sees the first one's row.
-- Under REPEATABLE READ or SERIALIZABLE the walk would read the transaction's
-- older snapshot, so there every ancestor is read FOR SHARE: a row another
-- transaction changed after the snapshot then fails with 40001 (retry), instead
-- of two cycles-in-halves both committing (review of 30 November 2026). FOR KEY
-- SHARE is not enough: it does not conflict with a no-key update of the parent
-- column. Under READ COMMITTED the walk takes no row locks, so it never meets a
-- second writer's row lock while that writer waits for the advisory lock.
-- Accepted (low): under REPEATABLE READ two concurrent writes that each deepen
-- the tree (one adds a sub-team, the other moves the team lower) may together
-- pass 5 levels; a new row cannot be locked before it is seen. It never forms a
-- cycle, and the access walks follow 10 levels.
--
-- Outsider guard: only owners and admins write teams (teams_insert/update
-- policies), and they read every team of the business, so a refusal tells them
-- nothing they cannot see. A session that is not a member of the business never
-- reaches here (RLS refuses the write first); should one ever arrive through a
-- definer path, it gets a plain 42501 before anything about the tree is read.
--
-- Nothing acts when the parent is unchanged or cleared, so deleting a parent
-- team (on delete set null) and renames are untouched. Existing rows are not
-- judged again. No grants or policies change. Every statement is safe to run
-- twice. No drops, no row removal.

create or replace function app.teams_parent_tree() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_max   constant int := 5;
  v_steps constant int := 64;
  v_lock  boolean := current_setting('transaction_isolation') <> 'read committed';
  v_cur   uuid;
  v_seen  uuid[];
  v_up    int := 0;
  v_down  int;
begin
  if new.parent_team_id is null then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.parent_team_id is not distinct from old.parent_team_id then
    return null;
  end if;
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    raise exception 'not permitted' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('team_tree:' || new.organization_id::text, 0));

  -- the row as the statement left it
  select t.parent_team_id into v_cur
    from public.teams t
   where t.organization_id = new.organization_id and t.id = new.id;
  if v_cur is null then
    return null;
  end if;

  -- the parent and its ancestors; meeting the team itself, or any team twice, is a cycle.
  -- Walked to the top (at most 64 steps) before the depth is judged.
  v_seen := array[new.id];
  while v_cur is not null loop
    if v_cur = any (v_seen) then
      raise exception 'team hierarchy would form a cycle' using errcode = 'P0001', hint = 'team:parent_cycle';
    end if;
    v_seen := v_seen || v_cur;
    v_up := v_up + 1;
    if v_up > v_steps then
      raise exception 'team hierarchy deeper than % levels', v_max using errcode = 'P0001', hint = 'team:parent_depth';
    end if;
    if v_lock then
      select t.parent_team_id into v_cur
        from public.teams t
       where t.organization_id = new.organization_id and t.id = v_cur
         for share;
    else
      select t.parent_team_id into v_cur
        from public.teams t
       where t.organization_id = new.organization_id and t.id = v_cur;
    end if;
  end loop;

  if v_up >= v_max then
    raise exception 'team hierarchy deeper than % levels', v_max using errcode = 'P0001', hint = 'team:parent_depth';
  end if;

  -- the levels of the team's own subtree (1 = no sub-teams); bounded, so stray data cannot loop
  with recursive below (id, lvl) as (
    select t.id, 2 from public.teams t
     where t.organization_id = new.organization_id and t.parent_team_id = new.id and t.id <> new.id
    union all
    select t.id, b.lvl + 1 from public.teams t
      join below b on t.parent_team_id = b.id
     where t.organization_id = new.organization_id and b.lvl <= v_max
  )
  select coalesce(max(lvl), 1) into v_down from below;

  if v_up + v_down > v_max then
    raise exception 'team hierarchy deeper than % levels', v_max using errcode = 'P0001', hint = 'team:parent_depth';
  end if;
  return null;
end;
$$;
revoke all on function app.teams_parent_tree() from public, anon, authenticated;

-- CREATE OR REPLACE is not available for constraint triggers: created only when missing.
do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgrelid = 'public.teams'::regclass and tgname = 'teams_parent_tree' and not tgisinternal
  ) then
    create constraint trigger teams_parent_tree
      after insert or update of parent_team_id on public.teams
      deferrable initially immediate
      for each row execute function app.teams_parent_tree();
  end if;
end;
$$;
