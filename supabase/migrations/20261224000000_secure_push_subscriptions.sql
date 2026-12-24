-- Bind each browser push subscription to its authenticated (including anonymous) Supabase user.
alter table public.push_subscriptions
  add column if not exists user_id uuid references auth.users (id) on delete cascade;

create index if not exists push_subscriptions_user_id_idx
  on public.push_subscriptions (user_id);

-- Legacy rows have no proven owner and would block re-subscription through the endpoint primary key.
delete from public.push_subscriptions where user_id is null;

alter table public.push_subscriptions enable row level security;

-- Replace the original policies, which allowed unrestricted writes by both anon and authenticated roles.
drop policy if exists push_sub_insert on public.push_subscriptions;
drop policy if exists push_sub_update on public.push_subscriptions;
drop policy if exists push_sub_delete on public.push_subscriptions;
drop policy if exists push_sub_select on public.push_subscriptions;

revoke insert, update, delete on table public.push_subscriptions from anon;

create policy push_sub_select
  on public.push_subscriptions for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy push_sub_insert
  on public.push_subscriptions for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy push_sub_update
  on public.push_subscriptions for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy push_sub_delete
  on public.push_subscriptions for delete
  to authenticated
  using ((select auth.uid()) = user_id);
