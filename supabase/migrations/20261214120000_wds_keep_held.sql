-- Dip Desk: a stock you hold (open position) stays in the daily scans, so My positions keeps updating it,
-- even if it is outside the S&P 500 and the weekly pass would drop it. Scanner code unchanged.
create or replace function public.wds_hold_in_scan() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.sold is null then
    insert into public.wds_extra (symbol, eligible, checked_at) values (new.symbol, true, now())
    on conflict (symbol) do update set eligible = true;
  end if;
  return new;
end $$;
create or replace function public.wds_extra_keep_held() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not new.eligible and exists (select 1 from public.wds_positions p where p.symbol = new.symbol and p.sold is null) then
    new.eligible := true;
  end if;
  return new;
end $$;
revoke all on function public.wds_hold_in_scan() from public, anon, authenticated;
revoke all on function public.wds_extra_keep_held() from public, anon, authenticated;
drop trigger if exists wds_hold_in_scan on public.wds_positions;
create trigger wds_hold_in_scan after insert or update of symbol, sold on public.wds_positions
  for each row execute function public.wds_hold_in_scan();
drop trigger if exists wds_extra_keep_held on public.wds_extra;
create trigger wds_extra_keep_held before insert or update on public.wds_extra
  for each row execute function public.wds_extra_keep_held();
