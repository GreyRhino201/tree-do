alter table tree_do.members add column letter text check (letter ~ '^[A-Za-z]$'),
  add column colour text check (colour ~ '^#[a-fA-F0-9]{6}$');

-- Keep the existing membership checks, invitations and optimistic writes private.
alter function public.tree_do_family(text,uuid,text,bigint,jsonb) set schema tree_do;
revoke all on function tree_do.tree_do_family(text,uuid,text,bigint,jsonb) from authenticated;

create function public.tree_do_family(
  action text default 'read', target uuid default null, label text default null,
  expected bigint default null, payload jsonb default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  data jsonb;
  fid uuid;
  roster jsonb;
begin
  if action = 'icon' then
    data := tree_do.tree_do_family();
    if target is null or (data->>'id')::uuid is distinct from target
      or (label::uuid is distinct from auth.uid() and not (data->>'owner')::boolean)
      then raise insufficient_privilege; end if;
    update tree_do.members set letter = upper(payload->>'letter'), colour = payload->>'colour'
      where family_id = target and user_id = label::uuid;
    if not found then raise insufficient_privilege; end if;
  else
    data := tree_do.tree_do_family(action,target,label,expected,payload);
  end if;
  fid := (data->>'id')::uuid;
  if fid is null then return data; end if;
  if action = 'remove' then
    update tree_do.families f set revision = revision + 1, board = jsonb_set(board,'{tasks}',
      (select jsonb_agg(case when t->>'assignee'=label then t-'assignee' else t end order by n)
       from jsonb_array_elements(board->'tasks') with ordinality as a(t,n)))
    where f.id=fid and not exists(select from tree_do.members where family_id=fid and user_id=label::uuid)
      and exists(select from jsonb_array_elements(board->'tasks') t where t->>'assignee'=label);
    data := tree_do.tree_do_family();
  end if;
  if action = 'save' and exists(
    select from jsonb_array_elements(payload->'tasks') t where t ? 'assignee' and not exists(
      select from tree_do.members m where m.family_id=fid and m.user_id::text=t->>'assignee'))
    then raise exception 'Choose a current family member'; end if;
  select jsonb_agg(jsonb_build_object('id',m.user_id,
    'letter',coalesce(m.letter,upper(left(u.email,1))),
    'colour',coalesce(m.colour,'#34664f')) order by m.user_id)
    into roster from tree_do.members m join auth.users u on u.id=m.user_id where m.family_id=fid;
  return data || jsonb_build_object('members',roster);
end $$;
revoke all on function public.tree_do_family(text,uuid,text,bigint,jsonb) from public,anon;
grant execute on function public.tree_do_family(text,uuid,text,bigint,jsonb) to authenticated;
