-- Match schedule.js civil-date recurrence in each subscribed device's zone.
create or replace function tree_do.block_occurs(b jsonb, d date)
returns boolean language plpgsql immutable set search_path='' as $$
declare
  first_day date;
  step int;
  months int;
begin
  first_day := (b->>'start')::date;
  step := (b->>'every')::int;
  if step not between 1 and 365 or d < first_day or d > (b->>'end')::date
     or (b->'except') ? to_char(d,'YYYY-MM-DD') then return false; end if;
  case b->>'repeat'
    when '' then return d = first_day;
    when 'day' then return (d-first_day)%step=0;
    when 'week' then return ((d-first_day+extract(isodow from first_day)::int-1)/7)%step=0
      and (b->'weekdays') @> jsonb_build_array(extract(isodow from d)::int-1);
    when 'month','year' then
      months := (extract(year from d)-extract(year from first_day))*12+
        extract(month from d)-extract(month from first_day);
      return months % (step * case when b->>'repeat'='year' then 12 else 1 end)=0
        and (first_day + make_interval(months=>months))::date=d;
    else return false;
  end case;
exception when data_exception then return false;
end $$;
revoke all on function tree_do.block_occurs(jsonb,date) from public,anon,authenticated;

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
    ), tasks as (
      select l.*,t, t->>'dueBy' due from lists l cross join lateral jsonb_array_elements(board->'tasks') t
      where t->>'done'='false' and t ? 'dueBy'
        and (fid is null or not (t ? 'assignee') or t->>'assignee'=user_id::text)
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
