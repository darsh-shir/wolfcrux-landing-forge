-- Dip Desk: automatic scans. pg_cron calls wds-scan with {"mode":"auto"} Monday to Friday
-- at 19:32, 20:20, 20:32 and 21:20 UTC; the function skips the runs outside its New York windows.
-- The secret is read from Vault (name 'wds_cron_secret'); it is never stored in code.
create extension if not exists pg_net;

select cron.unschedule(jobid) from cron.job where jobname in ('wds-scan-32', 'wds-scan-20');

select cron.schedule('wds-scan-32', '32 19,20 * * 1-5', $$
  select net.http_post(
    url := 'https://xjehooaybtmxoxdomgit.supabase.co/functions/v1/wds-scan',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'wds_cron_secret')),
    body := '{"mode":"auto"}'::jsonb,
    timeout_milliseconds := 10000)
$$);

select cron.schedule('wds-scan-20', '20 20,21 * * 1-5', $$
  select net.http_post(
    url := 'https://xjehooaybtmxoxdomgit.supabase.co/functions/v1/wds-scan',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'wds_cron_secret')),
    body := '{"mode":"auto"}'::jsonb,
    timeout_milliseconds := 10000)
$$);
