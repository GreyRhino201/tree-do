-- Each account has one Personal choice. Only the current owner can publish
-- a Family choice. Changing either rotates the destination key for open forms.
alter table tree_do.google_sharing add constraint google_one_calendar_per_family unique (family_id);

create or replace function public.tree_do_google(actor uuid, operation text, args jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  fid uuid;
  answer jsonb;
  is_owner boolean;
begin
  if not exists (select from auth.users where id=actor and email_confirmed_at is not null and not is_anonymous)
    then raise insufficient_privilege; end if;
  select family_id into fid from tree_do.members where user_id=actor;
  is_owner := exists(select from tree_do.families where id=fid and owner_id=actor);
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
    if args ? 'shared' and (not is_owner or fid is distinct from (args->>'family')::uuid) then
      raise insufficient_privilege;
    end if;
    update tree_do.google_links set choices=jsonb_strip_nulls(jsonb_build_object(
        'personal',args->'personal','shared',args->'shared')), link_id=gen_random_uuid()
      where user_id=actor and link_id=(args->>'link')::uuid
      returning to_jsonb(link_id) into answer;
    if not found then raise exception 'Connection changed'; end if;
    delete from tree_do.google_sharing where user_id=actor;
    if args->'shared'->>'id' is not null then
      insert into tree_do.google_sharing values(actor,fid);
    end if;
    return answer;
  when 'own' then
    select jsonb_build_object('token',s.decrypted_secret,'link',l.link_id,
      'personal',l.choices->'personal','family',fid,'owner',is_owner,
      'shared',case when is_owner and g.family_id=fid then l.choices->'shared' end)
    into answer from tree_do.google_links l join vault.decrypted_secrets s on s.id=l.secret_id
    left join tree_do.google_sharing g using(user_id) where l.user_id=actor;
    return coalesce(answer,'null');
  when 'family' then
    if fid is null or fid is distinct from (args->>'family')::uuid then raise insufficient_privilege; end if;
    select jsonb_build_object('token',s.decrypted_secret,'link',l.link_id,'shared',l.choices->'shared')
    into answer from tree_do.google_sharing g
    join tree_do.families f on f.id=g.family_id and f.owner_id=g.user_id
    join tree_do.google_links l on l.user_id=g.user_id
    join vault.decrypted_secrets s on s.id=l.secret_id where g.family_id=fid;
    return coalesce(answer,'null');
  else raise insufficient_privilege;
  end case;
  return 'true';
end;
$$;
revoke all on function public.tree_do_google(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.tree_do_google(uuid,text,jsonb) to service_role;
