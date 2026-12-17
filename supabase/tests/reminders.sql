begin;
do $$
declare
 a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); f uuid; d jsonb;
 sub jsonb:=jsonb_build_object('endpoint','https://fcm.googleapis.com/fcm/send/'||gen_random_uuid(),
   'keys',jsonb_build_object('p256dh',repeat('A',87),'auth',repeat('A',22)));
 target_device uuid;
begin
 if has_function_privilege('authenticated','public.tree_do_delivery(text,text,jsonb)','execute') then raise exception 'service exposed'; end if;
 insert into auth.users(id,email,email_confirmed_at,is_anonymous)
 select x,x::text||'@example.invalid',now(),false from unnest(array[a,b,c]) x;
 perform set_config('request.jwt.claim.sub',a::text,true);
 f:=(public.tree_do_family('create',null,'Test')->>'id')::uuid;
 perform public.tree_do_family('invite',f,b::text||'@example.invalid');
 perform set_config('request.jwt.claim.sub',b::text,true);
 perform public.tree_do_family('join',f);
 begin perform public.tree_do_family('icon',f,a::text,null,'{"letter":"A","colour":"#772233"}'); raise exception 'member changed owner'; exception when insufficient_privilege then null; end;
 d:=public.tree_do_family('icon',f,b::text,null,'{"letter":"B","colour":"#772233"}');
 if not (d->'members' @> '[{"letter":"B","colour":"#772233"}]') then raise exception 'bad icon'; end if;
 perform public.tree_do_device('enable',sub,'Europe/Amsterdam',jsonb_build_object('reminders',true,'assignments',true,'summary',to_char(now() at time zone 'Europe/Amsterdam','HH24:MI')));
 select id into strict target_device from tree_do.devices where user_id=b;
 perform set_config('request.jwt.claim.sub',a::text,true);
 perform public.tree_do_family('save',f,null,0,jsonb_build_object('categories','[]'::jsonb,'tasks',
   jsonb_build_array(jsonb_build_object('id',1,'title','Buy milk','done',false,'assignee',b,
   'dueBy',(now() at time zone 'Europe/Amsterdam')::date,'remind',to_char(now() at time zone 'Europe/Amsterdam','HH24:MI')))));
 perform tree_do.tick();
 perform tree_do.tick();
 if (select count(*) from tree_do.alerts where device=target_device)<>3 then raise exception 'expected assignment, summary and reminder'; end if;
 perform public.tree_do_family('remove',f,b::text);
 if public.tree_do_family()#>'{board,tasks,0}' ? 'assignee' then raise exception 'orphaned assignment'; end if;
 perform set_config('request.jwt.claim.sub',b::text,true);
 perform public.tree_do_device('disable',sub);
 if exists(select from tree_do.alerts where device=target_device) then raise exception 'still subscribed'; end if;
end $$;
select 'passed' as tests;
rollback;
