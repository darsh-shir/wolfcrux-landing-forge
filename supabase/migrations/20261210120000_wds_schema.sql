create table public.wds_access (user_id uuid primary key references auth.users on delete cascade);
create table public.wds_state (symbol text primary key, book text not null, rows jsonb not null, updated_at timestamptz not null default now());
create table public.wds_scan (id int primary key check (id = 1), result jsonb not null, scanned_at timestamptz not null);
create table public.wds_history (symbol text not null, book text not null, bought date not null, buy_price numeric not null, atr numeric, sold date, sell_price numeric, days int, net_return numeric, exit_reason text, source text not null default 'backtest', primary key (symbol, bought));
create table public.wds_settings (user_id uuid primary key references auth.users on delete cascade, account_size numeric not null check (account_size > 0));
create table public.wds_positions (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users on delete cascade, symbol text not null, bought date not null, entry_price numeric not null check (entry_price > 0), atr numeric not null check (atr > 0), shares int not null check (shares > 0), sold date, sell_price numeric, created_at timestamptz not null default now());
alter table public.wds_access enable row level security; alter table public.wds_state enable row level security; alter table public.wds_scan enable row level security;
alter table public.wds_history enable row level security; alter table public.wds_settings enable row level security; alter table public.wds_positions enable row level security;
-- wds_access: a user may see only their own row; nobody can add themselves from the browser.
create policy "own access row" on public.wds_access for select to authenticated using (user_id = auth.uid());
create policy "read state" on public.wds_state for select to authenticated using (exists (select 1 from public.wds_access a where a.user_id = auth.uid()));
create policy "read scan" on public.wds_scan for select to authenticated using (exists (select 1 from public.wds_access a where a.user_id = auth.uid()));
create policy "read history" on public.wds_history for select to authenticated using (exists (select 1 from public.wds_access a where a.user_id = auth.uid()));
create policy "own settings" on public.wds_settings for all to authenticated using (user_id = auth.uid() and exists (select 1 from public.wds_access a where a.user_id = auth.uid())) with check (user_id = auth.uid() and exists (select 1 from public.wds_access a where a.user_id = auth.uid()));
create policy "own positions" on public.wds_positions for all to authenticated using (user_id = auth.uid() and exists (select 1 from public.wds_access a where a.user_id = auth.uid())) with check (user_id = auth.uid() and exists (select 1 from public.wds_access a where a.user_id = auth.uid()));
