create table tree_do.personal (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 0,
  board jsonb not null default '{"tasks":[],"categories":[]}'::jsonb
);
alter table tree_do.personal enable row level security;

-- A caller cannot supply a user ID, even when they own a family.
create function public.tree_do_personal(expected bigint default null, payload jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  result jsonb;
begin
  if not exists (select from auth.users where id = actor and email_confirmed_at is not null
    and email is not null and not is_anonymous) then raise insufficient_privilege; end if;
  if payload is not null then
    if jsonb_typeof(payload->'tasks') is distinct from 'array'
      or jsonb_typeof(payload->'categories') is distinct from 'array'
      or octet_length(payload::text) > 4000000 then raise exception 'Invalid list'; end if;
    insert into tree_do.personal(user_id) values (actor) on conflict do nothing;
    update tree_do.personal set board = payload, revision = revision + 1
      where user_id = actor and revision = expected;
    if not found then raise exception 'List changed' using errcode = 'PT409'; end if;
  end if;
  select jsonb_build_object('revision', revision, 'board', board)
    into result from tree_do.personal where user_id = actor;
  return coalesce(result, '{"revision":0,"board":{"tasks":[],"categories":[]}}'::jsonb);
end $$;
revoke all on function public.tree_do_personal(bigint, jsonb) from public, anon;
grant execute on function public.tree_do_personal(bigint, jsonb) to authenticated;
