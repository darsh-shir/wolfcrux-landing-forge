-- Dip Desk: Connors RSI positions share the WDS table and its 8 slots.
alter table public.wds_positions add column if not exists strategy text not null default 'WDS' check (strategy in ('WDS','Connors'));
-- connors_history.csv (329 backtest rows, book 'Connors') was imported into wds_history from outside the repo; the file is not in public or the bundle.
