-- Only the RPC is exposed. Membership is bound to the verified Auth user ID.
create schema tree_do;
revoke all on schema tree_do from public, anon, authenticated;

create table tree_do.families (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 80),
  owner_id uuid not null unique references auth.users(id) on delete cascade,
  revision bigint not null default 0,
  board jsonb not null default '{"tasks":[],"categories":[]}'::jsonb,
  check (jsonb_typeof(board->'tasks') = 'array' and jsonb_typeof(board->'categories') = 'array')
);
create table tree_do.members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  family_id uuid not null references tree_do.families(id) on delete cascade
);
create index members_by_family on tree_do.members(family_id);
create table tree_do.invites (
  family_id uuid not null references tree_do.families(id) on delete cascade,
  email text not null check (length(email) <= 254 and email like '_%@_%._%'),
  expires_at timestamptz not null default now() + interval '7 days',
  primary key (family_id, email)
);
create index invites_by_email on tree_do.invites(email);
alter table tree_do.families enable row level security;
alter table tree_do.members enable row level security;
alter table tree_do.invites enable row level security;

create function public.tree_do_family(
  action text default 'read', target uuid default null, label text default null,
  expected bigint default null, payload jsonb default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  address text;
  fid uuid;
  family tree_do.families%rowtype;
  people jsonb;
begin
  select lower(email) into address from auth.users
    where id = actor and email_confirmed_at is not null and not is_anonymous;
  if address is null then raise insufficient_privilege using message = 'Verified email required'; end if;

  select family_id into fid from tree_do.members where user_id = actor for share;
  if fid is null then
    if action = 'create' then
      insert into tree_do.families(name, owner_id) values (btrim(label), actor) returning id into fid;
    elsif action = 'join' then
      delete from tree_do.invites where family_id = target and email = address and expires_at > now()
        returning family_id into fid;
      if fid is null then raise exception 'Invitation unavailable'; end if;
    elsif action = 'read' then
      return jsonb_build_object('invitations', coalesce((
        select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name))
        from tree_do.invites i join tree_do.families f on i.family_id = f.id
        where i.email = address and i.expires_at > now()), '[]'::jsonb));
    else
      raise insufficient_privilege;
    end if;
    insert into tree_do.members values (actor, fid);
  elsif action <> 'read' then
    if target is distinct from fid then raise insufficient_privilege; end if;
    if action = 'save' then
      if payload is null or jsonb_typeof(payload->'tasks') is distinct from 'array'
        or jsonb_typeof(payload->'categories') is distinct from 'array'
        or octet_length(payload::text) > 4000000 then raise exception 'Invalid list'; end if;
      update tree_do.families set board = payload, revision = revision + 1
        where id = fid and revision = expected;
      if not found then raise exception 'List changed' using errcode = 'PT409'; end if;
    elsif exists (select from tree_do.families where id = fid and owner_id = actor) then
      if action = 'invite' then
        insert into tree_do.invites(family_id, email) values (fid, lower(btrim(label)))
          on conflict (family_id, email) do update set expires_at = excluded.expires_at;
      elsif action = 'cancel' then
        delete from tree_do.invites where family_id = fid and email = label;
      elsif action = 'remove' then
        delete from tree_do.members where family_id = fid and user_id = label::uuid and user_id <> actor;
      else raise exception 'Unknown action';
      end if;
    else raise insufficient_privilege;
    end if;
  end if;

  select * into strict family from tree_do.families where id = fid;
  if family.owner_id = actor then
    select jsonb_agg(person) into people from (
      select u.email, u.id from tree_do.members m join auth.users u on u.id = m.user_id
        where m.family_id = fid and m.user_id <> actor
      union all
      select email, null::uuid from tree_do.invites where family_id = fid and expires_at > now()
    ) person;
  end if;
  return jsonb_build_object('id', fid, 'name', family.name, 'owner', family.owner_id = actor,
    'people', coalesce(people, '[]'::jsonb), 'revision', family.revision, 'board', family.board);
end $$;
revoke all on function public.tree_do_family(text, uuid, text, bigint, jsonb) from public, anon;
grant execute on function public.tree_do_family(text, uuid, text, bigint, jsonb) to authenticated;
