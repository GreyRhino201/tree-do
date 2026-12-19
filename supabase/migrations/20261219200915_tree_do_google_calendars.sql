-- Google data is separate from task boards. Only the authenticated Edge
-- Function can call this service-role RPC. Refresh tokens live in Vault.
create table tree_do.google_links (
  user_id uuid primary key references auth.users on delete cascade,
  link_id uuid not null default gen_random_uuid(),
  secret_id uuid not null unique references vault.secrets(id),
  choices jsonb not null default '[]'
);
create table tree_do.google_sharing (
  user_id uuid primary key references tree_do.members(user_id) on delete cascade
    references tree_do.google_links(user_id) on delete cascade,
  family_id uuid not null references tree_do.families(id) on delete cascade
);
create table tree_do.google_pending (
  user_id uuid primary key references auth.users on delete cascade,
  nonce uuid not null,
  verifier text not null,
  expires timestamptz not null default now() + interval '10 minutes'
);
alter table tree_do.google_links enable row level security;
alter table tree_do.google_sharing enable row level security;
alter table tree_do.google_pending enable row level security;
revoke all on tree_do.google_links, tree_do.google_pending, tree_do.google_sharing from public, anon, authenticated;

create function tree_do.delete_google_secret() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from vault.secrets where id = old.secret_id;
  return old;
end;
$$;
revoke all on function tree_do.delete_google_secret() from public, anon, authenticated;
create trigger clean_google_token after delete on tree_do.google_links
for each row execute function tree_do.delete_google_secret();

create function public.tree_do_google(actor uuid, operation text, args jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  fid uuid;
  answer jsonb;
begin
  if not exists (select from auth.users where id=actor and email_confirmed_at is not null and not is_anonymous)
    then raise insufficient_privilege; end if;
  select family_id into fid from tree_do.members where user_id=actor;
  case operation
  when 'begin' then
    delete from tree_do.google_pending where user_id=actor or expires <= now();
    insert into tree_do.google_pending(user_id,nonce,verifier) values(actor,(args->>'state')::uuid,args->>'verifier');
  when 'consume' then
    delete from tree_do.google_pending where user_id=actor and nonce=(args->>'state')::uuid and expires>now()
    returning to_jsonb(verifier) into answer;
    return coalesce(answer,'null');
  when 'link' then
    -- A replacement may be a different Google account. Never inherit sharing.
    delete from tree_do.google_links where user_id=actor;
    insert into tree_do.google_links(user_id,secret_id) values(actor,vault.create_secret(args->>'token'));
  when 'unlink' then
    delete from tree_do.google_pending where user_id=actor;
    delete from tree_do.google_links where user_id=actor and link_id=(args->>'link')::uuid;
    if not found then raise exception 'Connection changed'; end if;
  when 'choose' then
    update tree_do.google_links set choices=args->'choices'
      where user_id=actor and link_id=(args->>'link')::uuid;
    if not found then raise exception 'Connection changed'; end if;
    delete from tree_do.google_sharing where user_id=actor;
    if exists (select from jsonb_array_elements(args->'choices') c where c->>'mode' in ('busy','titles')) then
      if fid is null or fid is distinct from (args->>'family')::uuid then raise insufficient_privilege; end if;
      insert into tree_do.google_sharing values(actor,fid);
    end if;
  when 'own' then
    select jsonb_build_object('token',s.decrypted_secret,'link',l.link_id,'choices',l.choices,
      'family',fid,'shared',g.family_id=fid) into answer
    from tree_do.google_links l join vault.decrypted_secrets s on s.id=l.secret_id
    left join tree_do.google_sharing g using(user_id) where l.user_id=actor;
    return coalesce(answer,'null');
  when 'family' then
    if fid is null or fid is distinct from (args->>'family')::uuid then raise insufficient_privilege; end if;
    select jsonb_agg(jsonb_build_object('token',s.decrypted_secret,'letter',m.letter,'colour',m.colour,
      'choices',(select jsonb_agg(c) from jsonb_array_elements(l.choices) c where c->>'mode' in ('busy','titles'))))
    into answer from tree_do.google_sharing g join tree_do.members m using(user_id,family_id)
    join tree_do.google_links l using(user_id) join vault.decrypted_secrets s on s.id=l.secret_id
    where g.family_id=fid;
    return coalesce(answer,'[]');
  else raise insufficient_privilege;
  end case;
  return 'true';
end;
$$;
revoke all on function public.tree_do_google(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.tree_do_google(uuid,text,jsonb) to service_role;
