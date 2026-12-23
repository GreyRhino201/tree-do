create or replace function tree_do.after_holiday(t jsonb, due date, through_day date)
returns date language plpgsql immutable set search_path='' as $$
declare
  step int := (t->>'every')::int;
  months int;
  first_day date;
  candidate date;
  anchor_day int;
begin
  if due>through_day or step is null or step not between 1 and 365 then return due; end if;
  -- Fixed dates use ISO weekdays or actual month dates. Missing dates
  -- (such as 31 February) skip to the next month that contains one.
  if t ? 'scheduleDays' then
    select min(through_day+n) into candidate
    from generate_series(1,62) n
    where t->'scheduleDays' @> jsonb_build_array(case t->>'repeat'
      when 'week' then extract(isodow from through_day+n)::int
      when 'month' then extract(day from through_day+n)::int end);
    if candidate is null then raise exception 'Invalid chore schedule'; end if;
    return candidate;
  end if;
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
