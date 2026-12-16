begin;
do $$
declare
 a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); f uuid; d jsonb;
begin
 if has_function_privilege('anon','public.tree_do_family(text,uuid,text,bigint,jsonb)','execute') then raise exception 'anon'; end if;
 insert into auth.users(id,email,email_confirmed_at,is_anonymous)
 select x,x::text||'@example.invalid',now(),false from unnest(array[a,b,c]) x;
 perform set_config('request.jwt.claim.sub',a::text,true);
 f:=(public.tree_do_family('create',null,'Test')->>'id')::uuid;
 perform public.tree_do_family('invite',f,b::text||'@example.invalid');
 perform set_config('request.jwt.claim.sub',c::text,true);
 begin
 perform public.tree_do_family('join',f);
 raise exception 'unexpected access';
 exception when others then if sqlerrm <> 'Invitation unavailable' then raise; end if; end;
 perform set_config('request.jwt.claim.sub',b::text,true);
 d:=public.tree_do_family('join',f);
 if (d->>'id')::uuid is distinct from f then raise exception 'join'; end if;
 begin perform public.tree_do_family('invite',f,'no@example.invalid'); raise exception 'member invited'; exception when insufficient_privilege then null; end;
 perform public.tree_do_personal(0,'{"tasks":[{"title":"Private","id":1,"done":false}],"categories":[]}');
 perform public.tree_do_family('save',f,null,0,'{"tasks":[{"id":1,"title":"Test","done":false}],"categories":[]}');
 perform set_config('request.jwt.claim.sub',a::text,true);
 if public.tree_do_personal()#>'{board,tasks}' is distinct from '[]'::jsonb then raise exception 'personal leak'; end if;
 if public.tree_do_family()#>>'{board,tasks,0,title}' is distinct from 'Test' then raise exception 'sharing'; end if;
 begin perform public.tree_do_family('save',f,null,0,'{"tasks":[],"categories":[]}'); raise exception 'collision'; exception when sqlstate 'PT409' then null; end;
 perform public.tree_do_family('remove',f,b::text);
 perform set_config('request.jwt.claim.sub',b::text,true);
 if public.tree_do_personal()#>>'{board,tasks,0,title}' is distinct from 'Private' then raise exception 'lost personal'; end if;
 if public.tree_do_family() ? 'board' then raise exception 'revocation'; end if;
end $$;
select 'passed' as tests;
rollback;
