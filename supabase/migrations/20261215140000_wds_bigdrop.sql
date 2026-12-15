-- Dip Desk: Big Drop joins WDS and Connors RSI (2026-12-15)
alter table public.wds_positions add column if not exists strategy text not null default 'WDS';
alter table public.wds_positions drop constraint if exists wds_positions_strategy_check;
alter table public.wds_positions add constraint wds_positions_strategy_check check (strategy in ('WDS','Connors','BigDrop'));
