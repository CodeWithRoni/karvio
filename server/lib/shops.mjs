// The shop list (control database) and creating a shop: its own PostgreSQL database with every migration.
import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import pg from 'pg';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {createPool, migrate} from './db.mjs';
import {initBilling} from './billing.mjs';

export const RESERVED = new Set(['www', 'api', 'app', 'admin', 'mail', 'smtp', 'ftp', 'static', 'cdn', 'status', 'docs', 'help', 'support', 'karvio']);
export const validSubdomain = s => typeof s === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(s) && !RESERVED.has(s);
export const dbNameFor = sub => 'karvio_shop_' + sub.replace(/-/g, '_');

const CONTROL_SQL = `
create table if not exists shops(
 subdomain text primary key,
 name text not null check (length(name) between 1 and 120),
 db_name text not null unique,
 status text not null default 'active' check (status in ('active','suspended')),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);`;

export async function initControl(control) { await control.query(CONTROL_SQL); await initBilling(control); }
export async function listShops(control) {
  return (await control.query('select subdomain, name, db_name, status, pause_reason, plan, paid_until, created_at from shops order by created_at')).rows;
}
export async function setStatus(control, sub, status) {
  const r = await control.query(`update shops set status=$2, pause_reason=case when $2='active' then null else 'manual' end, updated_at=now() where subdomain=$1`, [sub, status]);
  if (!r.rowCount) throw new Error(`No shop "${sub}"`);
}

/** A one-time key the owner types on the first-run screen to create the Administrator account. */
export function newSetupKey() { return randomBytes(24).toString('base64url').replace(/[_-]/g, 'x').slice(0, 32); }
const sha = s => createHash('sha256').update(s, 'utf8').digest('hex');
export async function setSetupKey(shopPool, key) {
  const r = await shopPool.query(`update karvio_private.runtime set setup_hash=$1 where id and not exists (select 1 from public."Users")`, [sha(key)]);
  if (!r.rowCount) throw new Error('This shop already has an Administrator account');
}

/** Create a shop: database, migrations, setup key. Returns { subdomain, db_name, setupKey }. */
export async function createShop({control, connection = {}, subdomain, name}) {
  if (!validSubdomain(subdomain)) throw new Error('Subdomain: 1-32 lower-case letters, digits or dashes, not a reserved name');
  if (!name || !String(name).trim()) throw new Error('Shop name required');
  const exists = await control.query('select 1 from shops where subdomain=$1', [subdomain]);
  if (exists.rowCount) throw new Error(`Shop "${subdomain}" already exists`);
  const dbName = dbNameFor(subdomain);
  // CREATE DATABASE cannot take parameters; the name is checked above (letters, digits, underscores only).
  await control.query(`create database ${pg.escapeIdentifier(dbName)} template template0 encoding 'UTF8'`);
  await control.query(`alter database ${pg.escapeIdentifier(dbName)} set timezone to 'UTC'`);
  const pool = createPool(dbName, {connection, max: 1});
  try {
    await migrate(pool);
    const setupKey = newSetupKey();
    await setSetupKey(pool, setupKey);
    await control.query('insert into shops(subdomain, name, db_name) values($1,$2,$3)', [subdomain, String(name).trim(), dbName]);
    await pool.end();
    return {subdomain, db_name: dbName, setupKey};
  } catch (e) {
    // Half-made: remove the database so the same shop can be created again.
    await pool.end().catch(() => {});
    await control.query(`drop database if exists ${pg.escapeIdentifier(dbName)}`).catch(() => {});
    throw e;
  }
}

/**
 * Remove a shop for good: a last copy of its database (backups/deleted-<shop>-<time>, removed with the other
 * copies after 7 days), its payments kept for the income history (moved to deleted_shops), its row (renewal
 * SMS records go with it) and its database. `beforeDrop` closes the server's own connections to it.
 * Returns {last_copy, database_removed}.
 */
export async function deleteShop({control, subdomain, by, backupDir = process.env.KARVIO_BACKUP_DIR || '/srv/karvio/backups', dump = dumpDatabase, beforeDrop = async () => {}}) {
  const shop = (await control.query('select subdomain, name, db_name, phone, plan, created_at from shops where subdomain=$1', [String(subdomain || '')])).rows[0];
  if (!shop) throw new Error('Shop not found');
  // The last copy first: without it nothing is removed.
  const stamp = new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const dir = path.join(backupDir, `deleted-${shop.subdomain}-${stamp}`);
  try {
    await fs.mkdir(dir, {recursive: true, mode: 0o700});
    await dump(shop.db_name, path.join(dir, shop.db_name + '.dump'));
  } catch (e) {
    await fs.rm(dir, {recursive: true, force: true}).catch(() => {});
    throw new Error('Could not make the last copy of this shop, so nothing was deleted: ' + String(e.message || e).slice(0, 160));
  }
  const client = await control.connect();
  try {
    await client.query('begin');
    const d = (await client.query(`insert into deleted_shops(subdomain, name, phone, plan, created_at, deleted_by, last_copy) values($1,$2,$3,$4,$5,$6,$7) returning id`,
      [shop.subdomain, shop.name, shop.phone, shop.plan, shop.created_at, by || null, dir])).rows[0];
    await client.query('update payments set deleted_shop=$2 where subdomain=$1 and deleted_shop is null', [shop.subdomain, d.id]);
    await client.query('delete from owner_resets where subdomain=$1', [shop.subdomain]);
    await client.query('delete from shops where subdomain=$1', [shop.subdomain]);
    await client.query('commit');
  } catch (e) { await client.query('rollback').catch(() => {}); throw e; }
  finally { client.release(); }
  // The shop is gone from the list; now its database.
  let removed = true;
  try {
    await beforeDrop(shop.subdomain);
    await control.query(`drop database if exists ${pg.escapeIdentifier(shop.db_name)} with (force)`);
  } catch (e) {
    removed = false;
    console.error('Deleted shop, but its database stayed', shop.db_name, e.message);
  }
  return {last_copy: dir, database_removed: removed};
}

/** pg_dump of one database (custom format), written next to the target and renamed when complete. */
export function dumpDatabase(dbName, file) {
  return new Promise((resolve, reject) => {
    execFile('pg_dump', ['-Fc', '-Z', '6', '-d', dbName, '-f', file + '.tmp'], {timeout: 10 * 60000, maxBuffer: 1 << 20}, async (err, _out, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message).trim().slice(0, 200)));
      try { await fs.rename(file + '.tmp', file); resolve(); } catch (e) { reject(e); }
    });
  });
}

/**
 * Forgotten Administrator password: a one-time key, valid 24 hours, stored hashed in the shop's own database.
 * The owner types it on the sign-in screen (Forgot password) with a new password. A new key replaces an old one.
 */
export const RESET_HOURS = 24;
export async function newOwnerResetKey({control, connection = {}, subdomain, by}) {
  const shop = (await control.query('select subdomain, db_name from shops where subdomain=$1', [String(subdomain || '')])).rows[0];
  if (!shop) throw new Error('Shop not found');
  const pool = createPool(shop.db_name, {connection, max: 1});
  try {
    const owner = await pool.query(`select 1 from public."Users" where lower(username)='admin' and role='admin'`);
    if (!owner.rowCount) throw new Error('This shop has no Administrator account yet. Give the owner a setup key instead.');
    const key = newSetupKey(), expires = Date.now() + RESET_HOURS * 3600e3;
    await pool.query(`insert into karvio_private.config(key, value, updated_at) values('owner_reset', $1, now())
      on conflict (key) do update set value=excluded.value, updated_at=now()`, [JSON.stringify({hash: sha(key), expires})]);
    await control.query(`update owner_resets set expires_at=now() where subdomain=$1 and used_at is null and expires_at > now()`, [shop.subdomain]);
    await control.query('insert into owner_resets(subdomain, created_by, expires_at) values($1,$2,to_timestamp($3/1000.0))', [shop.subdomain, by || null, expires]);
    return {reset_key: key, expires_at: new Date(expires).toISOString()};
  } finally { await pool.end().catch(() => {}); }
}

/** For the shop's API (handler ownerReset): is this the shop's current, unexpired reset key; use it up. */
export function ownerResetStore(pool, {onUsed = async () => {}} = {}) {
  const read = async () => {
    const r = await pool.query(`select value from karvio_private.config where key='owner_reset'`);
    try { return r.rowCount ? JSON.parse(r.rows[0].value) : null; } catch { return null; }
  };
  return {
    async check(key) {
      const v = await read();
      if (!v || !(Number(v.expires) > Date.now()) || typeof v.hash !== 'string') return false;
      const a = Buffer.from(sha(String(key)), 'hex'), b = Buffer.from(v.hash, 'hex');
      return a.length === b.length && timingSafeEqual(a, b);
    },
    async used(key) {
      const r = await pool.query(`delete from karvio_private.config where key='owner_reset' and value::jsonb->>'hash' = $1`, [sha(String(key))]);
      if (r.rowCount) await onUsed();
    },
  };
}
