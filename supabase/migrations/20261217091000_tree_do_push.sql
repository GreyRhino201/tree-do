create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create table tree_do.push_config (
  singleton boolean primary key default true check(singleton),
  token text not null default encode(extensions.gen_random_bytes(32),'hex'),
  keys jsonb
);
insert into tree_do.push_config default values;
create table tree_do.devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  endpoint text unique not null check(length(endpoint) between 32 and 2048),
  keys jsonb not null,
  zone text not null,
  prefs jsonb not null,
  enabled_at timestamptz not null default now()
);
create index devices_by_user on tree_do.devices(user_id);
create table tree_do.alerts (
  id uuid primary key default gen_random_uuid(),
  device uuid not null references tree_do.devices on delete cascade,
  family_id uuid references tree_do.families on delete cascade,
  tag text not null,
  message text not null,
  created_at timestamptz not null default now(),
  attempts int not null default 0,
  claimed_at timestamptz,
  sent boolean not null default false,
  unique(device,tag)
);
create index pending_alerts on tree_do.alerts(created_at) where not sent;
create index alerts_by_family on tree_do.alerts(family_id);
alter table tree_do.push_config enable row level security;
alter table tree_do.devices enable row level security;
alter table tree_do.alerts enable row level security;

create function public.tree_do_device(action text default 'read', subscription jsonb default null,
  zone text default 'UTC', prefs jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  ep text := subscription->>'endpoint';
  d tree_do.devices%rowtype;
begin
  if not exists(select from auth.users where id=actor and email_confirmed_at is not null and not is_anonymous)
    then raise insufficient_privilege; end if;
  if action='enable' then
    if not exists(select from pg_timezone_names where name=zone)
      or octet_length(prefs::text)>1024 or octet_length(subscription::text)>4096
      or ep !~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)/'
      or coalesce(subscription#>>'{keys,p256dh}','') !~ '^[A-Za-z0-9_-]{87}$'
      or coalesce(subscription#>>'{keys,auth}','') !~ '^[A-Za-z0-9_-]{22}$'
      then raise exception 'Invalid subscription'; end if;
    insert into tree_do.devices(user_id,endpoint,keys,zone,prefs)
      values(actor,ep,subscription->'keys',zone,prefs)
      on conflict(endpoint) do update set prefs=excluded.prefs,zone=excluded.zone,keys=excluded.keys
      where tree_do.devices.user_id=actor;
    if not found then raise insufficient_privilege; end if;
  elsif action='disable' then
    delete from tree_do.devices where user_id=actor and endpoint=ep;
  elsif action='test' then
    insert into tree_do.alerts(device,tag,message)
      select id,'test:'||date_trunc('minute',now()),'Tree Do reminders are on.'
      from tree_do.devices where endpoint=ep and user_id=actor on conflict do nothing;
  end if;
  select * into d from tree_do.devices where endpoint=ep and user_id=actor;
  return jsonb_build_object('key',(select keys->>'publicKey' from tree_do.push_config),
    'enabled',d.id is not null,'prefs',d.prefs);
end $$;
revoke all on function public.tree_do_device(text,jsonb,text,jsonb) from public,anon;
grant execute on function public.tree_do_device(text,jsonb,text,jsonb) to authenticated;

-- Only the sender can retrieve subscriptions or private keys. Both the service
-- role and a scheduler secret are required. No secrets go into client code.
create function public.tree_do_delivery(secret text, action text, data jsonb default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  pair jsonb;
  batch jsonb;
begin
  select keys into pair from tree_do.push_config where token=secret;
  if not found then raise insufficient_privilege; end if;
  if action='init' then
    update tree_do.push_config set keys=data where keys is null;
  elsif action='claim' then
    if pair is null then return '{}'::jsonb; end if;
    with pending as (
      select a.id from tree_do.alerts a join tree_do.devices d on a.device=d.id
      where not a.sent and a.attempts<4 and a.created_at>now()-interval '15 minutes'
        and (a.claimed_at is null or a.claimed_at<now()-interval '90 seconds')
        and (a.family_id is null or exists(select from tree_do.members m
          where m.user_id=d.user_id and m.family_id=a.family_id))
      order by a.created_at limit 30 for update of a skip locked
    ), claimed as (
      update tree_do.alerts set attempts=attempts+1,claimed_at=now()
      where id in (select id from pending) returning *
    )
    select jsonb_agg(jsonb_build_object('id',c.id,'message',c.message,
      'subscription',jsonb_build_object('endpoint',d.endpoint,'keys',d.keys)))
      into batch from claimed c join tree_do.devices d on d.id=c.device;
    return jsonb_build_object('keys',pair,'batch',coalesce(batch,'[]'::jsonb));
  elsif action='finish' then
    delete from tree_do.devices where id in (select device from tree_do.alerts
      where id::text in (select jsonb_array_elements_text(data->'gone')));
    update tree_do.alerts set sent=true,message='' where id::text in
      (select jsonb_array_elements_text(data->'sent'));
  end if;
  return '{}'::jsonb;
end $$;
revoke all on function public.tree_do_delivery(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.tree_do_delivery(text,text,jsonb) to service_role;

create function tree_do.assignment_alert() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if not exists(select from tree_do.devices) then return new; end if;
  insert into tree_do.alerts(device,family_id,tag,message)
    select d.id,new.id,'assign:'||new.id||':'||new.revision||':'||(t->>'id'),
      'Assigned to you: '||left(t->>'title',200)
    from jsonb_array_elements(new.board->'tasks') t
    join tree_do.members m on m.family_id=new.id and m.user_id::text=t->>'assignee'
    join tree_do.devices d on d.user_id=m.user_id
    where m.user_id<>auth.uid() and d.prefs->>'assignments'='true' and t->>'done'='false'
      and not exists(select from jsonb_array_elements(old.board->'tasks') prev
        where prev->>'id'=t->>'id' and prev->>'assignee'=t->>'assignee')
    on conflict do nothing;
  return new;
end $$;
create trigger notify_assignments after update of board on tree_do.families
for each row execute function tree_do.assignment_alert();

create function tree_do.tick() returns void language plpgsql security definer set search_path='' as $$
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
    ), messages as (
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
