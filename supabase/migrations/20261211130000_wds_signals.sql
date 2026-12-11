-- Dip Desk: keep every signal that qualified at a final close, forever.
-- Filled by a trigger on wds_scan, so the scanner code stays as written. Rows are never updated or deleted by the app.
create table if not exists public.wds_signals (
  session date not null,
  symbol text not null,
  book text not null,
  price numeric not null,
  ibs numeric,
  rsi2 numeric,
  wk numeric,
  atr numeric,
  model_bought boolean not null default false,
  saved_at timestamptz not null default now(),
  primary key (session, symbol)
);
alter table public.wds_signals enable row level security;
drop policy if exists "read signals" on public.wds_signals;
create policy "read signals" on public.wds_signals for select to authenticated
  using (exists (select 1 from public.wds_access a where a.user_id = auth.uid()));

create or replace function public.wds_keep_signals() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.result->>'preliminary', 'true') = 'false' then
    insert into public.wds_signals (session, symbol, book, price, ibs, rsi2, wk, atr, model_bought)
    select (new.result->>'session')::date, c->>'symbol', c->>'book', (c->>'price')::numeric, (c->>'ibs')::numeric,
           (c->>'rsi2')::numeric, (c->>'wk')::numeric, (c->>'atr')::numeric,
           exists (select 1 from jsonb_array_elements(coalesce(new.result->'open', '[]'::jsonb) || coalesce(new.result->'trades', '[]'::jsonb)) o
                   where o->>'symbol' = c->>'symbol' and o->>'bought' = new.result->>'session')
    from jsonb_array_elements(coalesce(new.result->'confirmed', '[]'::jsonb)) c
    on conflict (session, symbol) do nothing;
  end if;
  return new;
end $$;
revoke all on function public.wds_keep_signals() from public, anon, authenticated;

drop trigger if exists wds_keep_signals on public.wds_scan;
create trigger wds_keep_signals after insert or update on public.wds_scan
  for each row execute function public.wds_keep_signals();
