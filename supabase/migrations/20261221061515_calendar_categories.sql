-- Keep preferences outside board payloads so old clients and task saves cannot replace them.
alter table tree_do.personal add column calendar_columns jsonb;

create function tree_do.calendar_categories(payload jsonb, expected jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  item jsonb;
  colour jsonb;
  used jsonb := '[]';
begin
  if not exists (select from auth.users where id = actor and email_confirmed_at is not null
    and email is not null and not is_anonymous) then raise insufficient_privilege; end if;
  if payload is not null then
    if jsonb_typeof(payload) <> 'array' or octet_length(payload::text)>8192
      or jsonb_array_length(payload)>12 then raise exception 'Invalid categories'; end if;
    for item in select value from jsonb_array_elements(payload) loop
      if jsonb_typeof(item->'name') is distinct from 'string' or length(item->>'name')>40
        or jsonb_typeof(item->'keys') is distinct from 'array' or jsonb_array_length(item->'keys')=0
        or item - 'name' - 'keys' <> '{}'::jsonb then raise exception 'Invalid category'; end if;
      for colour in select value from jsonb_array_elements(item->'keys') loop
        if not ('["","1","2","3","4","5","6","7","8","9","10","11"]'::jsonb @> jsonb_build_array(colour))
          or used @> jsonb_build_array(colour) then raise exception 'Invalid or duplicate colour'; end if;
        used := used || jsonb_build_array(colour);
      end loop;
    end loop;
      insert into tree_do.personal(user_id) values (actor) on conflict do nothing;
      update tree_do.personal set calendar_columns=payload
        where user_id=actor and calendar_columns is not distinct from expected;

    if not found then raise exception 'Categories changed' using errcode='PT409'; end if;
  end if;

  return jsonb_build_object(
    'personal',(select calendar_columns from tree_do.personal where user_id=actor));
end $$;

-- Resolve the private function at definition time without exposing its schema.
create function public.tree_do_calendar_categories(payload jsonb default null, expected jsonb default null)
returns jsonb language sql security invoker set search_path = ''
return tree_do.calendar_categories(payload,expected);

revoke all on function tree_do.calendar_categories(jsonb,jsonb),
  public.tree_do_calendar_categories(jsonb,jsonb) from public, anon;
grant execute on function tree_do.calendar_categories(jsonb,jsonb),
  public.tree_do_calendar_categories(jsonb,jsonb) to authenticated;
