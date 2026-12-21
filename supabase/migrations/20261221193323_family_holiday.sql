-- Keep the holiday on the shared board, using the existing revision check.
-- Missing keys on writes from older clients mean "unchanged". Only an
-- explicit null from the family head cancels the holiday.
create function tree_do.after_holiday(t jsonb, due date, through_day date)
returns date language plpgsql immutable set search_path='' as $$
declare
  step int := (t->>'every')::int;
  months int;
  first_day date;
  candidate date;
  anchor_day int;
begin
  if due>through_day or step is null or step not between 1 and 365 then return due; end if;
  if t->>'repeat' in ('day','week') then
    if t->>'repeat'='week' then step:=step*7; end if;
    return due+((through_day-due)/step+1)*step;
  end if;
  if t->>'repeat' not in ('month','year') then return due; end if;
  if t->>'repeat'='year' then step:=step*12; end if;
  anchor_day:=coalesce((t->>'anchor')::int,extract(day from due)::int);
  months:=(extract(year from through_day)-extract(year from due))*12+
    extract(month from through_day)-extract(month from due);
  months:=greatest(1,months/step)*step;
  loop
    first_day:=(date_trunc('month',due::timestamp)+make_interval(months=>months))::date;
    candidate:=least(first_day+anchor_day-1,(first_day+interval '1 month'-interval '1 day')::date);
    if candidate>through_day then return candidate; end if;
    months:=months+step;
  end loop;
end $$;
revoke all on function tree_do.after_holiday(jsonb,date,date) from public,anon,authenticated;

create function tree_do.apply_holiday() returns trigger
language plpgsql set search_path='' as $$
declare
  previous jsonb := old.board->'holiday';
  h jsonb := coalesce(new.board->'holiday',previous);
  skipped jsonb := '{}';
  recorded jsonb;
  updated jsonb[] := '{}';
  roster jsonb;
  chores jsonb;
  t jsonb;
  due date;
  resumed date;
  today date;
  previous_today date;
begin
  if h='null'::jsonb then h:=null; end if;
  new.board:=new.board-'holidaySkipped'-'holidayChores'-'holiday';
  if h is distinct from previous then
    if auth.uid() is distinct from new.owner_id then raise insufficient_privilege; end if;
    if h is not null then
      if (jsonb_typeof(h)='object' and h->>'start' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          and h->>'end' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          and (h->>'start')::date<=(h->>'end')::date
          and jsonb_typeof(h->'chores')='boolean' and jsonb_typeof(h->'reminders')='boolean'
          and (h->>'chores'='true' or h->>'reminders'='true')
          and jsonb_typeof(h->'people')='array'
          and exists(select from pg_timezone_names where name=h->>'zone')) is not true
        then raise exception 'Invalid holiday settings'; end if;
      select jsonb_agg(p->>'id') into roster from jsonb_array_elements(tree_do.family_people(new.id)) p;
      if (roster @> (h->'people')) is not true then raise exception 'Unknown holiday member'; end if;
    end if;
  end if;
  if previous is null and h is null then return new; end if;
  previous_today:=(now() at time zone (previous->>'zone'))::date;
  today:=(now() at time zone (h->>'zone'))::date;
  if h is not null then new.board:=new.board||jsonb_build_object('holiday',h); end if;
  if (not (old.board ? 'holidaySkipped') or previous_today>(previous->>'end')::date) and
      (h is null or today>(h->>'end')::date or h->>'chores'='false') then return new; end if;

  -- Resolve category membership through both levels of subtasks.
  with recursive branch(id,depth) as (
    select task->>'id',0 from jsonb_array_elements(new.board->'tasks') task
    where exists(select from jsonb_array_elements(new.board->'categories') c
      where c->>'id'=task->>'categoryId' and lower(btrim(c->>'name'))='chores')
    union
    select child->>'id',depth+1 from branch
      join jsonb_array_elements(new.board->'tasks') child on child->>'parentId'=branch.id where depth<2
  ) select jsonb_agg(id) into chores from branch
    join jsonb_array_elements(new.board->'tasks') item on item->>'id'=branch.id
    where h->>'chores'='true' and today<=(h->>'end')::date and item ? 'repeat'
      and (h->'people'='[]'::jsonb or h->'people' ? (item->>'assignee'));
  if chores is not null then
    new.board:=new.board||jsonb_build_object('holidayChores',chores);
  end if;
  if chores is null and not (old.board ? 'holidaySkipped') then return new; end if;
  for t in select value from jsonb_array_elements(new.board->'tasks') loop
    if t ? 'repeat' and t ? 'dueBy' and t->>'done'='false' then
      due:=(t->>'dueBy')::date;
      recorded:=old.board->'holidaySkipped'->(t->>'id');
      -- Recompute only untouched dates. Never roll back completed turns or
      -- intentional rescheduling, and never restore dates already skipped.
      if recorded->>'next'=t->>'dueBy' and previous_today<=(previous->>'end')::date then
        due:=(recorded->>'original')::date;
        if h is distinct from previous or not coalesce(chores ? (t->>'id'),false) then
          due:=tree_do.after_holiday(t,due,previous_today-1);
        end if;
      end if;
      resumed:=due;
      if chores ? (t->>'id') and due between (h->>'start')::date and (h->>'end')::date then
        resumed:=tree_do.after_holiday(t,due,(h->>'end')::date);
        skipped:=skipped||jsonb_build_object(t->>'id',jsonb_build_object('original',due,'next',resumed));
      end if;
      if resumed>date '9999-12-31' then raise exception 'Next chore date outside supported range'; end if;
      t:=jsonb_set(t,'{dueBy}',to_jsonb(resumed));
    end if;
    updated:=array_append(updated,t);
  end loop;
  new.board:=jsonb_set(new.board,'{tasks}',to_jsonb(updated));
  if skipped<>'{}'::jsonb then new.board:=new.board||jsonb_build_object('holidaySkipped',skipped); end if;
  return new;
end $$;
revoke all on function tree_do.apply_holiday() from public,anon,authenticated;
create trigger apply_family_holiday before update of board on tree_do.families
for each row execute function tree_do.apply_holiday();

-- Exclude paused family tasks from reminder delivery and the daily count.
-- Personal tasks and calendar event alerts keep their own preferences.
create or replace function tree_do.tick() returns void language plpgsql security definer set search_path='' as $$
begin
  delete from tree_do.alerts where created_at<now()-interval '3 days';
  if exists(select from tree_do.devices) then
    with clocks as (
      select d.*, date_trunc('minute',now() at time zone d.zone) as local_time
      from tree_do.devices d
    ), lists as (
      select d.*,null::uuid fid,p.board from clocks d join tree_do.personal p on p.user_id=d.user_id
      union all
      select d.*,f.id,f.board from clocks d join tree_do.members m on m.user_id=d.user_id
        join tree_do.families f on f.id=m.family_id
    ), task_dates as (
      select l.*,t,t->>'dueBy' due,
        case when fid is not null and (board->'holidayChores' ? (t->>'id') or
          (board#>>'{holiday,reminders}'='true' and
            (board#>'{holiday,people}'='[]'::jsonb or board#>'{holiday,people}' ? user_id::text)))
          then board->'holiday' end as pause
      from lists l cross join lateral jsonb_array_elements(board->'tasks') t
      where t->>'done'='false' and t ? 'dueBy'
        and (fid is null or not (t ? 'assignee') or t->>'assignee'=user_id::text)
    ), tasks as (
      select * from task_dates where pause is null or local_time::date::text not between pause->>'start' and pause->>'end'
    ), event_times as (
      select l.*, b, minutes, local_time + (minutes::integer-n)*interval '1 minute' as event_time
      from lists l
      cross join lateral jsonb_array_elements(case when jsonb_typeof(board->'blocks')='array'
        then board->'blocks' else '[]'::jsonb end) b
      cross join lateral (select value as minutes from jsonb_array_elements_text(
        case when jsonb_typeof(b->'alerts')='array' then b->'alerts' else '[]'::jsonb end)
        where value ~ '^[0-9]{1,5}$' limit 5) offsets
      cross join generate_series(0,4) n
      where prefs->>'reminders'='true' and local_time-n*interval '1 minute'>=date_trunc('minute',enabled_at at time zone zone)
    ), messages(id,fid,tag,msg) as (
      select id,fid,'event:'||coalesce(fid::text,'personal')||':'||left(b->>'id',20)||':'||event_time||':'||minutes,
        left(b->>'title',200)||' · '||to_char(event_time,'DD Mon HH24:MI')
      from event_times where minutes::int<=40320 and b->>'title' is not null and b->>'id' is not null
        and (b->>'from')=(extract(hour from event_time)*60+extract(minute from event_time))::int::text
        and tree_do.block_occurs(b,event_time::date)
      union all
      select id,fid,'reminder:'||coalesce(fid::text,'personal')||':'||(t->>'id')||':'||due||':'||(t->>'remind') tag,
        left(t->>'title',200)||' · Due '||due msg
      from tasks where prefs->>'reminders'='true' and t ? 'remind'
        and exists(select from generate_series(0,4) n
          where to_char(local_time-n*interval '1 minute','HH24:MI')=t->>'remind'
          and (pause is null or (local_time-n*interval '1 minute')::date::text not between pause->>'start' and pause->>'end')
          and due=((local_time-n*interval '1 minute')::date + case when t->>'early'='true' then 1 else 0 end)::text
          and local_time-n*interval '1 minute'>=date_trunc('minute',enabled_at at time zone zone))
      union all
      select id,null::uuid,'summary:'||local_time::date,
        'Today: '||count(*) filter(where due=local_time::date::text)||' due, '||
        count(*) filter(where due<local_time::date::text)||' overdue.'
      from tasks where to_char(local_time,'HH24:MI')=prefs->>'summary' and due<=local_time::date::text
      group by id,local_time
    )
    insert into tree_do.alerts(device,family_id,tag,message)
      select id,fid,tag,msg from messages on conflict do nothing;
  end if;
  if exists(select from tree_do.push_config where keys is null) or exists(
    select from tree_do.alerts where not sent and attempts<4 and created_at>now()-interval '15 minutes')
  then
    perform net.http_post(
      url:='https://kxqpsijhhkohzaxhrved.supabase.co/functions/v1/tree-do-push',
      headers:=jsonb_build_object('x-tree-token',(select token from tree_do.push_config)),
      body:='{}'::jsonb,timeout_milliseconds:=30000);
  end if;
end $$;
revoke all on function tree_do.tick() from public,anon,authenticated;
