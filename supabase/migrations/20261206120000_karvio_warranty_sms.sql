-- Warranty ending soon SMS (Settings → SMS settings) rides on the daily summary check: the same call now also runs
-- when only the warranty SMS is on. Same one-time code, same 17:00–23:45 Dhaka window; the API sends at most once a day.
create or replace function karvio_private.summary_tick() returns void language plpgsql security invoker set search_path='' as $$
declare url text; enabled text; warranty text; nonce text;
begin
 select value into enabled from public."Settings" where key='daily_summary_enabled';
 select value into warranty from public."Settings" where key='sms_on_warranty';
 if coalesce(enabled,'false') <> 'true' and coalesce(warranty,'false') <> 'true' then return; end if;
 select value into url from karvio_private.config where key='edge_endpoint';
 if url is null then return; end if;
 nonce := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
 insert into karvio_private.cron_nonces(nonce_hash,expires_at) values(encode(sha256(convert_to(nonce,'UTF8')),'hex'),now()+interval '5 minutes');
 perform net.http_post(url := url, body := jsonb_build_object('action','summary.tick','payload',jsonb_build_object('nonce',nonce)),
   headers := jsonb_build_object('Content-Type','application/json'), timeout_milliseconds := 20000);
end $$;
revoke all on function karvio_private.summary_tick() from public, anon, authenticated;
