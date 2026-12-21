-- Profiles are assignment targets only. They are never members or auth users.
create table tree_do.profiles (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references tree_do.families(id) on delete cascade,
  name text not null check(length(btrim(name)) between 1 and 40),
  letter text not null check(letter ~ '^[A-Z]$'),
  colour text
);
create index profiles_by_family on tree_do.profiles(family_id);
alter table tree_do.profiles enable row level security;

-- A null colour leaves the person available for tasks without claiming any events.
create function tree_do.event_palette() returns text[] language sql immutable set search_path=''
return array['#7986cb','#33b679','#8e24aa','#e67c73','#f6bf26','#f4511e',
  '#039be5','#616161','#3f51b5','#0b8043','#d50000'];
revoke all on function tree_do.event_palette() from public,anon,authenticated;

-- Preserve old icon colours. Ambiguous colours stay unmapped until explicitly chosen.
create function tree_do.family_people(fid uuid) returns jsonb language sql stable set search_path='' as $$
  with people as (
    select m.user_id as id,coalesce(m.letter,upper(left(u.email,1))) as letter,
      lower(m.colour) as colour,null::text as name,false as profile
      from tree_do.members m join auth.users u on u.id=m.user_id where m.family_id=fid
    union all
    select p.id,p.letter,p.colour,p.name,true from tree_do.profiles p where p.family_id=fid
  ), roster as (
    select *, count(*) over (partition by colour) as uses from people
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'letter',letter,
    'profile',profile,'colour',coalesce(colour,'#34664f'),
    'colorId',case when uses=1 then array_position(tree_do.event_palette(),colour)::text end)
    order by profile,name,id),'[]') from roster
$$;
revoke all on function tree_do.family_people(uuid) from public,anon,authenticated;

create function tree_do.family_with_profiles(action text,target uuid,label text,expected bigint,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  data jsonb;
  fid uuid;
  person uuid;
  tint text;
  initial text;
  roster jsonb;
  ids jsonb;
  task jsonb;
  turns jsonb;
  updated jsonb := '[]';
begin
  if action in ('icon','add_person','edit_person','remove_person') then
    data := tree_do.tree_do_family();
    fid := (data->>'id')::uuid;
    if fid is null or target is distinct from fid then raise insufficient_privilege; end if;
    perform 1 from tree_do.families where id=fid for update;
    if action <> 'add_person' then person := label::uuid; end if;
    if (data->>'owner')::boolean is not true and
        (action <> 'icon' or person is distinct from auth.uid() or payload ? 'colour') then
      raise insufficient_privilege;
    end if;
    if action = 'remove_person' then
      delete from tree_do.profiles where family_id=fid and id=person;
      if not found then raise insufficient_privilege; end if;
    else
      initial := upper(payload->>'letter');
      if initial is null or initial !~ '^[A-Z]$' then raise exception 'Invalid letter'; end if;
      tint := lower(payload->>'colour');
      if tint is not null then
        if not (tint = any(tree_do.event_palette())) then raise exception 'Invalid calendar colour'; end if;
        if exists(select from jsonb_array_elements(tree_do.family_people(fid)) p
          where (p->>'id')::uuid is distinct from person and p->>'colour'=tint)
          then raise exception 'Colour already assigned' using errcode='PT422'; end if;
      end if;
      if action='icon' then
        update tree_do.members set letter=initial,colour=case when payload ? 'colour' then tint else colour end
          where user_id=person and family_id=fid;
      elsif action='add_person' then
        insert into tree_do.profiles(family_id,name,letter,colour)
          values(fid,btrim(payload->>'name'),initial,tint);
      else
        update tree_do.profiles set name=btrim(payload->>'name'),letter=initial,colour=tint
          where family_id=fid and id=person;
      end if;
      if not found then raise insufficient_privilege; end if;
    end if;
    data := tree_do.tree_do_family();
  else
    data := tree_do.tree_do_family(action,target,label,expected,payload);
    fid := (data->>'id')::uuid;
  end if;
  if fid is null then return data; end if;
  roster := tree_do.family_people(fid);
  select jsonb_agg(p->>'id') into ids from jsonb_array_elements(roster) p;
  if action='save' then
    for task in select value from jsonb_array_elements(payload->'tasks') loop
      if task ? 'assignee' and (ids ? (task->>'assignee')) is not true then
        raise exception 'Choose a current family member';
      end if;
      if task ? 'rotation' then
        turns := task->'rotation';
        if jsonb_typeof(turns)<>'array' or jsonb_array_length(turns)<2
          or not (task ? 'repeat') or (turns ? (task->>'assignee')) is not true
          or not (ids @> turns) or jsonb_array_length(turns) <>
            (select count(distinct value) from jsonb_array_elements_text(turns))
          then raise exception 'Invalid rotation'; end if;
      end if;
    end loop;
  elsif action in ('remove','remove_person') and not (ids ? label) then
    -- Lock before reading the tasks so cleanup never overwrites a concurrent edit.
    perform 1 from tree_do.families where id=fid for update;
    data := tree_do.tree_do_family();
    for task in select value from jsonb_array_elements(data#>'{board,tasks}') loop
      turns := task->'rotation';
      if turns ? label then
        if task->>'assignee'=label then
          task := jsonb_set(task,'{assignee}',turns->(array_position(array(select jsonb_array_elements_text(turns)),label) % jsonb_array_length(turns)));
        end if;
        turns := turns - label;
        task := task - 'rotation';
        if jsonb_array_length(turns)>1 then task := task || jsonb_build_object('rotation',turns); end if;
      elsif task->>'assignee'=label then
        task := task-'assignee';
      end if;
      updated := updated || jsonb_build_array(task);
    end loop;
    if updated is distinct from data#>'{board,tasks}' then
      update tree_do.families set revision=revision+1,board=jsonb_set(board,'{tasks}',updated) where id=fid;
      data := tree_do.tree_do_family();
    end if;
  end if;
  return data || jsonb_build_object('members',roster);
end $$;

create or replace function public.tree_do_family(action text default 'read',target uuid default null,
  label text default null,expected bigint default null,payload jsonb default null)
returns jsonb language sql security invoker set search_path=''
return tree_do.family_with_profiles(action,target,label,expected,payload);
revoke all on function tree_do.family_with_profiles(text,uuid,text,bigint,jsonb),
  public.tree_do_family(text,uuid,text,bigint,jsonb) from public,anon;
grant execute on function tree_do.family_with_profiles(text,uuid,text,bigint,jsonb),
  public.tree_do_family(text,uuid,text,bigint,jsonb) to authenticated;
