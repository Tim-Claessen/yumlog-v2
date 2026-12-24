-- Homebox's restricted access to yumlog (see AGENTS.md "Homebox's account").
-- Run by hand in wrapt's SQL editor on 2026-12-24. Safe to re-run: it also turns access
-- back on after a turn-off. It replaces request_site_rebuild() from 003 (git 85d1965),
-- so re-run this if 003 is ever re-run.

-- Homebox is a limited helper, not a member
delete from yumlog.members where note = 'homebox';

create or replace function yumlog.is_homebox()
returns boolean language sql stable set search_path = ''
as $$ select coalesce(auth.uid() = '8b20f38c-3d70-48b4-9a13-b9fe5e7ded01'::uuid, false) $$;
revoke all on function yumlog.is_homebox() from public, anon, service_role;
grant execute on function yumlog.is_homebox() to authenticated;

-- Shopping list: read, add, change
drop policy if exists homebox_list_select on yumlog.shopping_list;
create policy homebox_list_select on yumlog.shopping_list
  for select to authenticated using ((select yumlog.is_homebox()));
drop policy if exists homebox_list_insert on yumlog.shopping_list;
create policy homebox_list_insert on yumlog.shopping_list
  for insert to authenticated with check ((select yumlog.is_homebox()));
drop policy if exists homebox_list_update on yumlog.shopping_list;
create policy homebox_list_update on yumlog.shopping_list
  for update to authenticated
  using ((select yumlog.is_homebox())) with check ((select yumlog.is_homebox()));

-- Ingredients: add only
drop policy if exists homebox_ingredients_insert on yumlog.ingredients;
create policy homebox_ingredients_insert on yumlog.ingredients
  for insert to authenticated with check ((select yumlog.is_homebox()));

-- Recipes: add and edit
drop policy if exists homebox_recipes_insert on yumlog.recipes;
create policy homebox_recipes_insert on yumlog.recipes
  for insert to authenticated with check ((select yumlog.is_homebox()));
drop policy if exists homebox_recipes_update on yumlog.recipes;
create policy homebox_recipes_update on yumlog.recipes
  for update to authenticated
  using ((select yumlog.is_homebox())) with check ((select yumlog.is_homebox()));

-- Ingredient lines inside a recipe: an edit replaces them
drop policy if exists homebox_lines_insert on yumlog.recipe_ingredients;
create policy homebox_lines_insert on yumlog.recipe_ingredients
  for insert to authenticated with check ((select yumlog.is_homebox()));
drop policy if exists homebox_lines_delete on yumlog.recipe_ingredients;
create policy homebox_lines_delete on yumlog.recipe_ingredients
  for delete to authenticated using ((select yumlog.is_homebox()));

-- Site rebuild: same function as before, but Homebox's saves count too
create or replace function yumlog.request_site_rebuild()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  hook text;
begin
  begin
    if not exists (select 1 from pg_catalog.pg_extension where extname = 'pg_net') then
      return null;
    end if;
    if coalesce(pg_catalog.current_setting('request.jwt.claims', true), '') <> ''
       and not yumlog.is_member() and not yumlog.is_homebox() then
      return null;
    end if;
    if pg_catalog.to_regclass('vault.decrypted_secrets') is null then
      return null;
    end if;
    select s.decrypted_secret into hook
    from vault.decrypted_secrets s
    where s.name = 'yumlog_deploy_hook'
    limit 1;
    if hook is null or hook = '' then
      return null;
    end if;
    perform net.http_post(
      url                  := hook,
      body                 := '{}'::jsonb,
      headers              := '{"Content-Type": "application/json"}'::jsonb,
      timeout_milliseconds := 5000
    );
  exception when others then
    raise warning 'yumlog_rebuild_site: rebuild request not queued (SQLSTATE %)', sqlstate;
  end;
  return null;
end;
$$;

select tablename, policyname, cmd from pg_policies
where schemaname = 'yumlog' and policyname like 'homebox%'
order by 1, 2;
