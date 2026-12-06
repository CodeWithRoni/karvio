-- Lifetime warranty: Karvio keeps "Lifetime" as 36500 days. Shops used 1500 days to mean lifetime, so products and
-- the warranty period list with exactly 1500 days become Lifetime. Invoices already sold are not changed.
update public."Products" set warranty_days = 36500 where warranty_days = 1500;
update public."WarrantyPeriods" set days = 36500, label = 'Lifetime'
  where days = 1500 and not exists (select 1 from public."WarrantyPeriods" w where w.days = 36500);
delete from public."WarrantyPeriods" where days = 1500;
-- Saved answers are thrown away: the next read sees the change.
update karvio_private.runtime set revision = revision + 1, updated_at = now() where id;
