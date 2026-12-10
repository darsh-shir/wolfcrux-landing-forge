create table public.wds_extra (symbol text primary key, eligible boolean not null default false, checked_at timestamptz);
alter table public.wds_extra enable row level security; -- no policies: only the edge function uses it
