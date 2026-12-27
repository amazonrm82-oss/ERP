-- PRJ-01 (933) ב: stage names are unique per board (project_stages_board_name_key, 20261006021741); the old index that
-- made them unique per business goes. TO BE PASTED BY HAND: the connector stops on a drop statement (CLAUDE.md
-- "Migrations"). It removes an index only, no data. Safe to run twice.
drop index if exists public.project_stages_name_key;
