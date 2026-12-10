-- Dip Desk: every Saturday 14:00 UTC, pick which other (non S&P 500) stocks join the daily scans.
select cron.unschedule(jobid) from cron.job where jobname = 'wds-weekly';
select cron.schedule('wds-weekly', '0 14 * * 6', $$
  select net.http_post(
    url := 'https://xjehooaybtmxoxdomgit.supabase.co/functions/v1/wds-scan',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'wds_cron_secret')),
    body := '{"mode":"weekly","offset":0}'::jsonb,
    timeout_milliseconds := 10000)
$$);
