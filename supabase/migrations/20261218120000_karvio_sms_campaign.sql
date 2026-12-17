create or replace function karvio_private.campaign_tick() returns void language plpgsql security invoker set search_path='' as $$
declare url text; nonce text; due text;
begin
 select value into due from public."Settings" where key='campaign_next';
 if coalesce(due,'')='' or due > to_char(now() at time zone 'Asia/Dhaka','YYYY-MM-DD"T"HH24:MI') then return; end if;
 select value into url from karvio_private.config where key='edge_endpoint';
 if url is null then return; end if;
 nonce := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
 insert into karvio_private.cron_nonces(nonce_hash,expires_at) values(encode(sha256(convert_to(nonce,'UTF8')),'hex'),now()+interval '5 minutes');
 perform net.http_post(url := url, body := jsonb_build_object('action','campaign.tick','payload',jsonb_build_object('nonce',nonce)),
   headers := jsonb_build_object('Content-Type','application/json'), timeout_milliseconds := 20000);
end $$;
revoke all on function karvio_private.campaign_tick() from public, anon, authenticated;

select cron.schedule('karvio-sms-campaign','* * * * *','select karvio_private.campaign_tick();');
