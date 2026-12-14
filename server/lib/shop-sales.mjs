import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import {createPool} from './db.mjs';

const MAX_ROWS = 50000;
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
function validDay(value) {
  if (!dayPattern.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}
const money = value => Math.round((Number(value) || 0) * 100) / 100;

export async function shopSalesHistory(shop, options, {connection = {}} = {}) {
  const today = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Dhaka'}).format(new Date());
  const from = String(options.from || today.slice(0, 8) + '01');
  const to = String(options.to || today);
  if (!validDay(from) || !validDay(to) || from > to) throw new Error('Choose a valid sales date range');
  const query = String(options.query || '').trim().slice(0, 100).toLowerCase();
  const branch = String(options.branch || '').slice(0, 100);
  const pageSize = 20;
  const page = Math.max(1, Math.min(MAX_ROWS, Math.trunc(Number(options.page) || 1)));
  const pool = createPool(shop.db_name, {connection, max: 1});
  try {
    const db = await pool.connect();
    try {
      await db.query('begin isolation level repeatable read read only');
      await db.query("set local statement_timeout = '8s'");
      const read = async (sql, values = []) => (await db.query(sql, values)).rows;
      const bounded = async (sql, values) => {
        const rows = await read(sql + ' limit ' + (MAX_ROWS + 1), values);
        if (rows.length > MAX_ROWS) throw new Error('Too many sales records. Narrow the period or search for an invoice.');
        return rows;
      };
      const config = (await read(`select value from public."Settings" where key='branches'`))[0];
      let branches = [];
      try { branches = JSON.parse(config?.value || '[]'); } catch { /* legacy setting */ }
      if (!Array.isArray(branches)) branches = [];
      const main = branches.find(b => b.main && b.active) || branches.find(b => b.active);
      const names = new Map(branches.map(b => [b.id, b.name]));
      const sales = await bounded(`select s._position, s.id, s.invoice_no, s.date, s.customer_id, s.customer_name,
          s.total, s.paid, s.due, s.cost, s.profit, s.status, s.user_name,
          coalesce(nullif(b.cells->>2, ''), $5) as branch_id
        from public."Sales" s
        left join karvio_private.private_rows b on b.sheet='__KarvioBranchRows' and b.cells->>0='d|Sales|' || s.id
        where s.date between $1 and $2 and ($3='' or strpos(lower(s.invoice_no), $3)>0)
          and s.status='active' and ($4='' or coalesce(nullif(b.cells->>2, ''), $5)=$4)
        order by s.date desc, s._position desc`, [from, to, query, branch, main?.id || '']);
      const ids = [...new Set(sales.map(s => s.customer_id).filter(Boolean))];
      const tables = {Sales: sales};
      if (ids.length) {
        tables.Sales = await bounded(`select _position,id,customer_id,due,status from public."Sales"
          where customer_id=any($1::text[]) and status='active' order by _position`, [ids]);
        tables.Customers = await bounded(`select _position,id,opening_balance from public."Customers"
          where id=any($1::text[]) order by _position`, [ids]);
        tables.CustomerLedger = await bounded(`select _position,id,customer_id,type,ref_id,debit,credit,voided
          from public."CustomerLedger" where customer_id=any($1::text[]) and not voided order by _position`, [ids]);
        tables.SalesReturns = await bounded(`select _position,id,sale_id from public."SalesReturns"
          where customer_id=any($1::text[]) order by _position`, [ids]);
      }
      const {dues, collections} = createRuntime({tables, metadata: {}, compactRows: true}).invoiceReceipts();
      const rows = sales.map(s => ({
        id:s.id, invoice_no:s.invoice_no, date:s.date, customer:s.customer_name || 'Cash', staff:s.user_name,
        branch:names.get(s.branch_id) || 'Main Branch', total:money(s.total), cost:money(s.cost), profit:money(s.profit), paid:money(s.paid),
        collected:money(collections[s.id]), due:s.customer_id ? money(dues[s.id] ?? s.due) : money(s.due)
      }));
      const totals = rows.reduce((t,r) => ({
        sales:t.sales+r.total, cost:t.cost+r.cost, profit:t.profit+r.profit, received:t.received+r.paid+r.collected, due:t.due+r.due
      }), {sales:0,cost:0,profit:0,received:0,due:0});
      Object.keys(totals).forEach(k => { totals[k] = money(totals[k]); });
      const pages = Math.max(1, Math.ceil(rows.length/pageSize));
      const current = Math.min(page, pages);
      const visible = rows.slice((current-1)*pageSize, current*pageSize);
      const items = await read(`select sale_id,name,qty,unit,price,total from public."SaleItems"
        where sale_id=any($1::text[]) order by _position`, [visible.map(s => s.id)]);
      const bySale = new Map(visible.map(row => [row.id, []]));
      for (const {sale_id, ...item} of items) bySale.get(sale_id)?.push(item);
      await db.query('commit');
      return {from,to,branches:branches.map(({id,name}) => ({id,name})), page:current,pages,count:rows.length,totals,
        rows:visible.map(row => ({...row,items:bySale.get(row.id)}))};
    } catch (error) {
      await db.query('rollback').catch(() => {});
      throw error;
    } finally { db.release(); }
  } finally { await pool.end(); }
}
