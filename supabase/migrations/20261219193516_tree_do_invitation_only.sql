-- Auth runs before a user has a session. Only this trigger can check private
-- family invites during signup. Joining the family still consumes the invite.
create function tree_do.require_invitation()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from tree_do.invites
    where email = lower(btrim(new.email)) and expires_at > now()
  ) then
    raise exception 'An active Tree Do invitation is required' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function tree_do.require_invitation() from public, anon, authenticated;

create trigger tree_do_invited_signup
before insert on auth.users
for each row execute function tree_do.require_invitation();

-- An invitation may have expired or been withdrawn since the code was sent.
create trigger tree_do_invited_confirmation
before update of email_confirmed_at on auth.users
for each row when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
execute function tree_do.require_invitation();
