-- ZERNIO-5045: the invites that wait for a person who signs in without the link. It only adds one function and changes no row.
-- Like the two functions of 0020 it runs as the tables' owner, before a workspace is known, so it is narrow: its argument is
-- a user, never an address, and it gives the open invites of that user's own verified address, whatever login proved it, and only what the
-- offer shows. Nobody can ask it whether another address has an invite. Only the web app's login may call it (db/roles.ts
-- grants it again on each run).
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE FUNCTION "madison_invites_of_person"(user_id text)
  RETURNS TABLE (id text, workspace_name text, inviter_name text, inviter_email text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    select i.id, coalesce(nullif(s.settings->'workspace'->>'name', ''), w.name), b.name, b.email, i.role
    from public.madison_auth_users u
    join public.madison_invites i on i.email = lower(u.email)
    join public.madison_workspaces w on w.id = i.workspace_id and w.status <> 'deleting'
    join public.madison_auth_users b on b.id = i.inviter_id
    left join public.madison_workspace_settings s on s.workspace_id = i.workspace_id
    where u.id = $1 and u.email_verified
      and i.status = 'pending' and i.expires_at > (now() at time zone 'utc')
      and not exists (select 1 from public.madison_members m where m.workspace_id = i.workspace_id and m.user_id = u.id)
    order by i.created_at desc, i.id
    limit 10
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "madison_invites_of_person"(text) FROM PUBLIC;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'madison_web') THEN
    GRANT EXECUTE ON FUNCTION "madison_invites_of_person"(text) TO madison_web;
  END IF;
END $$;
