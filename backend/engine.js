/**
 * ============================================================================
 *  Karvio — engine.js  (the ERP's business rules)
 *  Runs on Supabase: scripts/generate-supabase.cjs turns this file (with
 *  supabase/engine-overrides.txt) into supabase/functions/karvio-api/engine.mjs,
 *  where the Edge Function gives it its database (PostgreSQL) through a
 *  spreadsheet-like runtime. The same rules once ran on Google Apps Script.
 * ============================================================================
 *  Every request is:  POST  { action, token, payload }   (Content-Type: text/plain)
 *  Every response is: { ok:true, data } | { ok:false, error }
 * ============================================================================
 */

var APP_VERSION = '1.4.0';
// Your Karvio database spreadsheet. Lets this script also run as a standalone project.
var DEFAULT_SHEET_ID = ''; // Standalone Apps Script users must explicitly configure SHEET_ID.
var SESSION_TTL = 21600; // 6 hours (CacheService maximum)
var CASH_SALE_NAME = 'Cash'; // sales without a customer profile (older data says "Walk-in")
var SESSION_REFRESH_MS = 15 * 60 * 1000; // extend an active session at most once per 15 minutes
var API_CAPABILITIES = { idempotency: true, durableRecovery: true, credentialSessions: true, purchaseDuePayment: true, saleDuePayment: true };

/* ---------------------------------------------------------------------------
 *  SHEET SCHEMA  —  "column" or "column:type"   (types: s=text, n=number, b=boolean)
 * ------------------------------------------------------------------------- */
var SCHEMA = {
  Users:               'id,name,username,password_hash,salt,role,active:b,created_at,access_limit:b,access_from,access_to,access_days,phone',
  Settings:            'key,value',
  Accounts:            'id,name,type,number,opening_balance:n,active:b,created_at',
  AccountTxns:         'id,date,account_id,direction,amount:n,ref_type,ref_id,note,user,voided:b',
  Categories:          'id,name,parent_id',
  Brands:              'id,name',
  WarrantyPeriods:     'id,label,days:n',
  Units:               'id,name,label,decimal:b',
  Products:            'id,sku,barcode,name,category_id,subcategory_id,brand_id,unit,roll_length:n,cost_price:n,sale_price:n,wholesale_price:n,stock:n,low_stock:n,has_warranty:b,warranty_type,warranty_days:n,active:b,created_at,service:b,description',
  SerialItems:         'id,product_id,serial,purchase_id,sale_id,status,cost:n,created_at',
  Customers:           'id,name,phones,addresses,opening_balance:n,note,active:b,created_at,link_id',
  Suppliers:           'id,name,phones,address,opening_balance:n,note,active:b,created_at,link_id',
  Purchases:           'id,invoice_no,date,supplier_id,supplier_name,subtotal:n,discount:n,total:n,paid:n,due:n,note,status,user,created_at,payments,cancel_reason,supplier_invoice',
  PurchaseItems:       'id,purchase_id,product_id,name,unit,qty:n,cost:n,total:n,serials,valuation',
  Sales:               'id,invoice_no,date,customer_id,customer_name,subtotal:n,discount:n,total:n,paid:n,credit_used:n,due:n,cost:n,profit:n,note,status,user_id,user_name,created_at,payments,cancel_reason,next_payment_date,balance_snapshot',
  SaleItems:           'id,sale_id,product_id,name,unit,qty:n,price:n,cost:n,total:n,serials,warranty_type,warranty_days:n,warranty_expiry',
  SalesReturns:        'id,return_no,date,sale_id,invoice_no,customer_id,customer_name,type,total:n,cost:n,refund:n,refund_account_id,note,status,user,created_at,cancel_reason',
  SalesReturnItems:    'id,return_id,sale_item_id,product_id,name,qty:n,price:n,cost:n,total:n,serials,valuation',
  PurchaseReturns:     'id,return_no,date,purchase_id,invoice_no,supplier_id,supplier_name,total:n,received:n,account_id,note,status,user,created_at,cancel_reason',
  PurchaseReturnItems: 'id,return_id,purchase_item_id,product_id,name,qty:n,cost:n,total:n,serials,valuation',
  Expenses:            'id,date,category,amount:n,account_id,note,user,status,created_at,cancel_reason',
  CustomerLedger:      'id,date,customer_id,type,ref_id,ref_no,debit:n,credit:n,note,voided:b',
  SupplierLedger:      'id,date,supplier_id,type,ref_id,ref_no,debit:n,credit:n,note,voided:b',
  WarrantyClaims:      'id,claim_no,date,serial,sale_id,invoice_no,product_id,product_name,customer_id,customer_name,phone,issue,expiry,in_warranty:b,status,vendor,log,delivered_date,updated_at,replacement',
  ItemEvents:          'id,ts,serial,product_id,product_name,event,ref_type,ref_id,ref_no,party,qty:n,amount:n,note,user',
  SmsLog:              'id,ts,phone,message,status,response',
  InvoiceLinks:        'id,token_hash,sale_id,created_at,expires_at',
  AuditLog:            'id,ts,user,action,detail',
  Repairs:             'id,job_no,date,customer_id,customer_name,phone,device,serial,problem,accessories,technician_id,technician_name,estimate:n,charge:n,advance:n,parts,status,note,sale_id,invoice_no,ready_date,delivered_date,cancel_reason,log,user,created_at,updated_at,result_note,result_by,result_at,alert_seen:b,alert_seen_by'
};

/* ---------------------------------------------------------------------------
 *  PERMISSIONS  (Admin = everything. Manager / Sales are editable in the UI.)
 * ------------------------------------------------------------------------- */
var PERMS = {
  'pos':          'POS — create sales, quick-add customers',
  'pos.cost':     'POS — Show product cost',
  'pos.invoice_search': 'POS — Search invoices',
  'sales.all':    'View sales made by other staff',
  'sales.return': 'Sales return & exchange',
  'purchase':     'Purchases & purchase returns',
  'products':     'Create / edit products',
  'cost':         'See cost price & profit margins',
  'customers':    'Customer directory, ledger & due collection',
  'suppliers':    'Supplier directory, ledger & payments',
  'accounts':     'Bank / MFS / cash accounts',
  'expenses':     'Daily expenses',
  'warranty':     'Warranty claims',
  'repairs':      'Repair jobs (job cards, parts, delivery)',
  'service':      'Service jobs (field work: give to technicians, complete with an invoice)',
  'reports':      'Reports hub & full dashboard',
  'cancel':       'Cancel / reverse transactions',
  'campaign':     'SMS Campaign — customer contacts, scheduling and sending',
  'users':        'User management',
  'settings':     'System settings',
  'customers.view': 'Customers — see the list',
  'collect':      'Collect due payments from customers',
  'products.view': 'Products — see the list, prices and warranty',
  'stock.qty':    'See stock quantities (off: only In stock / Out of stock)',
  'barcodes':     'Barcode labels',
  'repairs.all':  'Repairs — every job (off: only their own jobs)',
  'service.all':  'Service — every job (off: only their own jobs)',
  'dash.money':   'Dashboard — sales amounts, chart and history',
  'dash.top':     'Dashboard — top selling products',
  'dash.lowstock': 'Dashboard — low stock list',
  'staff_salary': 'Staff & salary — attendance, advances and the salary sheet',
  'buy_back':     'Buy back — buy used phones and serial items from customers'
};
var DEFAULT_ROLE_PERMS = {
  manager: ['pos','sales.all','sales.return','purchase','products','cost','customers','suppliers','accounts','expenses','warranty','repairs','service','reports',
    'customers.view','collect','products.view','stock.qty','barcodes','repairs.all','service.all','dash.money','dash.top','dash.lowstock'],
  sales:   ['pos','warranty','customers.view','products.view','stock.qty','barcodes','repairs.all','service.all','dash.money','dash.top','dash.lowstock'],
  technician: ['repairs','service','products.view','stock.qty','repairs.all']
};
/** Permissions added after shops had already saved their role settings: such a shop gets them with the role defaults. */
var PERMS_ADDED_LATER = ['service','customers.view','collect','products.view','stock.qty','barcodes','repairs.all','service.all','dash.money','dash.top','dash.lowstock'];
var STAFF_ROLES = ['manager', 'sales', 'technician'];

/* ============================================================================
 *  1. DATABASE LAYER
 * ========================================================================== */
var _mem = {}; // per-execution cache
var _txn = null; // staged business rows; the durable journal is written before any data row
var _maintenance = false; // a full-table reset/restore has its own durable before-images
var JOURNAL_SHEET = '__KarvioTxnJournal';
var RECEIPT_SHEET = '__KarvioRequestReceipts';

function TZ_()    { return Session.getScriptTimeZone() || 'Asia/Dhaka'; }
function uid_()   { return Utilities.getUuid().replace(/-/g, '').slice(0, 12); }
function now_()   { return Utilities.formatDate(new Date(), TZ_(), "yyyy-MM-dd'T'HH:mm:ss"); }
function today_() { return Utilities.formatDate(new Date(), TZ_(), 'yyyy-MM-dd'); }
function fail_(m) { throw new Error(m); }
function num_(v)  { var n = Number(v); return isFinite(n) ? n : 0; }
function round_(n, d) {
  var v = Number(n) || 0, places = d == null ? 2 : d;
  if (!isFinite(v)) return v;
  // Shift decimal digits instead of multiplying a binary float (1.005 * 100 < 100.5).
  // Keep Math.round's existing tie direction, including negative ledger balances.
  var p = String(v).split('e'), shifted = Number(p[0] + 'e' + ((Number(p[1]) || 0) + places));
  if (!isFinite(shifted)) return v;
  var r = String(Math.round(shifted)).split('e');
  return Number(r[0] + 'e' + ((Number(r[1]) || 0) - places));
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function indexBy_(arr, key) { var m = {}; arr.forEach(function (x) { m[x[key || 'id']] = x; }); return m; }
function parseList_(s) { return String(s || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean); }
function inRange_(d, from, to) { d = String(d || '').slice(0, 10); return (!from || d >= from) && (!to || d <= to); }

function cols_(name) {
  if (!SCHEMA[name]) fail_('Unknown sheet: ' + name);
  return SCHEMA[name].split(',').map(function (s) { var p = s.split(':'); return { k: p[0], t: p[1] || 's' }; });
}

function ss_() {
  if (_mem.__ss) return _mem.__ss;
  var id = PropertiesService.getScriptProperties().getProperty('SHEET_ID') || DEFAULT_SHEET_ID;
  _mem.__ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!_mem.__ss) fail_('Spreadsheet not found. Run setupDatabase() first.');
  return _mem.__ss;
}

function createSheet_(ss, name) {
  var cs = cols_(name);
  var sh = ss.insertSheet(name);
  sh.getRange(1, 1, 1, cs.length).setValues([cs.map(function (c) { return c.k; })])
    .setFontWeight('bold').setBackground('#e8eefc');
  sh.setFrozenRows(1);
  var rows = sh.getMaxRows();
  cs.forEach(function (c, i) { if (c.t === 's') sh.getRange(1, i + 1, rows, 1).setNumberFormat('@'); });
  return sh;
}

function sheet_(name) {
  var ss = ss_();
  var sh = ss.getSheetByName(name);
  if (!sh) return createSheet_(ss, name);
  // Append new schema columns without overwriting existing rows or changing their order.
  if (!_mem['__schema_' + name]) {
    var cs = cols_(name);
    if (sh.getMaxColumns && sh.getMaxColumns() < cs.length)
      sh.insertColumnsAfter(sh.getMaxColumns(), cs.length - sh.getMaxColumns());
    var headers = sh.getRange(1, 1, 1, cs.length).getValues()[0];
    cs.forEach(function (c, i) {
      if (!headers[i]) {
        sh.getRange(1, i + 1).setValue(c.k).setFontWeight('bold');
        // text columns stay plain text, so "09:30" or "00123" are not turned into a time or a number
        if (c.t === 's' && sh.getMaxRows) sh.getRange(1, i + 1, sh.getMaxRows(), 1).setNumberFormat('@');
      }
      else if (headers[i] !== c.k) fail_('Unexpected column in ' + name + ': ' + headers[i]);
    });
    _mem['__schema_' + name] = true;
  }
  return sh;
}

function cast_(v, t) {
  if (t === 'n') { var n = Number(v); return isFinite(n) ? n : 0; }
  if (t === 'b') return v === true || v === 'TRUE' || v === 'true' || v === 1 || v === '1';
  if (v instanceof Date) {
    var full = v.getHours() || v.getMinutes() || v.getSeconds();
    return Utilities.formatDate(v, TZ_(), full ? "yyyy-MM-dd'T'HH:mm:ss" : 'yyyy-MM-dd');
  }
  return v === null || v === undefined ? '' : String(v);
}
function ser_(v, t) {
  if (t === 'n') return round_(v, 4);
  if (t === 'b') return v === true || v === 'TRUE' || v === 'true';
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}

/** Read a whole sheet as an array of objects (cached per execution). */
function all_(name) {
  if (_mem[name]) return _mem[name];
  var cs = cols_(name), sh = sheet_(name), last = dataLastRow_(name), rows = [];
  if (last > 1) {
    var vals = dataValues_(name, 2, last - 1, cs.length);
    vals.forEach(function (r, i) {
      if (r[0] === '' || r[0] === null) return;
      var o = { _row: i + 2 };
      cs.forEach(function (c, j) { o[c.k] = cast_(r[j], c.t); });
      cashSaleName_(name, o);
      // Older invoices rounded profit independently. Derive it from the stored currency totals.
      if (name === 'Sales') o.profit = round_(num_(o.total) - num_(o.cost));
      rows.push(o);
    });
  }
  _mem[name] = rows;
  return rows;
}

/** Older cash sales were saved as "Walk-in"; every screen, report and print shows them as "Cash". */
function cashSaleName_(table, o) {
  if ((table === 'Sales' || table === 'SalesReturns' || table === 'WarrantyClaims') && !o.customer_id && o.customer_name === 'Walk-in') o.customer_name = CASH_SALE_NAME;
  else if (table === 'ItemEvents' && o.party === 'Walk-in' && (o.ref_type === 'sale' || o.ref_type === 'sreturn' || o.ref_type === 'claim')) o.party = CASH_SALE_NAME;
}
/** The real sheet is untouched until the complete row plan has been durably prepared. */
function flush_() { if (SpreadsheetApp.flush) SpreadsheetApp.flush(); }
function dataLastRow_(name) {
  var last = sheet_(name).getLastRow();
  if (_txn) Object.keys(_txn.rows).forEach(function (k) { var r = _txn.rows[k]; if (r.table === name) last = Math.max(last, r.row); });
  return last;
}
function dataValues_(name, start, height, width) {
  var sh = sheet_(name), actual = Math.max(0, Math.min(height, sh.getLastRow() - start + 1));
  var rows = actual ? sh.getRange(start, 1, actual, width).getValues() : [];
  while (rows.length < height) rows.push(Array(width).fill(''));
  if (_txn) rows = rows.map(function (row, i) { var r = _txn.rows[name + '|' + (start + i)]; return r ? r.after.slice(0, width) : row; });
  return rows;
}
function ensureRows_(sh, last) {
  if (sh.getMaxRows && sh.insertRowsAfter && last > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), last - sh.getMaxRows());
}
function writeRows_(name, start, column, values) {
  if (name === 'SalesReturns') delete _mem.__returnProfits;
  var sh = sheet_(name), width = cols_(name).length;
  if (!_txn) { ensureRows_(sh, start + values.length - 1); sh.getRange(start, column, values.length, values[0].length).setValues(values); return; }
  values.forEach(function (cells, i) {
    var row = start + i, key = name + '|' + row, op = _txn.rows[key];
    if (!op) {
      var old = row <= sh.getLastRow() ? sh.getRange(row, 1, 1, width).getValues()[0] : Array(width).fill('');
      op = _txn.rows[key] = { table: name, row: row, before: old.slice(), after: old.slice() };
    }
    cells.forEach(function (v, j) { op.after[column - 1 + j] = v; });
  });
}
function privateSheet_(name) {
  var ss = ss_(), sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); if (sh.hideSheet) sh.hideSheet(); }
  return sh;
}
function journalCell_(value) { return value instanceof Date ? { __karvioDate: value.toISOString() } : value; }
function restoreCell_(value) { return value && typeof value === 'object' && value.__karvioDate ? new Date(value.__karvioDate) : value; }
function planText_(plan) {
  var copy = Object.assign({}, plan, { rows: plan.rows.map(function (r) {
    return { table: r.table, row: r.row, before: r.before.map(journalCell_), after: r.after.map(journalCell_) };
  }) });
  if (plan.tables) copy.tables = plan.tables.map(function (t) {
    return { name: t.name, width: t.width, values: t.values.map(function (row) { return row.map(journalCell_); }) };
  });
  return JSON.stringify(copy);
}
function textDigest_(text) { return hash_('karvio-journal-v1', text); }
function chunks_(text) { var out = []; for (var i = 0; i < text.length; i += 30000) out.push(text.slice(i, i + 30000)); return out.length ? out : ['']; }
function readJournal_() {
  var sh = privateSheet_(JOURNAL_SHEET), raw = sh.getRange(1, 1).getValues()[0][0];
  if (!raw) return null;
  var meta; try { meta = JSON.parse(raw); } catch (e) { fail_('Recovery required: transaction journal header is invalid'); }
  if (meta.state === 'EMPTY' || meta.state === 'BUILDING') return { sh: sh, meta: meta, plan: null };
  if (!meta.parts || meta.parts > 100000) fail_('Recovery required: transaction journal is incomplete');
  var text = sh.getRange(2, 1, meta.parts, 1).getValues().map(function (r) { return String(r[0]).slice(2); }).join('');
  if (textDigest_(text) !== meta.digest) fail_('Recovery required: transaction journal checksum mismatch');
  return { sh: sh, meta: meta, plan: JSON.parse(text) };
}
/** True when no transaction is in progress or waiting for recovery (read without the lock). */
function journalClean_() {
  try { var raw = privateSheet_(JOURNAL_SHEET).getRange(1, 1).getValues()[0][0]; return !raw || JSON.parse(raw).state === 'EMPTY'; }
  catch (e) { return false; }
}
function journalState_(sh, meta) { sh.getRange(1, 1).setValue(JSON.stringify(meta)); flush_(); }
function applyPlan_(plan, side) {
  // Row plans are independent (deletions are tombstones), so contiguous rows can be batched.
  var rows = plan.rows.slice().sort(function (a, b) { return a.table < b.table ? -1 : a.table > b.table ? 1 : a.row - b.row; });
  for (var i = 0; i < rows.length;) {
    var first = rows[i], values = [first[side].map(restoreCell_)], next = i + 1;
    while (next < rows.length && values.length < 100 && rows[next].table === first.table && rows[next].row === first.row + values.length && rows[next][side].length === values[0].length) {
      values.push(rows[next][side].map(restoreCell_)); next++;
    }
    var sh = sheet_(first.table); ensureRows_(sh, first.row + values.length - 1);
    sh.getRange(first.row, 1, values.length, values[0].length).setValues(values); i = next;
  }
  flush_();
}
/** Receipts are append-only; a footer is committed only after all response chunks flush. */
function findReceipt_(key) {
  if (!key) return null;
  var sh = privateSheet_(RECEIPT_SHEET), last = sh.getLastRow();
  if (!last) return null;
  var keys = sh.getRange(1, 1, last, 2).getValues();
  for (var i = keys.length - 1; i >= 0; i--) if (keys[i][0] === key && keys[i][1] === 'complete') {
    var meta = JSON.parse(sh.getRange(i + 1, 3).getValues()[0][0]);
    // The parts sit right above their footer; old receipts are pruned from the top, so never trust meta.start.
    var text = sh.getRange(i + 1 - meta.parts, 3, meta.parts, 1).getValues().map(function (r) { return String(r[0]).slice(2); }).join('');
    if (textDigest_(text) !== meta.digest) fail_('Recovery required: saved request receipt is incomplete');
    return { meta: meta, data: JSON.parse(text) };
  }
  return null;
}
function saveReceipt_(plan, result, replace) {
  if (!plan.request || !plan.request.key) return;
  var prior = findReceipt_(plan.request.key);
  if (prior && !replace) return;
  var text = JSON.stringify(result), parts = chunks_(text), sh = privateSheet_(RECEIPT_SHEET), start = sh.getLastRow() + 1;
  ensureRows_(sh, start + parts.length);
  sh.getRange(start, 1, parts.length, 3).setValues(parts.map(function (part) { return [plan.request.key, 'part', 'J:' + part]; })); flush_();
  var meta = Object.assign({}, plan.request, { start: start, parts: parts.length, digest: textDigest_(text), transaction: plan.id, saved_at: Date.now() });
  sh.getRange(start + parts.length, 1, 1, 3).setValues([[plan.request.key, 'complete', JSON.stringify(meta)]]); flush_();
}
/**
 * Request receipts only protect retries of a request that was just sent, so keep RECEIPT_KEEP_DAYS of them.
 * Receipts are appended in time order: the old ones are one block at the top of the sheet.
 * Receipts from before saved_at existed are removed RECEIPT_KEEP_DAYS after the first prune.
 */
var RECEIPT_KEEP_DAYS = 7;
function pruneReceipts_() {
  var props = PropertiesService.getScriptProperties(), nowMs = Date.now(), cutoff = nowMs - RECEIPT_KEEP_DAYS * 864e5;
  var legacySince = Number(props.getProperty('receipts_legacy_since') || 0);
  if (!legacySince) { props.setProperty('receipts_legacy_since', String(nowMs)); legacySince = nowMs; }
  var sh = privateSheet_(RECEIPT_SHEET), last = sh.getLastRow();
  if (!last) return 0;
  var rows = sh.getRange(1, 1, last, 3).getValues(), cut = 0;
  for (var i = 0; i < rows.length; i++) {
    if (rows[i][1] !== 'complete') continue;
    var meta = null; try { meta = JSON.parse(rows[i][2]); } catch (e) {}
    var at = meta && meta.saved_at ? Number(meta.saved_at) : legacySince;
    if (at >= cutoff) break;
    cut = i + 1;
  }
  if (!cut) return 0;
  if (sh.deleteRows) sh.deleteRows(1, cut); else for (var k = 0; k < cut; k++) sh.deleteRow(1);
  flush_();
  return cut;
}
function recoverJournal_() {
  var j = readJournal_();
  if (!j || j.meta.state === 'EMPTY') return;
  if (j.meta.state === 'PREPARED') {
    if (j.plan.tables) restoreTables_(j.plan.tables);
    else applyPlan_(j.plan, 'before'); // repeatable even if a prior recovery was interrupted
  }
  else if (j.meta.state === 'COMMITTED') saveReceipt_(j.plan, j.plan.result, false);
  else if (j.meta.state !== 'BUILDING') fail_('Recovery required: unknown transaction state');
  journalState_(j.sh, { state: 'EMPTY' });
  _mem = {};
}
function preparePlan_(plan) {
  var sh = privateSheet_(JOURNAL_SHEET), text = planText_(plan), parts = chunks_(text);
  // BUILDING is safe to discard: no business row is applied before PREPARED flushes.
  journalState_(sh, { state: 'BUILDING', id: plan.id });
  ensureRows_(sh, parts.length + 1);
  sh.getRange(2, 1, parts.length, 1).setValues(parts.map(function (part) { return ['J:' + part]; })); flush_();
  var meta = { state: 'PREPARED', id: plan.id, parts: parts.length, digest: textDigest_(text) };
  journalState_(sh, meta);
  return { sh: sh, meta: meta };
}
function commitPlan_(plan) {
  var prepared = preparePlan_(plan), sh = prepared.sh, meta = prepared.meta;
  applyPlan_(plan, 'after');
  meta.state = 'COMMITTED'; journalState_(sh, meta);
}
function requestInfo_(req, user) {
  var id = req.request_id || (req.payload && req.payload.request_id);
  if (!id) return null; // old clients still work; current clients always send a request key
  if (!/^[A-Za-z0-9_-]{12,160}$/.test(String(id))) fail_('Invalid request ID');
  return { key: 'r_' + textDigest_((user ? user.id : 'public') + '|' + req.action + '|' + id), payload: textDigest_(JSON.stringify(req.payload || {})), action: req.action, user: user ? user.id : 'public', branch: _branch || '' };
}
function retryError_(message) { var e = new Error(message); e.retryable = true; e.uncertain = true; return e; }

function insertMany_(name, objs) {
  if (!objs.length) return [];
  var cs = cols_(name), sh = sheet_(name);
  var start = Math.max(dataLastRow_(name), 1) + 1;
  objs.forEach(function (o) { if (!o.id) o.id = uid_(); });
  if (_branch) branchOnInsert_(name, objs);
  writeRows_(name, start, 1, objs.map(function (o) { return cs.map(function (c) { return ser_(o[c.k], c.t); }); }));
  var out = objs.map(function (o, i) {
    var full = { _row: start + i };
    cs.forEach(function (c) { full[c.k] = cast_(ser_(o[c.k], c.t), c.t); });
    return full;
  });
  if (_mem[name]) out.forEach(function (f) { _mem[name].push(f); });
  return out;
}
function insert_(name, obj) { return insertMany_(name, [obj])[0]; }

function update_(name, id, patch) {
  var r = all_(name).filter(function (x) { return x.id === id; })[0];
  if (!r) fail_(name + ' record not found');
  if (name === 'Products' && patch.stock !== undefined && num_(patch.stock) < num_(r.stock)) {
    var held = repairReservations_(_mem.__repairDelivery).qty[id] || 0;
    if (num_(patch.stock) < held - 1e-9) fail_('Stock is reserved for open repair jobs: ' + r.name + ' (' + held + ')');
  }
  if (name === 'SerialItems' && r.status === 'in_stock' && patch.status && patch.status !== 'in_stock' && repairReservations_(_mem.__repairDelivery).serial[id])
    fail_('Serial is reserved for an open repair job: ' + r.serial);
  if (_branch) branchOnUpdate_(name, r, patch);
  var cs = cols_(name);
  cs.forEach(function (c) { if (patch.hasOwnProperty(c.k)) r[c.k] = cast_(ser_(patch[c.k], c.t), c.t); });
  writeRows_(name, r._row, 1, [cs.map(function (c) { return ser_(r[c.k], c.t); })]);
  return r;
}

function remove_(name, id) {
  var r = all_(name).filter(function (x) { return x.id === id; })[0];
  if (!r) fail_(name + ' record not found');
  // Tombstones keep physical row addresses stable for interrupted transaction recovery.
  writeRows_(name, r._row, 1, [cols_(name).map(function () { return ''; })]);
  delete _mem[name];
}

function withLock_(fn, write, request, waitMs) {
  var lock = LockService.getScriptLock();
  // Public requests wait only briefly, so a flood of them cannot keep the shop's own saves waiting.
  if (waitMs && lock.tryLock) { if (!lock.tryLock(waitMs)) { var busy = new Error('Karvio is busy right now. Please try again in a moment.'); busy.retryable = true; throw busy; } }
  else lock.waitLock(28000);
  var plan = null, staged = null, result, committed = false;
  try {
    try { recoverJournal_(); } catch (e) { throw retryError_('Recovery required before continuing: ' + e.message); }
    _mem = {};
    if (!write) return fn();
    _txn = staged = { rows: {}, sms: [] };
    result = fn();
    var info = request && request();
    // A replay is resolved by the router before running any business function.
    dailyLinkCleanup_();
    plan = { version: 1, id: Utilities.getUuid(), rows: Object.keys(staged.rows).map(function (key) { return staged.rows[key]; }), result: result, request: info };
    _txn = null;
    try { commitPlan_(plan); committed = true; }
    catch (error) {
      // If the final write succeeded but its acknowledgement was lost, never undo a committed sale.
      try { var j = readJournal_(); committed = !!j && j.meta.state === 'COMMITTED' && j.meta.id === plan.id; }
      catch (readError) { throw retryError_('Save outcome is not yet confirmed. Retry the same request: ' + error.message); }
      if (!committed) {
        try { recoverJournal_(); } catch (recoveryError) { throw retryError_('Recovery is pending. Retry the same request: ' + recoveryError.message); }
        throw error;
      }
    }
    // A committed journal itself is a durable receipt until its append-only copy succeeds.
    try { saveReceipt_(plan, result, false); } catch (receiptError) { return result; }
    try { journalState_(privateSheet_(JOURNAL_SHEET), { state: 'EMPTY' }); } catch (clearError) { return result; }
    dailyReceiptPrune_();
    staged.sms.forEach(function (job) {
      try {
        var delivered = sendSms_(job.phone, job.message, job.logMessage, job.campaignLog);
        Object.keys(job.result).forEach(function (k) { delete job.result[k]; });
        Object.assign(job.result, delivered);
        if (job.linkId && (delivered.status === 'failed' || delivered.status === 'skipped')) removeLink_(job.linkId);
      } catch (smsError) { Object.assign(job.result, { ok: false, status: 'unknown', response: 'Sale saved; SMS delivery could not be confirmed. Check SMS log before resending.' }); }
    });
    if (staged.sms.length) try { saveReceipt_(plan, result, true); } catch (smsReceiptError) {}
    return result;
  } finally { _txn = null; if (!committed) _mem = {}; lock.releaseLock(); }
}

/* ---- Settings (key / value sheet) ---- */
function settingsMap_() {
  if (_mem.__settings) return _mem.__settings;
  var sh = sheet_('Settings'), last = dataLastRow_('Settings'), m = {};
  if (last > 1) dataValues_('Settings', 2, last - 1, 2).forEach(function (r) {
    if (r[0] !== '') m[String(r[0])] = r[1] === undefined || r[1] === null ? '' : String(r[1]);
  });
  _mem.__settings = m;
  return m;
}
function getSetting_(k, def) {
  var m = settingsMap_();
  return (m.hasOwnProperty(k) && m[k] !== '') ? m[k] : (def === undefined ? '' : def);
}
function setSetting_(k, v) {
  var sh = sheet_('Settings'), last = dataLastRow_('Settings'), row = -1;
  if (last > 1) dataValues_('Settings', 2, last - 1, 2).forEach(function (r, i) { if (String(r[0]) === k) row = i + 2; });
  if (row < 0) writeRows_('Settings', Math.max(last, 1) + 1, 1, [[k, String(v)]]); else writeRows_('Settings', row, 2, [[String(v)]]);
  settingsMap_()[k] = String(v);
}
function nextNo_(key, prefix) {
  var n = Number(getSetting_(key, '0')) + 1;
  setSetting_(key, n);
  return prefix + String(n).padStart(6, '0');
}

/* ============================================================================
 *  2. SETUP  (run once)
 * ========================================================================== */
function setupDatabase() {
  var ss = null;
  try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) {}
  ss = ss || ss_();
  PropertiesService.getScriptProperties().setProperty('SHEET_ID', ss.getId());
  _mem.__ss = ss;
  try { if (Session.getScriptTimeZone() !== 'Asia/Dhaka') ss.setSpreadsheetTimeZone('Asia/Dhaka'); } catch (e) {}

  Object.keys(SCHEMA).forEach(function (name) { sheet_(name); });
  var def = ss.getSheetByName('Sheet1');
  if (def && ss.getSheets().length > 1 && def.getLastRow() === 0) ss.deleteSheet(def);

  var defaults = {
    shop_name: 'My Computer Shop', shop_phone: '', shop_address: '', shop_footer: 'Thank you for your business!',
    currency: 'Tk', invoice_prefix: 'INV-', receipt_width: '80', low_stock_default: '5',
    expense_categories: JSON.stringify(['Electricity', 'Internet', 'Food', 'Transport', 'Rent', 'Salary', 'Maintenance', 'Other']),
    sms_enabled: 'false', pos_sms_default: 'false', sms_method: 'GET',
    sms_url: 'https://sms.mram.com.bd/smsapi?api_key={api_key}&type={sms_type}&contacts={number}&senderid={sender_id}&msg={message}&label=transactional',
    sms_body: '', sms_body_type: 'form', sms_api_key: '', sms_sender_id: '', sms_number_format: 'intl', sms_headers: '',
    sms_template: 'Dear {name}, thank you for shopping at {shop}. Items: {items}. Invoice {invoice}, Total {total}, Paid {paid}, Due {due}. View: {link}',
    sms_invoice_link: 'true', invoice_link_base: DEFAULT_LINK_BASE,
    sms_repair_template: 'Dear {name}, your {device} (Job {job}) is ready at {shop}. Charge {total}, Advance {advance}, Due {due}.',
    sms_technician_template: '{technician}, new repair job {job} for you: {device} - {problem}. Customer {name} {phone}. {shop}',
    sms_quote_template: DEFAULT_QUOTE_SMS,
    sms_due_template: DEFAULT_DUE_SMS
  };
  Object.keys(defaults).forEach(function (k) { if (getSetting_(k, null) === null) setSetting_(k, defaults[k]); });
  // getSetting_ returns '' for blanks; make sure all keys exist
  Object.keys(defaults).forEach(function (k) { if (!settingsMap_().hasOwnProperty(k)) setSetting_(k, defaults[k]); });

  if (!all_('Users').length) {
    var salt = uid_();
    insert_('Users', { name: 'Administrator', username: 'admin', salt: salt, password_hash: pwHash_(salt, 'admin123'), role: 'admin', active: true, created_at: now_() });
  }
  if (!all_('Accounts').length) {
    insert_('Accounts', { name: 'Cash', type: 'cash', number: '', opening_balance: 0, active: true, created_at: now_() });
  }
  if (!all_('WarrantyPeriods').length) {
    insertMany_('WarrantyPeriods', [7, 30, 90, 180, 300, 900, WARRANTY_LIFETIME_DAYS].map(function (d) { return { label: d === WARRANTY_LIFETIME_DAYS ? 'Lifetime' : d + ' days', days: d }; }));
  }
  units_();
  if (!all_('Categories').length) seedCategories_();
  return 'Karvio database is ready. Login: admin / admin123';
}

/* Selling units. name = short code stored on products (pcs, meter, box); decimal = allow 1.5 qty. */
var DEFAULT_UNITS = [{ name: 'pcs', label: 'Pieces', decimal: false }, { name: 'meter', label: 'Meter', decimal: true }, { name: 'feet', label: 'Feet', decimal: true }];
function units_() {
  var list = all_('Units');
  if (!list.length) { insertMany_('Units', DEFAULT_UNITS); list = all_('Units'); } // older databases: create the defaults once
  return list;
}
function unitOf_(code) { return units_().filter(function (u) { return u.name === code; })[0]; }
function isDecimalUnit_(code) { var u = unitOf_(code); return u ? u.decimal : code !== 'pcs'; }

function seedCategories_() {
  var tree = {
    'Core PC Components': ['CPU', 'Motherboard', 'RAM', 'SSD / HDD', 'GPU', 'Power Supply', 'Casing', 'Cooling Fan'],
    'Peripherals & Accessories': ['Keyboard', 'Mouse', 'Monitor', 'Pendrive', 'Type-C / USB Hub', 'Adapter', 'Convertor', 'Power / SATA / HDMI Cable'],
    'Networking & Fiber': ['Router', 'Access Point', 'Cat6 Cable', 'Fiber Cable', 'Patch Cord', 'Splitter', 'Connector', 'Mini UPS', 'Media Converter']
  };
  Object.keys(tree).forEach(function (cat) {
    var parent = insert_('Categories', { name: cat, parent_id: '' });
    insertMany_('Categories', tree[cat].map(function (s) { return { name: s, parent_id: parent.id }; }));
  });
}

/* ============================================================================
 *  3. AUTH & PERMISSIONS
 * ========================================================================== */
function hash_(salt, pw) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + pw, Utilities.Charset.UTF_8);
  return d.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}
/** Passwords: salted SHA-256 repeated PW_ROUNDS times, stored as v2$rounds$hex. Old single-round hashes still verify. */
var PW_ROUNDS = 2000;
function pwHash_(salt, pw, rounds) {
  rounds = rounds || PW_ROUNDS;
  var h = hash_(salt, String(pw == null ? '' : pw));
  for (var i = 1; i < rounds; i++) h = hash_(salt, h);
  return 'v2$' + rounds + '$' + h;
}
function pwCheck_(u, pw) {
  if (!u || !u.password_hash) return false;
  var stored = String(u.password_hash), m = stored.match(/^v2\$(\d+)\$/);
  var calc = m ? pwHash_(u.salt, pw, Number(m[1])) : hash_(u.salt, String(pw == null ? '' : pw));
  if (calc.length !== stored.length) return false;
  var diff = 0; for (var i = 0; i < calc.length; i++) diff |= calc.charCodeAt(i) ^ stored.charCodeAt(i);
  return diff === 0;
}
/** Failed sign-ins: after LOGIN_MAX_FAILS wrong passwords for one username, it is locked for LOGIN_LOCK_SECONDS. */
var LOGIN_MAX_FAILS = 5, LOGIN_LOCK_SECONDS = 900;
function loginKey_(name) { return 'login_fail_' + hash_('karvio-login', String(name || '').toLowerCase()).slice(0, 32); }
function loginAllowed_(name) {
  try {
    var r = JSON.parse(CacheService.getScriptCache().get(loginKey_(name)) || 'null');
    if (r && r.n >= LOGIN_MAX_FAILS) fail_('Too many wrong passwords. Try again in ' + Math.max(1, Math.ceil((r.until - Date.now()) / 60000)) + ' minute(s).');
  } catch (e) { if (/Too many/.test(e.message)) throw e; }
}
function loginFailed_(name) {
  try {
    var cache = CacheService.getScriptCache(), key = loginKey_(name), r = JSON.parse(cache.get(key) || 'null') || { n: 0 };
    r.n++; r.until = Date.now() + LOGIN_LOCK_SECONDS * 1000;
    cache.put(key, JSON.stringify(r), LOGIN_LOCK_SECONDS);
  } catch (e) {}
}
function clearLoginFails_(name) { try { CacheService.getScriptCache().remove(loginKey_(name)); } catch (e) {} }
function pubUser_(u) {
  return { id: u.id, name: u.name, username: u.username, role: u.role, active: u.active, owner: isOwner_(u), phone: u.phone || '',
    access_limit: !!u.access_limit, access_from: u.access_from || '', access_to: u.access_to || '', access_days: u.access_days || '',
    approvals: u.role === 'admin' ? [] : approvalKindsOf_(u.id) };
}
/** The built-in Administrator account (username "admin", made by setup). Only this account may reset the database;
 *  other admins cannot change it, so they cannot take it over. */
var OWNER_USERNAME = 'admin';
function isOwner_(u) { return !!u && String(u.username || '').toLowerCase() === OWNER_USERNAME && u.role === 'admin'; }

/* ---- Staff working hours: outside them a staff member cannot sign in or use the app. Admins are never limited. ---- */
var DAYS_ = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
var DAY_NAMES_ = { sun: 'Sun', mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat' };
var WEEK_BD_ = ['sat', 'sun', 'mon', 'tue', 'wed', 'thu', 'fri']; // Bangladesh week order, for saving and showing
var CLOCK_OVERRIDE_ = null; // tests only: { hm: 'HH:mm', dow: 0-6 }
/** Shop clock (Asia/Dhaka): time as HH:mm and day of week (0 = Sunday). */
function clock_() {
  if (CLOCK_OVERRIDE_) return CLOCK_OVERRIDE_;
  var d = today_();
  return { hm: now_().slice(11, 16), dow: new Date(d + 'T12:00:00Z').getUTCDay() };
}
function hmMin_(hm) {
  // "09:30", or a time the sheet stored as a date-time ("1899-12-30T09:30:00")
  var m = /^(\d{1,2}):(\d{2})$/.exec(String(hm || '').trim()) || /T(\d{2}):(\d{2})/.exec(String(hm || ''));
  return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}
function hm12_(hm) {
  var t = hmMin_(hm); if (isNaN(t)) return hm;
  var h = Math.floor(t / 60), m = t % 60, ap = h < 12 ? 'AM' : 'PM', h12 = h % 12 || 12;
  return h12 + ':' + (m < 10 ? '0' : '') + m + ' ' + ap;
}
function accessDays_(u) {
  var d = String(u.access_days || '').toLowerCase().split(',').map(function (x) { return x.trim(); }).filter(function (x) { return DAYS_.indexOf(x) >= 0; });
  return d.length ? d : DAYS_.slice();
}
/** Human description, e.g. "10:00 AM – 8:00 PM, Sat–Thu". */
function accessText_(u) {
  var days = WEEK_BD_.filter(function (d) { return accessDays_(u).indexOf(d) >= 0; }), txt = hm12_(u.access_from) + ' – ' + hm12_(u.access_to);
  return days.length === 7 ? txt + ', every day' : txt + ', ' + days.map(function (x) { return DAY_NAMES_[x]; }).join(', ');
}
/** True when the user may work right now. A window that ends before it starts runs past midnight
 *  (e.g. 10:00 PM – 6:00 AM); its early-morning part belongs to the day the shift started. */
function accessAllowed_(u, clk) {
  if (!u.access_limit || u.role === 'admin') return true;
  var from = hmMin_(u.access_from), to = hmMin_(u.access_to);
  if (isNaN(from) || isNaN(to) || from === to) return false;
  var c = clk || clock_(), now = hmMin_(c.hm), days = accessDays_(u);
  var dayOk = function (dow) { return days.indexOf(DAYS_[(dow + 7) % 7]) >= 0; };
  if (from < to) return now >= from && now < to && dayOk(c.dow);
  if (now >= from) return dayOk(c.dow);
  if (now < to) return dayOk(c.dow - 1);
  return false;
}
function accessDenied_(u) {
  return 'Your working hours are ' + accessText_(u) + '. You cannot use Karvio outside this time — please try again during your working hours or ask an admin.';
}

function rolePerms_() {
  var cfg = null;
  try { cfg = JSON.parse(getSetting_('role_perms', 'null')); } catch (e) {}
  if (!cfg) return DEFAULT_ROLE_PERMS;
  // A role added after the permissions were saved (e.g. technician) starts with its defaults.
  STAFF_ROLES.forEach(function (r) { if (!Array.isArray(cfg[r])) cfg[r] = DEFAULT_ROLE_PERMS[r] || []; });
  // A permission that did not exist when the roles were saved starts with its role default (later saves list it in 'known').
  var known = Array.isArray(cfg.known) ? cfg.known : Object.keys(PERMS).filter(function (k) { return PERMS_ADDED_LATER.indexOf(k) < 0; });
  STAFF_ROLES.forEach(function (r) { (DEFAULT_ROLE_PERMS[r] || []).forEach(function (k) { if (known.indexOf(k) < 0 && cfg[r].indexOf(k) < 0) cfg[r] = cfg[r].concat([k]); }); });
  return cfg;
}
function permsFor_(role) { return role === 'admin' ? ['*'] : (rolePerms_()[role] || []); }
/** One person's own permissions (Users → Add / Edit user), else their role's. Settings 'uperm_<user id>' = {perms, known}:
 *  a permission that did not exist when theirs were saved follows the role default. Admins always have everything. */
function userPermsSaved_(uid) {
  var raw = getSetting_('uperm_' + uid, '');
  if (!raw) return null;
  try { var o = JSON.parse(raw); return o && Array.isArray(o.perms) ? o : null; } catch (e) { return null; }
}
function permsForUser_(user) {
  if (!user || user.role === 'admin') return ['*'];
  var role = permsFor_(user.role), own = user.id ? userPermsSaved_(user.id) : null;
  if (!own) return role;
  var known = Array.isArray(own.known) ? own.known : Object.keys(PERMS);
  var out = own.perms.filter(function (k) { return PERMS[k]; });
  role.forEach(function (k) { if (known.indexOf(k) < 0 && out.indexOf(k) < 0) out.push(k); });
  return out;
}
function can_(user, perm) {
  if (!perm) return true;
  var ps = permsForUser_(user);
  return ps.indexOf('*') >= 0 || ps.indexOf(perm) >= 0;
}
function need_(user, perm) { if (!can_(user, perm)) fail_('Permission denied: ' + (PERMS[perm] || perm)); }

function authUser_(token) {
  if (!token) fail_('AUTH: Please sign in');
  var cache = CacheService.getScriptCache();
  var raw = cache.get('tok_' + token);
  if (!raw) fail_('AUTH: Session expired, please sign in again');
  var s = JSON.parse(raw);
  var u = all_('Users').filter(function (x) { return x.id === s.id; })[0];
  if (!u || !u.active) fail_('AUTH: Account disabled');
  // A reset/change invalidates every previously issued token, including tokens from older releases.
  if (!s.credential || s.credential !== hash_('karvio-session', u.salt + '|' + u.password_hash)) { cache.remove('tok_' + token); fail_('AUTH: Password changed; please sign in again'); }
  if (!accessAllowed_(u)) { cache.remove('tok_' + token); fail_('AUTH: ' + accessDenied_(u)); } // working hours ended: signed out
  var live = s.sid ? propJson_('karvio_sessions', {}) : null;
  if (live && live[s.sid] && live[s.sid].revoked) { cache.remove('tok_' + token); fail_('AUTH: This device was signed out by an admin. Please sign in again'); }
  // Sliding session, refreshed at most every SESSION_REFRESH_MS so ordinary reads stay read-only.
  var nowMs = Date.now(), last = num_(s.refreshed);
  if (!last || nowMs - last > SESSION_REFRESH_MS || nowMs < last) {
    s.refreshed = nowMs; cache.put('tok_' + token, JSON.stringify(s), SESSION_TTL);
    if (live && live[s.sid]) { live[s.sid].seen = nowMs; propPut_('karvio_sessions', live); }
  }
  return u;
}

/* ---- Signed-in devices and login history ----
 * Kept in script properties (two small JSON values), so a wrong password is recorded even though the request fails. */
var LOGIN_LOG_KEEP = 150;
function propJson_(key, fallback) {
  try { var v = JSON.parse(PropertiesService.getScriptProperties().getProperty(key) || 'null'); return v && typeof v === 'object' ? v : fallback; } catch (e) { return fallback; }
}
function propPut_(key, v) { try { PropertiesService.getScriptProperties().setProperty(key, JSON.stringify(v)); } catch (e) {} }
function deviceName_(v) { return String(v || '').replace(/[\x00-\x1f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Unknown device'; }
/** Sessions that can still be in use: seen within the session lifetime. */
function sessionsLive_() {
  var all = propJson_('karvio_sessions', {}), now = Date.now(), out = {};
  Object.keys(all).forEach(function (sid) { var x = all[sid]; if (x && num_(x.seen) + SESSION_TTL * 1000 > now) out[sid] = x; });
  return out;
}
function loginLog_(entry) {
  var log = propJson_('karvio_login_log', []); if (!Array.isArray(log)) log = [];
  log.push(entry); propPut_('karvio_login_log', log.slice(-LOGIN_LOG_KEEP));
}
/** A failed request keeps nothing but the cache, so wrong-password attempts are kept there (30 days). */
function loginFails_() { try { var v = JSON.parse(CacheService.getScriptCache().get('karvio_login_fails') || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
function loginFailLog_(entry) { try { CacheService.getScriptCache().put('karvio_login_fails', JSON.stringify(loginFails_().concat([entry]).slice(-60)), 2592000); } catch (e) {} }
function tokenSid_(token) { try { return (JSON.parse(CacheService.getScriptCache().get('tok_' + token) || 'null') || {}).sid || ''; } catch (e) { return ''; } }
function sessionsList_(p, user, token) {
  var live = sessionsLive_(), mine = tokenSid_(token);
  var rows = Object.keys(live).filter(function (sid) { return !live[sid].revoked; }).map(function (sid) {
    var x = live[sid];
    return { sid: sid, user: x.user, username: x.username, role: x.role, device: x.device, signed_in: x.at, last_active: new Date(num_(x.seen)).toISOString(), current: sid === mine };
  }).sort(function (a, b) { return (b.current ? 1 : 0) - (a.current ? 1 : 0) || String(b.last_active).localeCompare(String(a.last_active)); });
  var log = propJson_('karvio_login_log', []);
  var history = (Array.isArray(log) ? log : []).concat(loginFails_()).sort(function (a, b) { return String(b.ts).localeCompare(String(a.ts)); }).slice(0, LOGIN_LOG_KEEP);
  return { sessions: rows, history: history };
}
/** Sign a device out from here: its next request is refused and it must sign in again. */
function sessionsRevoke_(p, user, token) {
  var all = sessionsLive_(), mine = tokenSid_(token), sids = p.others ? Object.keys(all).filter(function (sid) { return sid !== mine; }) : [String(p.sid || '')];
  if (!p.others && !all[sids[0]]) fail_('That device is no longer signed in');
  if (!p.others && sids[0] === mine) fail_('This is the device you are using — use Sign out instead');
  var n = 0;
  sids.forEach(function (sid) {
    var x = all[sid]; if (!x || x.revoked) return;
    x.revoked = true; n++;
    loginLog_({ ts: now_(), user: x.username || x.user, device: x.device, result: 'signed_out', by: user.name });
  });
  propPut_('karvio_sessions', all);
  if (n) audit_(user, 'session_signout', { devices: n });
  return { signed_out: n, list: sessionsList_({}, user, token) };
}

function login_(p) {
  var name = String(p.username || '').trim().toLowerCase();
  var u = all_('Users').filter(function (x) { return x.username.toLowerCase() === name; })[0];
  loginAllowed_(name);
  var device = deviceName_(p.device);
  if (!u || !u.active || !pwCheck_(u, p.password)) { loginFailed_(name); loginFailLog_({ ts: now_(), user: name.slice(0, 40), device: device, result: 'failed' }); fail_('Invalid username or password'); }
  clearLoginFails_(name);
  // Older accounts used a single SHA-256; upgrade them on the first correct sign-in.
  if (!/^v2\$/.test(String(u.password_hash))) update_('Users', u.id, { password_hash: pwHash_(u.salt, String(p.password || '')) });
  if (!accessAllowed_(u)) fail_(accessDenied_(u)); // checked after the password, so the hours are only shown to the right person
  // Branch chosen on the sign-in screen: staff fixed to a branch can only sign in to their own one.
  var branch = '';
  if (branchesOn_()) {
    var fixed = branchFixed_(u), asked = String(p.branch || '');
    branchClosedFail_(u);
    if (fixed) { if (asked && asked !== fixed) fail_('You work in ' + branchName_(fixed) + '. Choose that branch to sign in'); branch = fixed; }
    else if (asked) { if (!branchActive_(asked)) fail_('Choose an open branch'); branch = asked; }
    else branch = branchDefault_();
  }
  var token = Utilities.getUuid() + Utilities.getUuid(), sid = uid_();
  CacheService.getScriptCache().put('tok_' + token, JSON.stringify({ id: u.id, sid: sid, credential: hash_('karvio-session', u.salt + '|' + u.password_hash), refreshed: Date.now() }), SESSION_TTL);
  var sessions = sessionsLive_();
  sessions[sid] = { user_id: u.id, user: u.name, username: u.username, role: u.role, device: device, at: now_(), seen: Date.now() };
  propPut_('karvio_sessions', sessions);
  loginLog_({ ts: now_(), user: u.username, device: device, result: 'ok' });
  return { token: token, user: pubUser_(u), perms: permsForUser_(u), branch: branch };
}
/** Open branches for the sign-in screen (names only; the first is the main branch). */
function loginBranches_() {
  if (!branchesOn_()) return { on: false, list: [] };
  return { on: true, list: branchesAll_().filter(function (b) { return b.active; }).map(function (b) { return { id: b.id, name: b.name }; }) };
}
function logout_(p, user, token) {
  try {
    var sid = tokenSid_(token);
    if (sid) { var all = sessionsLive_(); if (all[sid]) { delete all[sid]; propPut_('karvio_sessions', all); } }
    CacheService.getScriptCache().remove('tok_' + token);
  } catch (e) {}
  return true;
}

var PASSWORD_MIN_LENGTH = 12;
function requirePassword_(password) {
  if (String(password || '').length < PASSWORD_MIN_LENGTH) fail_('Password must be at least ' + PASSWORD_MIN_LENGTH + ' characters');
}
function changePassword_(p, user) {
  if (!pwCheck_(user, p.old_password)) fail_('Current password is incorrect');
  requirePassword_(p.new_password);
  var salt = uid_();
  update_('Users', user.id, { salt: salt, password_hash: pwHash_(salt, p.new_password) });
  return true;
}

/** Re-confirm an admin password for sensitive actions (cancel / reverse). */
function confirmAdmin_(user, password) {
  var key = 'admin_confirm_' + hash_('karvio-admin-confirm', user.id).slice(0, 32);
  var cache = CacheService.getScriptCache();
  var attempt = JSON.parse(cache.get(key) || 'null') || { n: 0 };
  if (attempt.n >= LOGIN_MAX_FAILS) fail_('Too many wrong admin passwords. Try again in 15 minutes');
  var ok;
  if (user.role !== 'admin') {
    var admins = all_('Users').filter(function (u) { return u.role === 'admin' && u.active; });
    ok = admins.some(function (a) { return pwCheck_(a, password); });
  } else { ok = pwCheck_(user, password); }
  if (!ok) {
    attempt.n++;
    cache.put(key, JSON.stringify(attempt), LOGIN_LOCK_SECONDS);
    fail_(user.role === 'admin' ? 'Admin authorization failed — incorrect password' : 'Admin authorization failed — enter a valid admin password');
  }
  cache.remove(key);
}

function audit_(user, action, detail) {
  try { insert_('AuditLog', { ts: now_(), user: user ? user.name : '', action: action, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) }); } catch (e) {}
}

function stripCost_(obj, user, showWholesale) {
  if (can_(user, 'cost')) return obj;
  // always work on copies — rows come from the shared per-request cache
  var strip = function (o) {
    if (!o || typeof o !== 'object') return o;
    if (Array.isArray(o)) return o.map(strip);
    var c = {};
    Object.keys(o).forEach(function (k) {
      if (['cost', 'profit', 'cost_price', 'inventory_cost', 'after_cost', 'valuation'].indexOf(k) >= 0 || (k === 'wholesale_price' && !showWholesale)) return;
      var v = o[k];
      if (k === 'replacement' && typeof v === 'string') {
        try { v = JSON.stringify(strip(JSON.parse(v))); } catch (e) { v = ''; }
      } else v = strip(v);
      c[k] = v;
    });
    return c;
  };
  return Array.isArray(obj) ? obj.map(strip) : strip(obj);
}
/* ============================================================================
 *  4. BALANCES & SHARED HELPERS
 * ========================================================================== */
function accountBalances_() {
  var bal = {};
  all_('Accounts').forEach(function (a) { bal[a.id] = a.opening_balance; });
  all_('AccountTxns').forEach(function (t) {
    if (t.voided || bal[t.account_id] === undefined) return;
    bal[t.account_id] += t.direction === 'in' ? t.amount : -t.amount;
  });
  Object.keys(bal).forEach(function (k) { bal[k] = round_(bal[k]); });
  return bal;
}
/** Customer: + means customer owes us. Supplier: + means we owe supplier. */
function partyBalances_(ledger, key, parties, sign) {
  var bal = {};
  parties.forEach(function (p) { bal[p.id] = p.opening_balance; });
  all_(ledger).forEach(function (l) {
    if (l.voided || bal[l[key]] === undefined) return;
    bal[l[key]] += sign * (l.debit - l.credit);
  });
  Object.keys(bal).forEach(function (k) { bal[k] = round_(bal[k]); });
  return bal;
}
function customerBalances_() { return partyBalances_('CustomerLedger', 'customer_id', all_('Customers'), 1); }
function supplierBalances_() { return partyBalances_('SupplierLedger', 'supplier_id', all_('Suppliers'), -1); }

/* ---- Closed days: once an account's day is closed (Day close), money dated that day cannot be added, changed or cancelled
 * in that account until an admin reopens it. The closed days are kept in Settings 'day_close_locks' as { account id: [dates] }. */
function dayLocks_() { var m = null; try { m = JSON.parse(getSetting_('day_close_locks', '{}')); } catch (e) {} return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; }
function dayLockOn_() { return getSetting_('day_close_lock', 'true') !== 'false'; }
function dayLockCheck_(accId, date) {
  if (!dayLockOn_()) return;
  var d = String(date || '').slice(0, 10), days = dayLocks_()[accId];
  if (!Array.isArray(days) || days.indexOf(d) < 0) return;
  var acc = all_('Accounts').filter(function (a) { return a.id === accId; })[0];
  fail_(d + ' is closed for ' + (acc ? acc.name : 'this account') + ', so money dated that day cannot be added, changed or cancelled there. Use another date, or ask an admin to reopen the day (Shift & day close → Day close).');
}
function acctTxn_(accId, dir, amount, refType, refId, note, user, date) {
  dayLockCheck_(accId, date || today_());
  var txn = insert_('AccountTxns', { date: date || today_(), account_id: accId, direction: dir, amount: round_(amount), ref_type: refType, ref_id: refId, note: note || '', user: user.name, voided: false });
  if (user.id && openShifts_().some(function (s) { return s.mode === 'cashier' && s.account_id === accId; })) {
    branchPut_('d|ShiftCashier|' + txn.id, 0, user.id);
  }
  return txn;
}
/** Business dates: YYYY-MM-DD, not in the future, and not inside the closed books period. */
function lockedUntil_() { var v = String(getSetting_('books_locked_until', '') || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : ''; }
function isDate_(d) { return /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(new Date(d + 'T12:00:00Z').getTime()) && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d; }
function lockCheck_(d, what) {
  var l = lockedUntil_();
  if (l && String(d || '').slice(0, 10) <= l) fail_('The books are closed up to ' + l + ', so ' + what + ' dated ' + String(d).slice(0, 10) + ' cannot be entered or changed. An admin can reopen them in Settings.');
}
function bookDate_(v, what) {
  var t = today_(), d = v === undefined || v === null || String(v).trim() === '' ? t : String(v).trim().slice(0, 10);
  if (!isDate_(d)) fail_('The ' + what + ' date is not a valid date (use YYYY-MM-DD)');
  if (d > t) fail_('The ' + what + ' date cannot be in the future');
  lockCheck_(d, what);
  return d;
}
function voidRefs_(table, refId, refType) {
  all_(table).forEach(function (r) {
    if (r.ref_id === refId && !r.voided && (!refType || r.ref_type === refType)) {
      if (table === 'AccountTxns') dayLockCheck_(r.account_id, r.date);
      update_(table, r.id, { voided: true });
    }
  });
}
function evBatch_(user, list) {
  var ts = now_();
  insertMany_('ItemEvents', list.map(function (e) { return Object.assign({ ts: ts, user: user.name }, e); }));
}
/** A serial row that is history only: sent back to the supplier, or bought back (the unit lives on as a new row). */
function serialGone_(s) { return s.status === 'returned_supplier' || s.status === 'bought_back'; }
function serialIndex_() {
  if (_mem.__serialIdx) return _mem.__serialIdx;
  var m = {};
  all_('SerialItems').forEach(function (s) {
    if (s.status === 'cancelled') return;
    // An old supplier return or buy back never hides a later live copy of the same serial.
    var k = s.product_id + '|' + s.serial, cur = m[k];
    if (!cur || serialGone_(cur) || !serialGone_(s)) m[k] = s;
  });
  _mem.__serialIdx = m;
  return m;
}
function payList_(arr) {
  var accs = indexBy_(all_('Accounts')), out = [];
  (arr || []).forEach(function (p) {
    var raw = p ? p.amount : '', given = raw === undefined || raw === null || String(raw).trim() === '' ? 0 : Number(raw);
    // A blank line is skipped; a negative or non-numeric amount is refused instead of being dropped silently.
    if (!isFinite(given) || given < 0) fail_('Payment amount must be a number of 0 or more');
    var amt = round_(given);
    if (amt <= 0) return;
    var a = accs[p.account_id];
    if (!a || !a.active) fail_('Payment account not found or inactive');
    out.push({ account_id: a.id, account_name: a.name, amount: amt });
  });
  return out;
}
function sum_(arr, f) { return arr.reduce(function (s, x) { return s + f(x); }, 0); }

/* ============================================================================
 *  5. MASTER DATA  (categories, brands, warranty periods)
 * ========================================================================== */
var MASTER = {
  group: { table: 'Categories', fields: ['name', 'parent_id'], usedBy: function (id) { return MASTER.category.usedBy(id); } },
  category: { table: 'Categories', fields: ['name', 'parent_id'], usedBy: function (id) { return all_('Products').some(function (p) { return p.category_id === id || p.subcategory_id === id; }) || all_('Categories').some(function (c) { return c.parent_id === id; }); } },
  brand: { table: 'Brands', fields: ['name'], usedBy: function (id) { return all_('Products').some(function (p) { return p.brand_id === id; }); } },
  warranty_period: { table: 'WarrantyPeriods', fields: ['label', 'days'], usedBy: function () { return false; } },
  unit: { table: 'Units', fields: ['name', 'label', 'decimal'], usedBy: function (id) { var u = indexBy_(units_())[id]; return !u || u.name === 'pcs' || all_('Products').some(function (p) { return p.unit === u.name; }); } }
};
function masterSave_(p, user) {
  var m = MASTER[p.kind]; if (!m) fail_('Unknown master type');
  var row = {}; m.fields.forEach(function (f) { row[f] = p[f] === undefined ? '' : p[f]; });
  if (p.kind === 'warranty_period') {
    // "Lifetime" typed in the days box, or a label that starts with "Lifetime", makes it a real lifetime warranty.
    var lifeWord = function (v) { return /^\s*life\s*time/i.test(String(v || '')); };
    row.days = lifeWord(row.days) || lifeWord(row.label) ? WARRANTY_LIFETIME_DAYS : Math.min(Math.round(num_(row.days)), WARRANTY_LIFETIME_DAYS);
    if (row.days <= 0) fail_('Warranty days must be greater than 0');
    row.label = String(row.label || '').trim() || (row.days === WARRANTY_LIFETIME_DAYS ? 'Lifetime' : row.days + ' days');
  } else if (p.kind === 'unit') {
    var units = units_(), curU = p.id ? indexBy_(units)[p.id] : null;
    if (p.id && !curU) fail_('Selling unit not found');
    row.name = String(row.name || '').trim().toLowerCase();
    if (curU) row.name = curU.name; // the short code is stored on products, so it never changes
    if (!row.name) fail_('Unit short name is required');
    if (!/^[a-z][a-z0-9 .-]{0,11}$/.test(row.name)) fail_('Short name: up to 12 letters or numbers, e.g. box, set, kg');
    row.label = String(row.label || '').trim() || row.name;
    row.decimal = row.decimal === true || row.decimal === 'true';
    if (curU && curU.decimal && !row.decimal && all_('Products').some(function (pr) { return pr.unit === curU.name && pr.stock % 1 !== 0; }))
      fail_('Some products in ' + curU.name + ' have fractional stock, so decimal quantity must stay on');
    if (curU && curU.decimal && !row.decimal && unitHasFractionalHistory_(curU.name))
      fail_('Some sales, purchases, returns, repairs or adjustments in ' + curU.name + ' use fractional quantities, so decimal quantity must stay on');
    if (units.some(function (u) { return u.id !== p.id && (u.name === row.name || u.label.trim().toLowerCase() === row.label.toLowerCase()); })) fail_('This selling unit already exists');
  } else if (!String(row.name || '').trim()) fail_('Name is required');
  if (p.kind === 'warranty_period' && all_(m.table).some(function (w) { return w.id !== p.id && num_(w.days) === row.days; }))
    fail_(row.days === WARRANTY_LIFETIME_DAYS ? 'A Lifetime warranty period already exists' : 'A ' + row.days + '-day warranty period already exists');
  if (p.kind === 'brand') {
    row.name = String(row.name).trim();
    if (all_(m.table).some(function (b) { return b.id !== p.id && String(b.name).trim().toLowerCase() === row.name.toLowerCase(); })) fail_('This brand already exists');
  }
  if (p.kind === 'group' || p.kind === 'category') {
    row.name = String(row.name).trim();
    var categories = all_('Categories'), current = p.id ? indexBy_(categories)[p.id] : null;
    if (p.id && !current) fail_('Product group or category not found');
    if (p.kind === 'group') {
      if (current && current.parent_id) fail_('This item is a category, not a product group');
      row.parent_id = '';
    } else {
      var parent = indexBy_(categories)[row.parent_id];
      if (!parent || parent.parent_id) fail_('Select a valid product group for this category');
      if (current && !current.parent_id) fail_('Edit this item as a product group');
      if (current && current.parent_id !== row.parent_id && all_('Products').some(function (pr) { return pr.subcategory_id === p.id; }))
        fail_('A category used by products cannot be moved to another group');
    }
    if (categories.some(function (c) { return c.id !== p.id && c.parent_id === row.parent_id && c.name.trim().toLowerCase() === row.name.toLowerCase(); }))
      fail_((p.kind === 'group' ? 'Product group' : 'Category in this group') + ' already exists');
  }
  if (p.id) return update_(m.table, p.id, row);
  return insert_(m.table, row);
}
/** Bulk import from an Excel / CSV file. rows = [{name, label, days, decimal, group}]; bad rows are skipped and reported. */
function masterImport_(p, user) {
  var kind = p.kind; if (!MASTER[kind]) fail_('Unknown master type');
  var rows = Array.isArray(p.rows) ? p.rows : [];
  if (!rows.length) fail_('The file has no rows to import');
  if (rows.length > 2000) fail_('Import up to 2000 rows at a time');
  var added = 0, skipped = [];
  rows.forEach(function (r, i) {
    try {
      var x = { kind: kind };
      if (kind === 'warranty_period') { x.days = r.days; x.label = r.label; }
      else if (kind === 'unit') { x.name = r.name; x.label = r.label; x.decimal = /^(y|yes|true|1|decimal)$/i.test(String(r.decimal || '').trim()); }
      else x.name = r.name;
      if (kind === 'category') {
        var gname = String(r.group || '').trim(); if (!gname) fail_('Product group is empty');
        var g = all_('Categories').filter(function (c) { return !c.parent_id && nameKey_(c.name) === nameKey_(gname); })[0];
        if (!g) g = masterSave_({ kind: 'group', name: gname }, user); // a new group is created on the fly
        x.parent_id = g.id;
      }
      masterSave_(x, user); added++;
    } catch (e) { skipped.push({ row: i + 2, value: String(r.name || r.label || r.days || ''), reason: e && e.message ? e.message : String(e) }); }
  });
  audit_(user, 'master_import', { kind: kind, added: added, skipped: skipped.length });
  return { added: added, skipped: skipped };
}
function masterDelete_(p, user) {
  var m = MASTER[p.kind]; if (!m) fail_('Unknown master type');
  if (p.kind === 'group' || p.kind === 'category') {
    var item = indexBy_(all_('Categories'))[p.id];
    if (!item) fail_('Product group or category not found');
    if ((p.kind === 'group') !== !item.parent_id) fail_('Choose the correct product group or category');
  }
  if (m.usedBy(p.id)) fail_('This item is in use and cannot be deleted');
  remove_(m.table, p.id); return true;
}

/* ============================================================================
 *  6. PRODUCTS
 * ========================================================================== */
/** True when any recorded quantity in this selling unit is fractional (turning decimal off would block its returns). */
function unitHasFractionalHistory_(unitName) {
  var frac = function (q) { var n = Math.abs(num_(q)); return Math.abs(n - Math.round(n)) > 1e-9; };
  var products = {}; all_('Products').forEach(function (pr) { if (pr.unit === unitName) products[pr.id] = true; });
  var inUnit = function (row) { return row.unit === unitName || (!row.unit && products[row.product_id]); };
  var saleLines = {}, purchaseLines = {};
  all_('SaleItems').forEach(function (i) { saleLines[i.id] = i; });
  all_('PurchaseItems').forEach(function (i) { purchaseLines[i.id] = i; });
  if (Object.keys(saleLines).some(function (id) { return inUnit(saleLines[id]) && frac(saleLines[id].qty); })) return true;
  if (Object.keys(purchaseLines).some(function (id) { return inUnit(purchaseLines[id]) && frac(purchaseLines[id].qty); })) return true;
  if (all_('SalesReturnItems').some(function (i) { var line = saleLines[i.sale_item_id]; return (line ? inUnit(line) : products[i.product_id]) && frac(i.qty); })) return true;
  if (all_('PurchaseReturnItems').some(function (i) { var line = purchaseLines[i.purchase_item_id]; return (line ? inUnit(line) : products[i.product_id]) && frac(i.qty); })) return true;
  if (all_('ItemEvents').some(function (e) { return products[e.product_id] && frac(e.qty); })) return true;
  return all_('Repairs').some(function (job) { return repairParts_(job).some(function (part) { return products[part.product_id] && frac(part.qty); }); });
}
/** Any product history, including cancelled records, prevents deletion. */
function productUsageIndex_() {
  if (!_txn && _mem.__productUsageIndex) return _mem.__productUsageIndex;
  var used = {};
  ['SaleItems','PurchaseItems','SalesReturnItems','PurchaseReturnItems','SerialItems','ItemEvents','WarrantyClaims'].forEach(function(name) {
    all_(name).forEach(function(row) { if (row.product_id) used[row.product_id] = true; });
  });
  all_('Repairs').forEach(function(job) { repairParts_(job).forEach(function(part) { used[part.product_id] = true; }); });
  if (!_txn) _mem.__productUsageIndex = used;
  return used;
}
function productsList_(user) {
  var reservations = repairReservations_(null, _branch).qty, history = productUsageIndex_(), serialValues = {}, purchaseSerials = {};
  var showCost = can_(user, 'cost'), showPurchaseValuation = showCost && can_(user, 'purchase');
  if (showCost) all_('SerialItems').forEach(function (s) {
    if (s.status !== 'in_stock') return;
    var cost = num_(s.cost);
    if (!_branch || serialBranch_(s.id) === _branch) serialValues[s.product_id] = (serialValues[s.product_id] || 0) + cost;
    if (showPurchaseValuation) {
      var held = purchaseSerials[s.product_id] || (purchaseSerials[s.product_id] = { qty: 0, value: 0 });
      held.qty++;
      held.value += cost;
    }
  });
  var imeiIds = imeiProductIds_();
  var list = all_('Products').map(function (p) {
    var c = Object.assign({}, p); delete c._row;
    c.has_history = !!history[p.id];
    if (imeiIds[p.id] && isSerialProduct_(p)) c.imei = true; // "IMEI (mobile)": IMEI 1 + IMEI 2 on purchase and sale
    c.reserved = reservations[p.id] || 0;
    c.available = Math.max(0, round_(p.stock - c.reserved, 4));
    var serial = isSerialProduct_(p);
    if (showCost && serial) c.inventory_cost = round_(serialValues[p.id] || 0, 4);
    if (showPurchaseValuation && !isService_(p)) {
      var stock = Math.max(0, num_(p.stock));
      c.purchase_valuation = serial ? (purchaseSerials[p.id] || { qty: 0, value: 0 }) : { qty: stock, value: stock * num_(p.cost_price) };
    }
    return c;
  });
  if (_branch) list.forEach(function (c) {
    if (isService_(c)) return;
    c.stock_total = c.stock; c.stock_here = branchQty_(c.id, _branch); c.stock = c.stock_here; // this branch; the shop total stays in stock_total
    c.available = Math.max(0, round_(c.stock_here - c.reserved, 4));
    if (showCost && isSerialProduct_(c) && c.stock_here > 0) c.cost_price = round_(num_(c.inventory_cost) / c.stock_here, 4);
  });
  // Without "See stock quantities": in stock or not, never how many (1 / 0; the totals and reservations are hidden too).
  // Staff who edit products, buy stock or read reports see quantities there anyway, so they always do.
  if (user && !['stock.qty', 'products', 'purchase', 'reports'].some(function (k) { return can_(user, k); })) list.forEach(function (c) {
    if (isService_(c)) return;
    var has = num_(c.stock) > 0 ? 1 : 0;
    c.in_stock = !!has; c.stock = has; c.available = has; c.stock_hidden = true;
    delete c.stock_total; delete c.stock_here; delete c.reserved; delete c.purchase_valuation; delete c.inventory_cost;
  });
  return stripCost_(list, user, can_(user, 'pos'));
}
/** Adding a stock product from the product form (it sends full_name_check): the full name needs group, category, brand, model and unit. */
var PRODUCT_NEEDS = [['category_id', 'Product group'], ['subcategory_id', 'Category'], ['brand_id', 'Brand'], ['sku', 'SKU / model'], ['unit', 'Selling unit']];
function productAdd_(p, user) {
  var service = p.service === true || p.service === 'true';
  if (!p.id && !service && p.full_name_check === true) {
    var missing = PRODUCT_NEEDS.filter(function (x) { return !String(p[x[0]] || '').trim(); }).map(function (x) { return x[1]; });
    if (missing.length) fail_('Fill in ' + missing.join(', ') + ' before adding the product');
    if (!all_('Brands').some(function (b) { return b.id === p.brand_id; })) fail_('Select a valid brand');
  }
  return productSave_(p, user);
}
function productSave_(p, user) {
  var name = String(p.name || ''); if (!name.trim()) fail_('Product name is required');
  var service = p.service === true || p.service === 'true';
  var unit = service || !p.unit ? 'pcs' : String(p.unit);
  if (!unitOf_(unit)) fail_('Unknown selling unit: ' + unit);
  var hasW = p.has_warranty === true || p.has_warranty === 'true';
  // A service has no serial numbers, so its warranty is always proven by the invoice.
  var wType = hasW ? (service || p.warranty_type === 'invoice' ? 'invoice' : 'serial') : '';
  if (hasW && wType === 'serial' && isDecimalUnit_(unit)) fail_('Serial-based warranty needs a unit sold in whole numbers (like pcs)');
  // "IMEI (mobile)" is serial tracking with IMEI 1 + IMEI 2; only a mobile phone shop (imei_on) can choose it.
  var imei = p.imei === undefined ? undefined : (p.imei === true || p.imei === 'true');
  if (imei && !(hasW && wType === 'serial')) fail_('IMEI (mobile) needs serial tracking with a warranty');
  if (imei && !imeiOn_() && !(p.id && imeiProductIds_()[p.id])) fail_('Turn on "Mobile phone shop — use IMEI" in Settings → Shop first');
  var barcode = String(p.barcode || '').trim(), sku = String(p.sku || '').trim();
  var self = p.id ? all_('Products').filter(function (x) { return x.id === p.id; })[0] : null, low = function (v) { return String(v || '').trim().toLowerCase(); };
  // A scan must find one product: each barcode is unique (ignoring capital letters) and is never another product's SKU.
  // The SKU is the model text: many products may share it (a scan of a shared SKU asks which product).
  // Only a new or changed code is checked, so an older duplicate never blocks editing other fields.
  var checkBarcode = barcode && (!self || low(self.barcode) !== low(barcode)), checkSku = sku && (!self || low(self.sku) !== low(sku));
  if (barcode && sku && low(barcode) === low(sku) && (checkBarcode || checkSku) && barcode !== sku) fail_('Barcode and SKU differ only in capital letters; use the same code or two different codes');
  all_('Products').forEach(function (x) {
    if (x.id === p.id) return;
    if (nameKey_(x.name) === nameKey_(name)) fail_('A product named "' + x.name + '" already exists');
    if (checkBarcode && (low(x.barcode) === low(barcode) || low(x.sku) === low(barcode))) fail_('Barcode already used by: ' + x.name);
    if (checkSku && low(x.barcode) === low(sku)) fail_('This SKU is the barcode of: ' + x.name);
  });
  var classifications = indexBy_(all_('Categories'));
  if (p.category_id && (!classifications[p.category_id] || classifications[p.category_id].parent_id)) fail_('Select a valid product group');
  if (p.subcategory_id && (!classifications[p.subcategory_id] || classifications[p.subcategory_id].parent_id !== p.category_id)) fail_('Category must belong to the selected product group');
  var row = {
    sku: sku, barcode: barcode, name: name, category_id: p.category_id || '', subcategory_id: p.subcategory_id || '', brand_id: p.brand_id || '',
    unit: unit, roll_length: isDecimalUnit_(unit) ? num_(p.roll_length) : 0, cost_price: service ? 0 : num_(p.cost_price), sale_price: num_(p.sale_price), wholesale_price: num_(p.wholesale_price),
    low_stock: service ? 0 : num_(p.low_stock), service: service, description: String(p.description || '').slice(0, 500), has_warranty: hasW, warranty_type: wType, warranty_days: hasW ? Math.round(num_(p.warranty_days)) : 0,
    active: p.active === undefined ? true : (p.active === true || p.active === 'true')
  };
  if (p.id) {
    // Prices are set in the Price manager and on purchases, never from the product form.
    delete row.cost_price; delete row.sale_price; delete row.wholesale_price;
    var cur = all_('Products').filter(function (x) { return x.id === p.id; })[0];
    // Stored quantities, invoice lines and repair parts are measured in the old unit.
    if (cur && unit !== cur.unit && (Math.abs(num_(cur.stock)) > 1e-9 || productUsageIndex_()[cur.id]))
      fail_('The selling unit of ' + cur.name + ' cannot change after it has stock or history. Create a separate product for the new unit');
    if (cur && service && !isService_(cur) && cur.stock > 0) fail_('This product still has ' + cur.stock + ' in stock. Sell, return or adjust it to 0 before turning Inventory off');
    if (cur && service !== isService_(cur) && ['SaleItems', 'PurchaseItems'].some(function (table) {
      return all_(table).some(function (i) { return i.product_id === cur.id; });
    })) fail_('Products with sales or purchases cannot switch Inventory on or off. Create a separate product for the new type');
    if (cur && hasW && wType === 'serial' && !isSerialProduct_(cur) && (num_(cur.stock) > 0 || ['SaleItems', 'PurchaseItems'].some(function(table) {
      return all_(table).some(function(i) { return i.product_id === cur.id && !String(i.serials || '').trim(); });
    }))) fail_('Cannot enable serial tracking on a product with nonserial stock or inventory history. Create a separate serial-tracked product');
    if (cur && service) row.cost_price = 0;
    if (cur && isSerialProduct_(cur) && (!hasW || wType !== 'serial') && (num_(cur.stock) > 0 || all_('SerialItems').some(function(i) { return i.product_id === cur.id; })))
      fail_('Cannot change warranty type after serial-tracked stock or serial history exists. Create a separate product');
    var saved = update_('Products', p.id, row);
    if (imei !== undefined) setImeiProduct_(p.id, imei && hasW && wType === 'serial');
    return saved;
  }
  row.stock = 0; row.created_at = now_();
  var made = insert_('Products', row);
  if (imei) setImeiProduct_(made.id, true);
  return made;
}
/**
 * Bulk edit: the same change on many products at once (one atomic save — any problem saves nothing).
 * set = { category_id, subcategory_id, brand_id, low_stock, warranty: { has_warranty, warranty_type, warranty_days }, active }
 * Only the keys present change. A new product group clears the category unless one of that group is given.
 * Every product goes through the normal product checks, so a rule that blocks one edit blocks the batch.
 */
function productsBulk_(p, user) {
  var ids = Array.isArray(p.ids) ? p.ids.filter(Boolean) : [], set = p.set || {};
  if (!ids.length) fail_('Tick the products to change');
  if (ids.length > 1000) fail_('Change at most 1000 products at a time');
  var keys = ['category_id', 'brand_id', 'low_stock', 'warranty', 'active'].filter(function (k) { return set[k] !== undefined; });
  if (!keys.length) fail_('Choose what to change');
  if (set.category_id !== undefined && !set.category_id) fail_('Choose a product group');
  if (set.brand_id !== undefined && set.brand_id && !all_('Brands').some(function (b) { return b.id === set.brand_id; })) fail_('Select a valid brand');
  if (set.low_stock !== undefined && !(num_(set.low_stock) >= 0)) fail_('Low-stock alert must be 0 or more');
  if (set.warranty !== undefined && set.warranty.has_warranty && !(num_(set.warranty.warranty_days) > 0)) fail_('Warranty days must be more than 0');
  var byId = indexBy_(all_('Products')), done = [];
  ids.forEach(function (id) {
    var cur = byId[id]; if (!cur) fail_('A ticked product no longer exists. Reload and try again');
    var row = { id: cur.id, name: cur.name, sku: cur.sku, barcode: cur.barcode, category_id: cur.category_id, subcategory_id: cur.subcategory_id, brand_id: cur.brand_id,
      unit: cur.unit, roll_length: cur.roll_length, low_stock: cur.low_stock, service: isService_(cur), description: cur.description,
      has_warranty: cur.has_warranty === true || cur.has_warranty === 'true', warranty_type: cur.warranty_type, warranty_days: cur.warranty_days, active: cur.active !== false && cur.active !== 'false' };
    if (set.category_id !== undefined) { row.category_id = set.category_id; row.subcategory_id = set.subcategory_id || ''; }
    if (set.brand_id !== undefined) row.brand_id = set.brand_id;
    if (set.low_stock !== undefined && !row.service) row.low_stock = num_(set.low_stock);
    if (set.warranty !== undefined) {
      row.has_warranty = !!set.warranty.has_warranty;
      row.warranty_type = row.has_warranty ? (row.service ? 'invoice' : set.warranty.warranty_type || cur.warranty_type || 'invoice') : '';
      row.warranty_days = row.has_warranty ? Math.round(num_(set.warranty.warranty_days)) : 0;
    }
    if (set.active !== undefined) row.active = !!set.active;
    try { productSave_(row, user); } catch (e) { fail_(cur.name + ': ' + (e.message || e)); }
    done.push(cur.name);
  });
  audit_(user, 'products_bulk', { changed: done.length, fields: keys.join(', ') });
  return { changed: done.length };
}
/* ---- Products from Excel: check first (no changes), then import all rows in one save ----
 * rows = [{name, sku, barcode, group, category, brand, unit, sale_price, wholesale_price, low_stock, warranty_days, warranty_type, description, service}]
 * A row updates the product with the same barcode, else SKU, else name (capital letters ignored); otherwise it adds one.
 * Empty cells keep what the product already has. Missing product groups, categories and brands are created.
 * Stock is never imported: it comes from purchases (or Stock adjust). */
var IMPORT_MAX_ROWS = 2000;
function importText_(v, max) { return String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max || 200); }
function importNumber_(v) { var t = importText_(v).replace(/,/g, ''); if (t === '') return null; var n = Number(t); return isFinite(n) ? n : NaN; }
function importBool_(v) { var t = importText_(v).toLowerCase(); return t === '' ? null : ['yes', 'y', 'true', '1', 'service'].indexOf(t) >= 0; }
function productsImportPlan_(p) {
  var rows = Array.isArray(p.rows) ? p.rows : [];
  if (!rows.length) fail_('The file has no product rows');
  if (rows.length > IMPORT_MAX_ROWS) fail_('Import up to ' + IMPORT_MAX_ROWS + ' products at a time; split the file');
  var low = function (v) { return String(v || '').trim().toLowerCase(); };
  var products = all_('Products'), byBarcode = {}, bySku = {}, byName = {};
  // A SKU (model) may be shared, so it finds a product only when exactly one product has it.
  var skuCount = {};
  products.forEach(function (x) { if (x.barcode) byBarcode[low(x.barcode)] = x; if (x.sku) { bySku[low(x.sku)] = x; skuCount[low(x.sku)] = (skuCount[low(x.sku)] || 0) + 1; } byName[nameKey_(x.name)] = x; });
  Object.keys(skuCount).forEach(function (k) { if (skuCount[k] > 1) delete bySku[k]; });
  var cats = all_('Categories'), groups = {}, subs = {}, brands = {};
  cats.forEach(function (c) { if (!c.parent_id) groups[low(c.name)] = c; else subs[c.parent_id + '|' + low(c.name)] = c; });
  all_('Brands').forEach(function (b) { brands[low(b.name)] = b; });
  var unitNames = {}; units_().forEach(function (u) { unitNames[low(u.name)] = u; unitNames[low(u.label)] = u; });
  var seen = { name: {}, code: {} }, plan = [], newGroups = {}, newCats = {}, newBrands = {};
  rows.forEach(function (r, i) {
    var line = i + 2, errors = [], name = importText_(r.name, 200), barcode = importText_(r.barcode, 60), sku = importText_(r.sku, 60);
    var match = (barcode && byBarcode[low(barcode)]) || (name && byName[nameKey_(name)]) || (sku && bySku[low(sku)]) || null;
    if (!name && !match) errors.push('Product name is required');
    var finalName = name || (match && match.name) || '';
    var unitIn = importText_(r.unit, 30), unit = unitIn ? unitNames[low(unitIn)] : null;
    if (unitIn && !unit) errors.push('Unknown selling unit "' + unitIn + '" (add it in Products & stock → Categories, brands & warranty)');
    var service = importBool_(r.service);
    if (/^(life ?time|life)$/i.test(importText_(r.warranty_days))) r.warranty_days = WARRANTY_LIFETIME_DAYS; // "Lifetime" in the warranty days column
    var nums = {}; ['sale_price', 'wholesale_price', 'low_stock', 'warranty_days'].forEach(function (k) {
      var n = importNumber_(r[k]); if (n !== null && (isNaN(n) || n < 0)) errors.push(k.replace('_', ' ') + ' must be a number, 0 or more'); nums[k] = n;
    });
    var wt = low(r.warranty_type);
    if (wt && ['serial', 'invoice', 'none'].indexOf(wt) < 0) errors.push('Warranty type must be serial, invoice or none');
    var unitName = unit ? unit.name : (match ? match.unit : 'pcs'), decimal = unit ? unit.decimal : (match ? isDecimalUnit_(match.unit) : false);
    var isService = service === null ? (match ? isService_(match) : false) : service;
    if (wt === 'serial' && (decimal || isService)) errors.push('Serial warranty needs a whole-number unit (like pcs) and a stocked product');
    // Names and codes must stay unique: against other products and other rows of this file.
    var nk = nameKey_(finalName);
    if (nk) { var other = byName[nk]; if (other && (!match || other.id !== match.id)) errors.push('Another product is already called "' + other.name + '"'); if (seen.name[nk]) errors.push('Same name as row ' + seen.name[nk]); seen.name[nk] = line; }
    // Barcodes stay unique (and are never another product's SKU); a SKU may repeat but may not be someone's barcode.
    if (barcode) {
      var cb = low(barcode), ob = byBarcode[cb] || products.filter(function (x) { return low(x.sku) === cb; })[0];
      if (ob && (!match || ob.id !== match.id)) errors.push('Barcode ' + barcode + ' is used by ' + ob.name);
      if (seen.code[cb] && seen.code[cb] !== line) errors.push('Barcode ' + barcode + ' repeats row ' + seen.code[cb]); seen.code[cb] = line;
    }
    if (sku) { var os = byBarcode[low(sku)]; if (os && (!match || os.id !== match.id)) errors.push('SKU ' + sku + ' is the barcode of ' + os.name); }
    var g = importText_(r.group, 80), c2 = importText_(r.category, 80), b = importText_(r.brand, 80);
    if (c2 && !g) errors.push('A category needs its product group');
    if (g && !groups[low(g)]) newGroups[low(g)] = g;
    if (c2 && g && !(groups[low(g)] && subs[groups[low(g)].id + '|' + low(c2)])) newCats[low(g) + '|' + low(c2)] = [g, c2];
    if (b && !brands[low(b)]) newBrands[low(b)] = b;
    plan.push({ line: line, action: errors.length ? 'error' : match ? 'update' : 'create', id: match ? match.id : '', name: finalName, errors: errors,
      values: { name: name, sku: sku, barcode: barcode, group: g, category: c2, brand: b, unit: unitIn ? unitName : '', service: service, warranty_type: wt, description: importText_(r.description, 500), nums: nums } });
  });
  return { rows: plan, counts: { create: plan.filter(function (x) { return x.action === 'create'; }).length, update: plan.filter(function (x) { return x.action === 'update'; }).length, error: plan.filter(function (x) { return x.action === 'error'; }).length },
    new_groups: Object.keys(newGroups).map(function (k) { return newGroups[k]; }), new_categories: Object.keys(newCats).map(function (k) { return newCats[k][0] + ' › ' + newCats[k][1]; }), new_brands: Object.keys(newBrands).map(function (k) { return newBrands[k]; }) };
}
function productsImportCheck_(p) { return productsImportPlan_(p); }
function productsImport_(p, user) {
  var plan = productsImportPlan_(p);
  if (plan.counts.error) fail_(plan.counts.error + ' row' + (plan.counts.error === 1 ? ' has' : 's have') + ' problems; check the file again and fix them first');
  var low = function (v) { return String(v || '').trim().toLowerCase(); };
  var groupId = function (name) {
    var g = all_('Categories').filter(function (c) { return !c.parent_id && low(c.name) === low(name); })[0];
    return (g || masterSave_({ kind: 'group', name: name }, user)).id;
  };
  var catId = function (gid, name) {
    var c = all_('Categories').filter(function (x) { return x.parent_id === gid && low(x.name) === low(name); })[0];
    return (c || masterSave_({ kind: 'category', name: name, parent_id: gid }, user)).id;
  };
  var brandId = function (name) {
    var b = all_('Brands').filter(function (x) { return low(x.name) === low(name); })[0];
    return (b || masterSave_({ kind: 'brand', name: name }, user)).id;
  };
  var made = 0, changed = 0, priced = 0;
  plan.rows.forEach(function (r) {
    var v = r.values, cur = r.id ? all_('Products').filter(function (x) { return x.id === r.id; })[0] : null, n = v.nums;
    var gid = v.group ? groupId(v.group) : (cur ? cur.category_id : ''), sid = v.category ? catId(gid, v.category) : (cur && (!v.group || gid === cur.category_id) ? cur.subcategory_id : '');
    var wt = v.warranty_type || (cur ? (cur.has_warranty ? cur.warranty_type : 'none') : 'none');
    var days = n.warranty_days !== null ? n.warranty_days : cur ? cur.warranty_days : 0;
    var row = {
      id: cur ? cur.id : undefined, name: v.name || cur.name,
      // Same code typed in other capitals: keep the stored spelling (labels already printed with it).
      sku: cur && low(v.sku) === low(cur.sku) ? cur.sku : v.sku || (cur ? cur.sku : ''), barcode: cur && low(v.barcode) === low(cur.barcode) ? cur.barcode : v.barcode || (cur ? cur.barcode : ''),
      category_id: gid, subcategory_id: sid, brand_id: v.brand ? brandId(v.brand) : (cur ? cur.brand_id : ''), unit: v.unit || (cur ? cur.unit : 'pcs'),
      roll_length: cur ? cur.roll_length : 0, low_stock: n.low_stock !== null ? n.low_stock : (cur ? cur.low_stock : 0),
      service: v.service === null ? (cur ? isService_(cur) : false) : v.service, description: v.description || (cur ? cur.description : ''),
      has_warranty: wt !== 'none' && days > 0, warranty_type: wt === 'none' ? '' : wt, warranty_days: days, active: cur ? cur.active : true,
      sale_price: n.sale_price || 0, wholesale_price: n.wholesale_price || 0
    };
    var saved = productSave_(row, user);
    if (cur) {
      changed++;
      var patch = {};
      if (n.sale_price !== null && n.sale_price > 0 && n.sale_price !== cur.sale_price) patch.sale_price = n.sale_price;
      if (n.wholesale_price !== null && n.wholesale_price !== cur.wholesale_price) patch.wholesale_price = n.wholesale_price;
      if (Object.keys(patch).length) { update_('Products', cur.id, patch); priced++; }
    } else { made++; if (n.sale_price > 0) priced++; }
    return saved;
  });
  audit_(user, 'products_import', { added: made, updated: changed, prices: priced });
  return { added: made, updated: changed, prices: priced };
}

/** Price manager: bulk update retail / wholesale prices. items = [{id, sale_price, wholesale_price}] */
function priceUpdate_(p, user) {
  var items = Array.isArray(p.items) ? p.items : [];
  if (!items.length) fail_('No price changes to save');
  var pmap = indexBy_(all_('Products')), changed = [];
  items.forEach(function (it) {
    var pr = pmap[it.id]; if (!pr) fail_('Product not found');
    var sale = num_(it.sale_price), whole = it.wholesale_price === '' || it.wholesale_price == null ? 0 : num_(it.wholesale_price);
    if (sale <= 0) fail_('Retail price for ' + pr.name + ' must be more than 0');
    if (whole < 0) fail_('Wholesale price for ' + pr.name + ' cannot be negative');
    if (sale === pr.sale_price && whole === pr.wholesale_price) return;
    changed.push({ name: pr.name, from: [pr.sale_price, pr.wholesale_price], to: [sale, whole] });
    update_('Products', pr.id, { sale_price: sale, wholesale_price: whole });
  });
  if (changed.length) audit_(user, 'price_update', { count: changed.length, items: changed.slice(0, 50) });
  return { updated: changed.length };
}
/** EAN-13 check digit for the first 12 digits. */
function ean13Check_(d12) {
  var s = 0; for (var i = 0; i < 12; i++) s += Number(d12.charAt(i)) * (i % 2 ? 3 : 1);
  return String((10 - s % 10) % 10);
}
/** Give the selected products that have no barcode a unique shop barcode.
 *  Codes are EAN-13 starting with 20 — the GS1 range reserved for in-store use, so they never clash with
 *  manufacturer barcodes — numbered on from the highest one already issued. Products that already have a
 *  barcode are left untouched. */
function productBarcodes_(p, user) {
  var ids = Array.isArray(p.ids) ? p.ids : [];
  if (ids.length > 500) fail_('Assign barcodes to at most 500 products per request; use batched assignment');
  if (ids.some(function(id,i) { return typeof id !== 'string' || !id || ids.indexOf(id) !== i; })) fail_('Invalid or duplicate product selection');
  if (!ids.length) fail_('Select at least one product');
  var prods = all_('Products'), pm = indexBy_(prods), used = {}, next = 0, out = [];
  prods.forEach(function (x) {
    var b = String(x.barcode || '').trim(), k = String(x.sku || '').trim();
    if (b) used[b.toLowerCase()] = 1;
    if (k) used[k.toLowerCase()] = 1;
    if (/^20\d{11}$/.test(b)) next = Math.max(next, Number(b.slice(2, 12)));
  });
  all_('SerialItems').forEach(function (x) { var sn = String(x.serial || '').trim(); if (sn) used[sn.toLowerCase()] = 1; });
  ids.forEach(function (id) {
    var x = pm[id]; if (!x) fail_('Product not found');
    if (String(x.barcode || '').trim()) return;
    var code;
    do { next++; if (next > 9999999999) fail_('No more shop barcodes available'); var d12 = '20' + ('0000000000' + next).slice(-10); code = d12 + ean13Check_(d12); } while (used[code]);
    used[code] = 1;
    update_('Products', id, { barcode: code });
    out.push({ id: id, name: x.name, barcode: code });
  });
  if (out.length) audit_(user, 'barcode_assign', { count: out.length, items: out.slice(0, 50) });
  return { assigned: out };
}
function productDelete_(p, user) {
  var product = all_('Products').filter(function(x) { return x.id === p.id; })[0];
  if (!product) fail_('Product not found');
  if (Math.abs(num_(product.stock)) > 1e-9) fail_('This product still has stock. Return or write off the stock before deleting it');
  if (productUsageIndex_()[p.id]) fail_('This product has purchase, sale or stock/job history and cannot be deleted. Turn Active off instead');
  remove_('Products', p.id); return { deleted: true };
}
function serialsList_(p) {
  var reserved = (!p.status || p.status === 'in_stock') ? repairReservations_().serial : {};
  return all_('SerialItems').filter(function (s) {
    return s.product_id === p.product_id && (!p.status || s.status === p.status) &&
      (!_branch || serialBranch_(s.id) === _branch) && (s.status !== 'in_stock' || !reserved[s.id]);
  })
    .map(function (s) { var o = { serial: s.serial, status: s.status }, b = imeiAll_().one[s.serial]; if (b) o.imei2 = b; return o; });
}
/** Find which product a scanned serial number belongs to (case-insensitive). In-stock units win over sold ones. */
function serialFind_(p) {
  var code = imeiResolve_(p.serial).toLowerCase(); if (!code) return null; // a scanned IMEI 2 finds its phone
  var hits = all_('SerialItems').filter(function (s) { return String(s.serial).trim().toLowerCase() === code; });
  if (!hits.length) return null;
  // The same serial can exist on different products; never guess which one is being sold.
  var live = hits.filter(function (s) { return s.status === 'in_stock'; }), pool = live.length ? live : hits, products = {};
  pool.forEach(function (s) { products[s.product_id] = true; });
  if (Object.keys(products).length > 1) {
    var names = indexBy_(all_('Products'));
    return { ambiguous: true, serial: pool[0].serial, products: Object.keys(products).map(function (id) { return { product_id: id, name: names[id] ? names[id].name : '' }; }) };
  }
  var h = pool[pool.length - 1]; // Latest lifecycle when no in-stock copy remains.
  var out = { product_id: h.product_id, serial: h.serial, status: h.status }, two = imeiAll_().one[h.serial];
  if (two) out.imei2 = two;
  return out;
}
/** Numeric inventory columns retain four decimals; reject quantities that would be lost. */
function inventoryQuantity_(value, label, allowZero) {
  var n = Number(value), stored = round_(n, 4);
  if (!isFinite(n) || n < 0 || (!allowZero && n <= 0)) fail_('Invalid quantity for ' + label);
  if ((n > 0 && stored <= 0) || Math.abs(n - stored) > Number.EPSILON * Math.max(1, Math.abs(n)) * 4)
    fail_('Quantity for ' + label + ' supports at most 4 decimal places (minimum 0.0001)');
  return stored;
}
function stockAdjust_(p, user) {
  if (p.new_stock === null || p.new_stock === undefined || String(p.new_stock).trim() === '' || !isFinite(Number(p.new_stock))) fail_('Enter the counted stock quantity (use 0 explicitly for zero stock)');
  var pr = all_('Products').filter(function (x) { return x.id === p.product_id; })[0]; if (!pr) fail_('Product not found');
  if (isService_(pr)) fail_(pr.name + ' is a service (no inventory), so it has no stock to adjust');
  if (pr.has_warranty && pr.warranty_type === 'serial') fail_('Serial-tracked items must be adjusted through purchases / returns');
  var newStock = inventoryQuantity_(p.new_stock, pr.name, true); if (newStock < 0) fail_('Stock cannot be negative');
  if (!isDecimalUnit_(pr.unit) && newStock % 1 !== 0) fail_('Stock of ' + pr.name + ' must be a whole number');
  var diff = round_(newStock - (_branch ? branchQty_(pr.id, _branch) : pr.stock), 4), oldStock = pr.stock;
  if (Math.abs(diff) < 1e-9) fail_('The stock is already ' + newStock);
  if (_branch) newStock = round_(pr.stock + diff, 4); // the shop total moves by what this branch counted
  // The value at average cost: a shortage (lost, damaged) is a loss, a surplus a gain; both count in net profit.
  var value = round_(diff * num_(pr.cost_price));
  update_('Products', pr.id, { stock: newStock });
  evBatch_(user, [{ product_id: pr.id, product_name: pr.name, event: 'stock_adjust', ref_type: 'adjust', qty: diff, amount: value, note: p.note || 'Manual stock adjustment' }]);
  audit_(user, 'stock_adjust', { product: pr.name, from: oldStock, to: newStock, value: value, note: p.note || '' });
  return true;
}

/* ---- Stock count (audit): count the shelves by scanning, compare with the system, fix every difference
 * in one step. The count itself is kept in the browser while counting; only the result reaches the server.
 * Sales made while counting are allowed: each product moves by (counted − system stock when counting began). */
function stockCountStart_(p, user) {
  var cat = String(p.category_id || ''), showCost = can_(user, 'cost'), serials = {};
  all_('SerialItems').forEach(function (s) { if (s.status === 'in_stock' && (!_branch || serialBranch_(s.id) === _branch)) (serials[s.product_id] = serials[s.product_id] || []).push(String(s.serial)); });
  var cats = indexBy_(all_('Categories'));
  var list = all_('Products').filter(function (pr) { return pr.active && !isService_(pr) && (!cat || pr.category_id === cat || pr.subcategory_id === cat); })
    .sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); })
    .map(function (pr) {
      var serial = isSerialProduct_(pr);
      return { id: pr.id, name: pr.name, sku: pr.sku || '', barcode: pr.barcode || '', unit: pr.unit || '', category: (cats[pr.category_id] || {}).name || '',
        stock: _branch ? branchQty_(pr.id, _branch) : num_(pr.stock), cost: showCost ? num_(pr.cost_price) : null, serial: serial, serials: serial ? (serials[pr.id] || []).sort() : [] };
    });
  return { at: now_(), branch_id: _branch, category_id: cat, category: cat ? (cats[cat] || {}).name || '' : '', products: list };
}
function stockCountApply_(p, user) {
  if (branchesOn_() && p.branch_id !== _branch) fail_('This stock count belongs to another branch or an older version. Start a new count in this branch');
  var name = String(p.name || '').trim().slice(0, 120) || 'Stock count';
  var lines = Array.isArray(p.lines) ? p.lines : [];
  if (!lines.length) fail_('Count at least one product');
  if (lines.length > 20000) fail_('Too many products in one count');
  var pmap = indexBy_(all_('Products')), seen = {}, changed = [], rows = [], events = [], totalValue = 0, short = 0, over = 0;
  lines.forEach(function (l) {
    var pr = pmap[l.product_id]; if (!pr || isService_(pr)) fail_('A counted product no longer exists');
    if (seen[pr.id]) fail_(pr.name + ' is listed twice'); seen[pr.id] = 1;
    var counted = inventoryQuantity_(l.counted, pr.name, true), expected = inventoryQuantity_(l.expected, pr.name, true);
    if (counted < 0) fail_('Counted quantity cannot be negative (' + pr.name + ')');
    if (!isDecimalUnit_(pr.unit) && counted % 1 !== 0) fail_('Count of ' + pr.name + ' must be a whole number');
    var diff = round_(counted - expected, 4), row = { product_id: pr.id, name: pr.name, unit: pr.unit || '', expected: expected, counted: counted, difference: diff, serial: isSerialProduct_(pr) };
    if (row.serial) { row.missing = (l.missing || []).slice(0, 500).map(String); row.extra = (l.extra || []).slice(0, 500).map(String); }
    if (Math.abs(diff) >= 1e-9) { if (diff < 0) short++; else over++; }
    if (Math.abs(diff) >= 1e-9 && !row.serial) {
      var now = num_(pr.stock), target = round_(now + diff, 4);
      if (target < 0) fail_(pr.name + ': the count would make the stock negative (' + target + '). Count it again');
      var value = round_(diff * num_(pr.cost_price));
      row.from = now; row.to = target; row.value = value; totalValue += value;
      changed.push({ id: pr.id, stock: target });
      events.push({ product_id: pr.id, product_name: pr.name, event: 'stock_adjust', ref_type: 'adjust', qty: diff, amount: value, note: 'Stock count: ' + name });
    }
    rows.push(row);
  });
  changed.forEach(function (c) { update_('Products', c.id, { stock: c.stock }); });
  if (events.length) evBatch_(user, events);
  var rec = { id: uid_(), no: nextNo_('seq_stock_count', 'SC-'), name: name, note: String(p.note || '').trim().slice(0, 300), started_at: String(p.started_at || '').slice(0, 19),
    applied_at: now_(), by: user.name, counted: rows.length, short: short, over: over, adjusted: changed.length, value: round_(totalValue), lines: rows };
  insert_('AuditLog', { ts: rec.applied_at, user: user.name, action: 'stock_count', detail: JSON.stringify(rec) });
  if (!can_(user, 'cost')) { rec.value = null; rec.lines.forEach(function (r) { delete r.value; }); }
  return rec;
}
function stockCountHistory_(p, user) {
  var showCost = can_(user, 'cost');
  return all_('AuditLog').filter(function (r) { return r.action === 'stock_count'; }).map(function (r) {
    var d = {}; try { d = JSON.parse(r.detail || '{}'); } catch (e) {}
    if (!showCost) { d.value = null; (d.lines || []).forEach(function (l) { delete l.value; }); }
    return d;
  }).filter(function (d) { return d.id; }).sort(function (a, b) { return String(b.applied_at).localeCompare(String(a.applied_at)); }).slice(0, 200);
}

/* ============================================================================
 *  7. CUSTOMERS & SUPPLIERS
 * ========================================================================== */
/** Changing an opening balance rewrites every later balance, so each change is written to the audit log. */
function auditOpening_(user, kind, rec, from, to) {
  if (lockedUntil_() && num_(from) !== num_(to)) fail_('Opening balances cannot change while books are closed. Reopen the books first, or enter a dated payment instead');
  if (Math.abs(num_(from) - num_(to)) < 0.005) return;
  audit_(user, kind + '_opening_balance', { id: rec.id, name: rec.name, from: round_(num_(from)), to: round_(num_(to)) });
}
function joinList_(v, sep) { return (Array.isArray(v) ? v : String(v || '').split(sep)).map(function (x) { return String(x).trim(); }).filter(Boolean).join(sep); }

/** References survive cancellation: only a completely unused party may be deleted. */
function partyHistory_() {
  if (!_txn && _mem.__partyHistory) return _mem.__partyHistory;
  var history = { customer: {}, supplier: {} };
  var tables = { customer: ['Sales','SalesReturns','CustomerLedger','Repairs','WarrantyClaims'], supplier: ['Purchases','PurchaseReturns','SupplierLedger'] };
  Object.keys(tables).forEach(function(kind) {
    tables[kind].forEach(function(name) {
      all_(name).forEach(function(row) { var id = row[kind + '_id']; if (id) history[kind][id] = true; });
    });
  });
  // Combined customer/supplier profiles represent the same party on both sides.
  all_('Customers').forEach(function(c) { if (c.link_id && history.supplier[c.link_id]) history.customer[c.id] = true; });
  all_('Suppliers').forEach(function(c) { if (c.link_id && history.customer[c.link_id]) history.supplier[c.id] = true; });
  if (!_txn) _mem.__partyHistory = history;
  return history;
}
function customersList_() {
  var bal = customerBalances_(), sb = null, history = partyHistory_().customer, promises = customerPromises_(), limits = creditLimits_();
  return all_('Customers').map(function (c) {
    var o = Object.assign({}, c); delete o._row; o.balance = bal[c.id] || 0;
    if (promises[c.id] && o.balance > 0.005) o.next_payment_date = promises[c.id]; o.has_history = !!history[c.id]; o.combined = !!c.link_id;
    if (c.link_id) { sb = sb || supplierBalances_(); o.link_balance = sb[c.link_id] || 0; }
    var cl = limits[c.id]; if (cl && isFinite(Number(cl.limit))) { o.credit_limit = round_(Number(cl.limit)); o.credit_limit_by = cl.by || ''; o.credit_limit_at = cl.at || ''; }
    return o;
  });
}
/** Lists used by pickers must not expose unrelated financial accounts. */
function visibleCustomers_(user) {
  return customersList_().map(function(c) {
    if (!can_(user,'customers') && !can_(user,'pos')) return {id:c.id,name:c.name,phones:c.phones,addresses:c.addresses,active:c.active};
    var o=Object.assign({},c); if (!can_(user,'customers')) delete o.opening_balance; if (!can_(user,'suppliers')) delete o.link_balance; return o;
  });
}
function visibleSuppliers_(user) {
  return suppliersList_().map(function(c) { var o=Object.assign({},c); if (!can_(user,'suppliers')) delete o.opening_balance; if (!can_(user,'customers')) delete o.link_balance; return o; });
}
/* ---- Customer credit limits. The Administrator sets them in the customer's popup (Customers); they are kept in
 * Settings 'credit_limits' as { customer id: { limit, by, at } }. A sale (POS, edit, exchange, repair or service bill,
 * online order) that leaves the customer owing more than the limit is refused for managers and staff. An
 * Administrator gets the same message first and may go on (credit_override). Payments and returns never count. */
var _creditOk = false;
function creditLimits_() { var v = jsonSetting_('credit_limits', {}); return v && !Array.isArray(v) ? v : {}; }
function creditLimitOf_(id) { var r = creditLimits_()[id]; return r && r.limit !== '' && r.limit !== null && isFinite(Number(r.limit)) ? round_(Number(r.limit)) : null; }
function creditMoney_(n) {
  var v = round_(n), neg = v < 0, parts = Math.abs(v).toFixed(2).replace(/\.00$/, '').split('.');
  var x = parts[0], last = x.slice(-3), rest = x.slice(0, -3);
  if (rest) last = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + last; // 1,23,456 like the app
  return (neg ? '-' : '') + String(getSetting_('currency', 'Tk') || 'Tk') + ' ' + last + (parts[1] ? '.' + parts[1] : '');
}
/** Refuse a sale that takes the customer's due above the limit (before: due before this sale, after: with it). */
function creditGate_(user, customer, before, after) {
  if (!customer || after <= before + 0.005) return;
  var limit = creditLimitOf_(customer.id);
  if (limit === null || after <= limit + 0.005) return;
  if (user && user.role === 'admin' && _creditOk) return;
  var over = round_(after - limit), need = round_(Math.min(over, after - before));
  fail_('Credit limit reached: ' + customer.name + ' would owe ' + creditMoney_(after) + ', above the credit limit of ' + creditMoney_(limit) +
    ' (' + creditMoney_(over) + ' over). Take at least ' + creditMoney_(need) + ' more now' +
    (user && user.role === 'admin' ? ', or confirm to sell on credit anyway.' : ', or ask the Administrator to raise the limit.'));
}
/** Administrator only: set, change or remove (limit '' / null) a customer's credit limit. */
function customerCreditLimit_(p, user) {
  if (!user || user.role !== 'admin') fail_('Only an Administrator can set credit limits');
  var c = all_('Customers').filter(function (x) { return x.id === p.id; })[0]; if (!c) fail_('Customer not found');
  var off = p.limit === null || p.limit === '' || p.limit === undefined, lim = off ? null : Number(p.limit);
  if (!off && (!isFinite(lim) || lim < 0 || lim > 1e12)) fail_('Enter a credit limit of 0 or more');
  var all = creditLimits_(), before = all[c.id] ? all[c.id].limit : null;
  if (off) delete all[c.id]; else all[c.id] = { limit: round_(lim), by: user.name || user.username || '', at: now_() };
  setSetting_('credit_limits', JSON.stringify(all));
  audit_(user, 'credit_limit', { customer: c.name, from: before === null || before === undefined ? 'no limit' : before, to: off ? 'no limit' : round_(lim) });
  var due = round_(customerBalances_()[c.id] || 0);
  return { id: c.id, credit_limit: off ? null : round_(lim), credit_limit_by: off ? '' : all[c.id].by, credit_limit_at: off ? '' : all[c.id].at, balance: due,
    above: !off && due > round_(lim) + 0.005 };
}
function customerSave_(p, user) {
  var name = String(p.name || '').trim(); if (!name) fail_('Customer name is required');
  var combined = p.combined === undefined ? undefined : (p.combined === true || p.combined === 'true');
  var current = p.id ? all_('Customers').filter(function (c) { return c.id === p.id; })[0] : null;
  if (p.id) { need_(user, 'customers'); if (!current) fail_('Customer record not found'); }
  if (combined || (current && current.link_id)) need_(user, 'suppliers'); // all permissions before the first write
  var phones = joinList_(p.phones, ',');
  if (p.id && !p.allow_duplicate_phone) {
    var duplicate = customerByPhone_(phones, p.id);
    if (duplicate) fail_('DUPLICATE_PHONE: this phone number already belongs to customer ' + duplicate.name);
  }
  var row = { name: name, phones: phones, addresses: joinList_(p.addresses, '|'), note: p.note || '' };
  if (p.id) {
    need_(user, 'customers');
    row.opening_balance = num_(p.opening_balance);
    if (p.active !== undefined) row.active = p.active === true || p.active === 'true';
    var oldOpening = current.opening_balance;
    var upd = update_('Customers', p.id, row);
    auditOpening_(user, 'customer', upd, oldOpening, row.opening_balance);
    var comb = combined;
    if (comb && !upd.link_id) need_(user, 'suppliers');
    if (comb !== undefined || upd.link_id) return syncCombined_('customer', upd, comb === undefined ? !!upd.link_id : comb);
    return upd;
  }
  row.opening_balance = can_(user, 'customers') ? num_(p.opening_balance) : 0;
  var dupC = !p.allow_duplicate_phone && customerByPhone_(phones);
  if (dupC) fail_('DUPLICATE_PHONE: this phone number already belongs to customer ' + dupC.name);
  row.active = true; row.created_at = now_();
  var ins = insert_('Customers', row);
  auditOpening_(user, 'customer', ins, 0, row.opening_balance);
  if (combined) return syncCombined_('customer', ins, true);
  return ins;
}
/** Phone numbers compare by their last 10 digits, so 01712…, +8801712… and 8801712… are the same number. */
function phoneKey_(ph) { var d = String(ph || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : d; }
function customerByPhone_(phones, exceptId) {
  var want = {}; parseList_(phones).forEach(function (ph) { var k = phoneKey_(ph); if (k.length >= 6) want[k] = 1; });
  if (!Object.keys(want).length) return null;
  return all_('Customers').filter(function (c) { return c.id !== exceptId && c.active && parseList_(c.phones).some(function (ph) { return want[phoneKey_(ph)]; }); })[0] || null;
}
function customerQuickAdd_(p, user) {
  if (!String(p.name || '').trim()) fail_('Customer name is required');
  if (!String(p.phone || '').trim()) fail_('Phone is required');
  var same = customerByPhone_(p.phone);
  if (same) fail_('DUPLICATE_PHONE: ' + String(p.phone).trim() + ' already belongs to customer ' + same.name + '. Select that customer instead.');
  var c = insert_('Customers', { name: String(p.name).trim(), phones: String(p.phone).trim(), addresses: String(p.address || '').trim(), opening_balance: 0, note: '', active: true, created_at: now_() });
  var o = Object.assign({}, c); delete o._row; o.balance = 0; return o;
}
function suppliersList_() {
  var bal = supplierBalances_(), cb = null, history = partyHistory_().supplier;
  return all_('Suppliers').map(function (c) {
    var o = Object.assign({}, c); delete o._row; o.balance = bal[c.id] || 0; o.has_history = !!history[c.id]; o.combined = !!c.link_id;
    if (c.link_id) { cb = cb || customerBalances_(); o.link_balance = cb[c.link_id] || 0; }
    return o;
  });
}
/* Combined party: one person who is both a customer and a supplier (e.g. CASH SALE / CASH PURCHASE, or a
 * dealer you buy from and sell to). Each side keeps its own ledger; the twin record is created and kept in sync. */
function syncCombined_(kind, rec, combined) {
  var other = kind === 'customer' ? 'Suppliers' : 'Customers', self = kind === 'customer' ? 'Customers' : 'Suppliers';
  var twin = rec.link_id ? all_(other).filter(function (x) { return x.id === rec.link_id; })[0] : null;
  if (!combined) {
    if (twin) { update_(other, twin.id, { link_id: '' }); update_(self, rec.id, { link_id: '' }); }
    return update_(self, rec.id, {});
  }
  var shared = kind === 'customer'
    ? { name: rec.name, phones: rec.phones, address: String(rec.addresses || '').split('|').filter(Boolean).join(', '), note: rec.note, active: rec.active }
    : { name: rec.name, phones: rec.phones, addresses: rec.address || '', note: rec.note, active: rec.active };
  if (!twin) { // reuse an unlinked record with the same name, otherwise create one
    twin = all_(other).filter(function (x) { return !x.link_id && nameKey_(x.name) === nameKey_(rec.name); })[0];
    if (!twin) twin = insert_(other, Object.assign({ opening_balance: 0, created_at: now_() }, shared));
  }
  shared.link_id = rec.id;
  update_(other, twin.id, shared);
  return update_(self, rec.id, { link_id: twin.id });
}
function supplierSave_(p, user) {
  var name = String(p.name || '').trim(); if (!name) fail_('Supplier name is required');
  var row = { name: name, phones: joinList_(p.phones, ','), address: p.address || '', opening_balance: num_(p.opening_balance), note: p.note || '' };
  var combined = p.combined === undefined ? undefined : (p.combined === true || p.combined === 'true');
  if (combined) need_(user, 'customers');
  if (p.id) {
    if (p.active !== undefined) row.active = p.active === true || p.active === 'true';
    var curS = all_('Suppliers').filter(function (x) { return x.id === p.id; })[0]; if (!curS) fail_('Supplier record not found');
    if (curS.link_id) need_(user, 'customers');
    var oldS = curS.opening_balance;
    var upd = update_('Suppliers', p.id, row);
    auditOpening_(user, 'supplier', upd, oldS, row.opening_balance);
    if (combined !== undefined || upd.link_id) return syncCombined_('supplier', upd, combined === undefined ? !!upd.link_id : combined);
    return upd;
  }
  row.active = true; row.created_at = now_();
  var ins = insert_('Suppliers', row);
  auditOpening_(user, 'supplier', ins, 0, row.opening_balance);
  return combined ? syncCombined_('supplier', ins, true) : ins;
}

/** Customers / Suppliers from an Excel or CSV file. rows = [{name, phones, address, opening_balance, note}];
 * a row already in the list (same name and phone), a phone another customer has, or a bad row is skipped and reported. */
function partyImport_(p, user, kind) {
  var rows = Array.isArray(p.rows) ? p.rows : [];
  if (!rows.length) fail_('The file has no rows to import');
  if (rows.length > 2000) fail_('Import up to 2000 rows at a time');
  var table = kind === 'customer' ? 'Customers' : 'Suppliers', added = 0, skipped = [];
  var keysOf = function (phones) { return parseList_(phones).map(phoneKey_).filter(function (k) { return k.length >= 6; }).sort().join(','); };
  rows.forEach(function (r, i) {
    try {
      var name = String(r.name || '').trim(); if (!name) fail_('Name is empty');
      var phones = parseList_(String(r.phones || r.phone || '').replace(/[;\/\n]+/g, ','));
      var phoneKeys = keysOf(phones.join(','));
      if (all_(table).some(function (x) { return x.active && nameKey_(x.name) === nameKey_(name) && keysOf(x.phones) === phoneKeys; })) fail_('Already in the list');
      var ob = String(r.opening_balance === undefined || r.opening_balance === null ? '' : r.opening_balance).replace(/[,\s৳]|tk/gi, '');
      if (ob !== '' && !isFinite(Number(ob))) fail_('Opening balance is not a number');
      var x = { name: name, phones: phones, note: String(r.note || '').trim(), opening_balance: ob === '' ? 0 : Number(ob) };
      if (kind === 'customer') { x.addresses = String(r.address || '').trim() ? [String(r.address).trim()] : []; customerSave_(x, user); }
      else { x.address = String(r.address || '').trim(); supplierSave_(x, user); }
      added++;
    } catch (e) {
      skipped.push({ row: i + 2, value: String(r.name || ''), reason: String(e && e.message ? e.message : e).replace(/^DUPLICATE_PHONE:\s*/, '') });
    }
  });
  audit_(user, kind + 's_import', { added: added, skipped: skipped.length });
  return { added: added, skipped: skipped };
}

/* ============================================================================
 *  8. ACCOUNTS (cash / bank / MFS)
 * ========================================================================== */
function accountsList_() {
  var bal = accountBalances_(), history = {};
  all_('AccountTxns').forEach(function(t) { history[t.account_id] = true; });
  all_('Expenses').forEach(function(t) { history[t.account_id] = true; });
  return all_('Accounts').map(function (a) { var o = Object.assign({}, a); delete o._row; o.balance = bal[a.id] || 0; o.has_history = !!history[a.id]; return o; });
}
function accountScope_(user) {
  var fixed = branchFixed_(user), branches = fixed ? accountBranches_() : {};
  return function (id) { return !fixed || !branches[id] || branches[id] === fixed; };
}
function requireAccountScope_(id, user) {
  if (id && !accountScope_(user)(id)) fail_('Permission denied: this account belongs to another branch');
}
function accountSave_(p, user) {
  requireAccountScope_(p.id, user);
  var name = String(p.name || '').trim(); if (!name) fail_('Account name is required');
  var type = ['cash', 'bank', 'mfs'].indexOf(p.type) >= 0 ? p.type : 'bank';
  var row = { name: name, type: type, number: p.number || '', opening_balance: num_(p.opening_balance) };
  if (p.id) {
    if (p.active !== undefined) row.active = p.active === true || p.active === 'true';
    var curA = all_('Accounts').filter(function (x) { return x.id === p.id; })[0]; if (!curA) fail_('Account not found');
    var oldA = curA.opening_balance, updA = update_('Accounts', p.id, row);
    auditOpening_(user, 'account', updA, oldA, row.opening_balance);
    return updA;
  }
  row.active = true; row.created_at = now_();
  var insA = insert_('Accounts', row);
  auditOpening_(user, 'account', insA, 0, row.opening_balance);
  return insA;
}
/** Delete accounts that were never used: no money moved in or out (even cancelled entries), no opening balance,
 *  not named on an expense, return or monthly expense. One active account must remain. All or nothing. */
function accountDelete_(p, user) {
  var ids = (Array.isArray(p.ids) ? p.ids : [p.id]).filter(Boolean).map(String);
  if (!ids.length) fail_('Choose the accounts to delete');
  ids.forEach(function (id) { requireAccountScope_(id, user); });
  var accs = all_('Accounts'), byId = indexBy_(accs), want = {};
  ids.forEach(function (id) { if (!byId[id]) fail_('Account not found'); want[id] = 1; });
  var used = {}, mark = function (id, why) { if (want[id]) (used[id] = used[id] || {})[why] = 1; };
  all_('AccountTxns').forEach(function (t) { mark(t.account_id, 'transactions'); });
  all_('Expenses').forEach(function (e) { mark(e.account_id, 'expenses'); });
  all_('SalesReturns').forEach(function (r) { mark(r.refund_account_id, 'sales returns'); });
  all_('PurchaseReturns').forEach(function (r) { mark(r.account_id, 'purchase returns'); });
  recurringTemplates_().forEach(function (t) { mark(t.account_id, 'monthly expenses'); });
  ids.forEach(function (id) { if (Math.abs(num_(byId[id].opening_balance)) > 0.005) mark(id, 'an opening balance'); });
  var blocked = ids.filter(function (id) { return used[id]; });
  if (blocked.length) fail_(blocked.map(function (id) { return byId[id].name + ' (' + Object.keys(used[id]).join(', ') + ')'; }).join('; ') +
    (blocked.length === 1 ? ' has' : ' have') + ' history, so ' + (blocked.length === 1 ? 'it' : 'they') + ' cannot be deleted. Make ' + (blocked.length === 1 ? 'it' : 'them') + ' inactive instead.');
  if (!accs.some(function (a) { return a.active && !want[a.id]; })) fail_('Keep at least one active account');
  ids.forEach(function (id) { remove_('Accounts', id); });
  audit_(user, 'account_delete', { names: ids.map(function (id) { return byId[id].name; }) });
  return { deleted: ids.length };
}
function accountEntry_(p, user) { // owner deposit / withdrawal / transfer
  requireAccountScope_(p.account_id, user);
  if (p.kind === 'transfer') requireAccountScope_(p.to_account_id, user);
  var amt = round_(p.amount); if (amt <= 0) fail_('Amount must be greater than 0');
  var accs = indexBy_(all_('Accounts'));
  var date = bookDate_(p.date, 'account entry');
  audit_(user, 'account_' + (p.kind || 'deposit'), { amount: amt, from: p.account_id, to: p.to_account_id || '', note: p.note || '' });
  if (p.kind === 'transfer') {
    if (!accs[p.account_id] || !accs[p.account_id].active || !accs[p.to_account_id] || !accs[p.to_account_id].active) fail_('Select two active accounts');
    if (p.account_id === p.to_account_id) fail_('Choose two different accounts');
    var ref = uid_();
    acctTxn_(p.account_id, 'out', amt, 'transfer', ref, 'Transfer to ' + accs[p.to_account_id].name + (p.note ? ' — ' + p.note : ''), user, date);
    acctTxn_(p.to_account_id, 'in', amt, 'transfer', ref, 'Transfer from ' + accs[p.account_id].name + (p.note ? ' — ' + p.note : ''), user, date);
  } else {
    if (!accs[p.account_id] || !accs[p.account_id].active) fail_('Select an active account');
    var dir = p.kind === 'withdraw' ? 'out' : 'in';
    acctTxn_(p.account_id, dir, amt, 'manual', uid_(), (dir === 'in' ? 'Deposit' : 'Withdrawal') + (p.note ? ' — ' + p.note : ''), user, date);
  }
  return true;
}
/* ---- Day close: count the cash in an account (usually the drawer) and compare it with the books ----
 * The count is kept as a 'day_close' record in the audit log. A difference can be booked as a normal
 * deposit / withdrawal (ref_type 'manual'), so balances, ledgers and reversal work as for any other entry. */
var DAY_CLOSE_GROUPS = { sale: 'Sales received', sale_cancel: 'Cancelled invoices refunded', cpay: 'Customer due payments', sreturn: 'Sales refunds', exchange: 'Exchanges', claim: 'Warranty claims',
  expense: 'Expenses paid', purchase: 'Purchase payments', spay: 'Supplier payments', preturn: 'Purchase return refunds', transfer: 'Transfers', manual: 'Deposits & withdrawals' };
function dayCloses_() {
  // A close that was reopened later (a 'day_reopen' entry after it) stays in the history, marked reopened.
  var reopened = {};
  all_('AuditLog').forEach(function (r) {
    if (r.action !== 'day_reopen') return;
    var d = {}; try { d = JSON.parse(r.detail || '{}'); } catch (e) {}
    var k = d.account_id + '|' + d.date; if (!reopened[k] || r._row > reopened[k].row) reopened[k] = { row: r._row, by: r.user, at: r.ts, reason: d.reason || '' };
  });
  return all_('AuditLog').filter(function (r) { return r.action === 'day_close'; }).map(function (r) {
    var d = {}; try { d = JSON.parse(r.detail || '{}'); } catch (e) {}
    d.id = r.id; d.closed_at = r.ts; d.closed_by = r.user;
    var re = reopened[d.account_id + '|' + d.date];
    if (re && re.row > r._row) { d.reopened = true; d.reopened_by = re.by; d.reopened_at = re.at; d.reopen_reason = re.reason; }
    return d;
  }).filter(function (d) { return d.date && d.account_id; });
}
/** Rewrite the closed-days list from the day close history (after every close and reopen). */
function dayLocksRebuild_() {
  var m = {};
  dayCloses_().forEach(function (c) { if (!c.reopened) (m[c.account_id] = m[c.account_id] || []).push(c.date); });
  Object.keys(m).forEach(function (k) { m[k] = m[k].filter(function (d, i, a) { return a.indexOf(d) === i; }).sort(); });
  setSetting_('day_close_locks', JSON.stringify(m));
}
function dayCloseReopen_(p, user) {
  requireAccountScope_(p.account_id, user);
  confirmAdmin_(user, p.password);
  var reason = String(p.reason || '').trim().slice(0, 300); if (!reason) fail_('Write why the day is reopened');
  var date = String(p.date || '').slice(0, 10); if (!isDate_(date)) fail_('Choose a valid date');
  lockCheck_(date, 'a day close');
  var c = dayCloses_().filter(function (x) { return x.account_id === p.account_id && x.date === date && !x.reopened; }).pop();
  if (!c) fail_('That day is not closed');
  insert_('AuditLog', { ts: now_(), user: user.name, action: 'day_reopen', detail: JSON.stringify({ date: date, account_id: c.account_id, account_name: c.account_name, reason: reason }) });
  dayLocksRebuild_();
  return dayCloseGet_({ account_id: c.account_id, date: date }, user);
}
function dayCloseFigures_(acc, date) {
  var opening = num_(acc.opening_balance), lines = {}, totIn = 0, totOut = 0;
  all_('AccountTxns').forEach(function (t) {
    if (t.account_id !== acc.id || t.voided) return;
    var a = num_(t.amount), sign = t.direction === 'in' ? 1 : -1, d = String(t.date).slice(0, 10);
    if (d < date) { opening += sign * a; return; }
    if (d > date) return;
    var key = (DAY_CLOSE_GROUPS[t.ref_type] ? t.ref_type : 'other') + ':' + t.direction;
    var l = lines[key] = lines[key] || { type: t.ref_type || 'other', label: DAY_CLOSE_GROUPS[t.ref_type] || 'Other', direction: t.direction, amount: 0, count: 0 };
    l.amount = round_(l.amount + a); l.count++;
    if (sign > 0) totIn += a; else totOut += a;
  });
  var list = Object.keys(lines).map(function (k) { return lines[k]; }).sort(function (a, b) { return (a.direction === b.direction ? 0 : a.direction === 'in' ? -1 : 1) || b.amount - a.amount; });
  return { opening: round_(opening), in: round_(totIn), out: round_(totOut), expected: round_(opening + totIn - totOut), lines: list };
}
function dayCloseGet_(p, user) {
  requireAccountScope_(p.account_id, user);
  var allowed = accountScope_(user);
  var accs = all_('Accounts').filter(function (a) { return a.active && allowed(a.id); });
  if (!accs.length) fail_('Add an account first (Cash, bank & MFS)');
  var acc = accs.filter(function (a) { return a.id === p.account_id; })[0] || accs.filter(function (a) { return a.type === 'cash'; })[0] || accs[0];
  var today = today_(), date = p.date ? String(p.date).slice(0, 10) : today;
  if (!isDate_(date)) fail_('Choose a valid date');
  if (date > today) fail_('A day that has not happened yet cannot be closed');
  var closes = dayCloses_();
  var done = closes.filter(function (c) { return c.account_id === acc.id && c.date === date && !c.reopened; }).pop() || null;
  var history = closes.filter(function (c) { return c.account_id === acc.id; }).sort(function (a, b) { return b.date.localeCompare(a.date) || String(b.closed_at).localeCompare(String(a.closed_at)); }).slice(0, 60);
  return Object.assign({ date: date, today: today, account: { id: acc.id, name: acc.name, type: acc.type },
    accounts: accs.map(function (a) { return { id: a.id, name: a.name, type: a.type }; }), closed: done, locked: !!done && dayLockOn_(), history: history }, dayCloseFigures_(acc, date));
}
function requireCloseBalance_(expected, actual) {
  if (expected === undefined) return; // Older callers do not send the reviewed balance.
  if (typeof expected !== 'number' || !isFinite(expected) || Math.abs(expected - actual) > 0.005)
    fail_('Expected balance changed. Review the latest figures and try again.');
}
function dayCloseSave_(p, user) {
  requireAccountScope_(p.account_id, user);
  var acc = all_('Accounts').filter(function (a) { return a.id === p.account_id && a.active; })[0]; if (!acc) fail_('Select an active account');
  var date = bookDate_(p.date, 'day close');
  if (dayCloses_().some(function (c) { return c.account_id === acc.id && c.date === date && !c.reopened; })) fail_(acc.name + ' is already closed for ' + date);
  var notes = {}, fromNotes = 0, hasNotes = false;
  Object.keys(p.notes || {}).forEach(function (k) {
    var face = Number(k), n = Number(p.notes[k]);
    if (!(face > 0) || !isFinite(n) || n < 0 || Math.floor(n) !== n) fail_('Note and coin counts must be whole numbers, 0 or more');
    if (n) { notes[k] = n; fromNotes += face * n; hasNotes = true; }
  });
  var counted = p.counted === '' || p.counted === undefined || p.counted === null ? NaN : Number(p.counted);
  if (!isFinite(counted) || counted < 0) fail_('Enter the counted amount (0 or more)');
  counted = round_(counted);
  if (hasNotes && Math.abs(round_(fromNotes) - counted) > 0.005) fail_('The counted amount does not match the notes and coins (' + round_(fromNotes) + ')');
  var f = dayCloseFigures_(acc, date);
  requireCloseBalance_(p.expected, f.expected);
  var diff = round_(counted - f.expected), note = String(p.note || '').trim().slice(0, 300);
  if (Math.abs(diff) > 0.005 && !note) fail_('Write a note explaining the ' + (diff < 0 ? 'shortage' : 'extra cash'));
  var adjustment = '';
  if (p.adjust && Math.abs(diff) > 0.005) {
    var t = acctTxn_(acc.id, diff > 0 ? 'in' : 'out', Math.abs(diff), 'manual', uid_(), (diff > 0 ? 'Deposit' : 'Withdrawal') + ' — cash count ' + (diff > 0 ? 'extra' : 'shortage') + ' on ' + date + ' — ' + note, user, date);
    adjustment = t && t.id ? t.id : '';
  }
  var rec = { date: date, account_id: acc.id, account_name: acc.name, opening: f.opening, in: f.in, out: f.out, expected: f.expected, counted: counted,
    difference: diff, notes: notes, note: note, adjusted: !!adjustment, adjustment_id: adjustment, lines: f.lines };
  // Not audit_(): that one swallows errors, and a count that was not saved must not look saved.
  var row = insert_('AuditLog', { ts: now_(), user: user.name, action: 'day_close', detail: JSON.stringify(rec) });
  dayLocksRebuild_();
  return Object.assign(rec, { id: row && row.id, closed_at: row && row.ts, closed_by: user.name });
}
/* ---- Shifts: a cashier opens a shift with the cash counted in the drawer and closes it by counting again.
 * Expected = opening + money in − money out in that drawer since the shift opened (with "each cashier opens
 * their own shift", only that cashier's own entries). Open shifts live in Settings 'open_shifts' (small, read
 * on every sale when shifts are required); every open and close is also kept in the audit log, which is the
 * shift history. Cash-count corrections are book entries, not cash moving, so they never count in a shift. */
var SHIFT_PREFIX = 'SH-';
function shiftMode_() { return getSetting_('shift_mode', 'cashier') === 'shared' ? 'shared' : 'cashier'; }
function shiftRequired_() { return getSetting_('shift_required', 'false') === 'true'; }
function openShifts_() { var a = null; try { a = JSON.parse(getSetting_('open_shifts', '[]')); } catch (e) {} return Array.isArray(a) ? a : []; }
function saveOpenShifts_(list) { setSetting_('open_shifts', JSON.stringify(list)); }
function shiftCanAll_(user) { return can_(user, 'accounts'); }
function shiftNeed_(user) { if (!can_(user, 'pos') && !can_(user, 'accounts')) fail_('Permission denied: ' + (PERMS.pos || 'pos')); }
/** Notes and coins → { notes, total, has }; fails on anything but whole counts. */
function cashNotes_(raw) {
  var notes = {}, total = 0, has = false;
  Object.keys(raw || {}).forEach(function (k) {
    var face = Number(k), n = Number(raw[k]);
    if (!(face > 0) || !isFinite(n) || n < 0 || Math.floor(n) !== n) fail_('Note and coin counts must be whole numbers, 0 or more');
    if (n) { notes[k] = n; total += face * n; has = true; }
  });
  return { notes: notes, total: round_(total), has: has };
}
function cashCounted_(p, what) {
  var c = cashNotes_(p.notes);
  var v = p.counted === '' || p.counted === undefined || p.counted === null ? NaN : Number(p.counted);
  if (!isFinite(v) || v < 0) fail_('Enter the ' + what + ' (0 or more)');
  v = round_(v);
  if (c.has && Math.abs(c.total - v) > 0.005) fail_('The ' + what + ' does not match the notes and coins (' + c.total + ')');
  return { counted: v, notes: c.notes };
}
function acctLastRow_() { var m = 0; all_('AccountTxns').forEach(function (t) { if (t._row > m) m = t._row; }); return m; }
function shiftFigures_(s, endRow) {
  var lines = {}, totIn = 0, totOut = 0;
  all_('AccountTxns').forEach(function (t) {
    if (t.account_id !== s.account_id || t.voided || t._row <= s.start_row || (endRow && t._row > endRow) || isCashCount_(t)) return;
    if (s.mode !== 'shared') {
      var cashier = branchGet_('d|ShiftCashier|' + t.id);
      if (cashier ? cashier.text !== s.user_id : shiftNames_(s).indexOf(t.user) < 0) return;
    }
    var a = num_(t.amount), key = (DAY_CLOSE_GROUPS[t.ref_type] ? t.ref_type : 'other') + ':' + t.direction;
    var l = lines[key] = lines[key] || { type: t.ref_type || 'other', label: DAY_CLOSE_GROUPS[t.ref_type] || 'Other', direction: t.direction, amount: 0, count: 0 };
    l.amount = round_(l.amount + a); l.count++;
    if (t.direction === 'in') totIn += a; else totOut += a;
  });
  var list = Object.keys(lines).map(function (k) { return lines[k]; }).sort(function (a, b) { return (a.direction === b.direction ? 0 : a.direction === 'in' ? -1 : 1) || b.amount - a.amount; });
  return { in: round_(totIn), out: round_(totOut), expected: round_(num_(s.opening) + totIn - totOut), lines: list };
}
function shiftHistory_() {
  return all_('AuditLog').filter(function (r) { return r.action === 'shift_close'; }).map(function (r) {
    var d = {}; try { d = JSON.parse(r.detail || '{}'); } catch (e) {} return d;
  }).filter(function (d) { return d.id && d.no; }).sort(function (a, b) { return String(b.closed_at).localeCompare(String(a.closed_at)); });
}
/** The open shift a sale by this user belongs to (null when none). */
function shiftFor_(user) {
  var allowed = accountScope_(user);
  var open = openShifts_().filter(function (s) { return allowed(s.account_id); });
  if (!open.length) return null;
  return shiftMode_() === 'shared' ? open[0] : open.filter(function (s) { return s.mode === 'shared' || s.user_id === user.id; })[0] || null;
}
/** With "Open a shift before selling" on, selling needs an open shift (own shift, or any shift when shared). */
function shiftGate_(user) {
  if (!shiftRequired_() || shiftFor_(user)) return;
  fail_(shiftMode_() === 'shared' ? 'Open a shift before selling — no cash drawer shift is open' : 'Open your shift before selling — count the cash in your drawer and open your shift');
}
/** Active accounts, cash drawers first, with what the last closed shift of each left in it. */
function shiftAccounts_(user) {
  var allowed = accountScope_(user);
  var last = {};
  shiftHistory_().forEach(function (h) { if (last[h.account_id] === undefined) last[h.account_id] = num_(h.counted); });
  return all_('Accounts').filter(function (a) { return a.active && allowed(a.id); }).sort(function (a, b) { return (a.type === 'cash' ? 0 : 1) - (b.type === 'cash' ? 0 : 1); })
    .map(function (a) { return { id: a.id, name: a.name, type: a.type, last_counted: last[a.id] === undefined ? null : last[a.id] }; });
}
/** Money entries carry the user's name, not their id: each name a person had is kept with the day it stopped
 *  being theirs, so a renamed person keeps their past collections (Settings 'uname_hist' = { user id: [{name, until}] }). */
function userNameHistory_() { return jsonSetting_('uname_hist', {}) || {}; }
function userNameHistoryAdd_(userId, name) {
  name = String(name || '').trim(); if (!name) return;
  var h = userNameHistory_(), list = Array.isArray(h[userId]) ? h[userId] : [];
  h[userId] = list.concat([{ name: name, until: today_() }]).slice(-20); setSetting_('uname_hist', JSON.stringify(h));
}
/** (name, date) → user id: whoever had that name on that day; otherwise whoever has it today. */
function userIdByName_() {
  var now = {}, past = {}, users = all_('Users'), hist = userNameHistory_();
  users.forEach(function (u) { now[u.name] = u.id; });
  users.forEach(function (u) {
    (Array.isArray(hist[u.id]) ? hist[u.id] : []).forEach(function (e) { if (e && e.name) (past[e.name] = past[e.name] || []).push({ id: u.id, until: String(e.until || '') }); });
  });
  Object.keys(past).forEach(function (n) { past[n].sort(function (a, b) { return a.until.localeCompare(b.until); }); });
  return function (name, date) {
    var d = String(date || '').slice(0, 10), list = past[name] || [];
    for (var i = 0; i < list.length; i++) if (d && d <= list[i].until) return list[i].id;
    return now[name] || '';
  };
}
function shiftView_(s) { return Object.assign({}, s, shiftFigures_(s)); }
/** Money is booked under the user's name, so a cashier renamed during an open shift keeps every name the shift knew. */
function shiftNames_(s) { return Array.isArray(s.user_names) && s.user_names.length ? s.user_names : [s.user]; }
function shiftRenamed_(userId, name) {
  var open = openShifts_(), changed = false;
  open.forEach(function (s) {
    if (s.user_id !== userId) return;
    var names = shiftNames_(s).slice(); if (names.indexOf(name) < 0) names.push(name);
    s.user_names = names; s.user = name; changed = true;
  });
  if (changed) saveOpenShifts_(open);
}
function shiftMine_(p, user) {
  shiftNeed_(user);
  var mine = shiftFor_(user);
  return { mode: shiftMode_(), required: shiftRequired_(), shift: mine ? shiftView_(mine) : null, can_sell: !shiftRequired_() || !!mine, accounts: shiftAccounts_(user) };
}
function shiftsList_(p, user) {
  shiftNeed_(user);
  var all = shiftCanAll_(user), today = today_(), allowed = accountScope_(user);
  var open = openShifts_().filter(function (s) { return allowed(s.account_id) && (all || s.user_id === user.id || s.mode === 'shared'); }).map(shiftView_);
  var hist = shiftHistory_().filter(function (h) { return allowed(h.account_id) && (all || h.user_id === user.id || h.closed_by === user.name); });
  var closedToday = hist.filter(function (h) { return String(h.closed_at).slice(0, 10) === today; });
  return { mode: shiftMode_(), required: shiftRequired_(), can_all: all, today: today, accounts: shiftAccounts_(user),
    open: open, history: hist.slice(0, 300),
    stats: { open: open.length, in_drawers: round_(open.reduce(function (t, s) { return t + s.expected; }, 0)), closed_today: closedToday.length,
      difference_today: round_(closedToday.reduce(function (t, h) { return t + num_(h.difference); }, 0)) },
    mine: (function () { var m = shiftFor_(user); return m ? m.id : ''; })() };
}
function shiftOpen_(p, user) {
  shiftNeed_(user);
  requireAccountScope_(p.account_id, user);
  var acc = all_('Accounts').filter(function (a) { return a.id === p.account_id && a.active; })[0]; if (!acc) fail_('Select an active cash drawer');
  var mode = shiftMode_(), open = openShifts_();
  if (mode === 'shared' && open.some(function (s) { return s.account_id === acc.id; })) fail_('A shift is already open on ' + acc.name);
  if (mode === 'cashier' && open.some(function (s) { return s.user_id === user.id; })) fail_('You already have an open shift — close it first');
  var c = cashCounted_({ counted: p.opening, notes: p.notes }, 'opening cash');
  var prev = shiftHistory_().filter(function (h) { return h.account_id === acc.id; })[0];
  var s = { id: uid_(), no: nextNo_('seq_shift', SHIFT_PREFIX), mode: mode, user: user.name, user_id: user.id, account_id: acc.id, account_name: acc.name,
    opened_at: now_(), date: today_(), opening: c.counted, opening_notes: c.notes, open_note: String(p.note || '').trim().slice(0, 300),
    start_row: acctLastRow_(), previous_counted: prev ? num_(prev.counted) : null };
  insert_('AuditLog', { ts: s.opened_at, user: user.name, action: 'shift_open', detail: JSON.stringify(s) });
  saveOpenShifts_(open.concat([s]));
  return shiftView_(s);
}
function shiftClose_(p, user) {
  shiftNeed_(user);
  var open = openShifts_(), s = open.filter(function (x) { return x.id === p.id; })[0];
  if (!s) fail_('That shift is not open (it may have been closed already)');
  requireAccountScope_(s.account_id, user);
  if (s.user_id !== user.id && s.mode !== 'shared' && !shiftCanAll_(user)) fail_('Only ' + s.user + ' or a manager can close this shift');
  var c = cashCounted_(p, 'counted total'), endRow = acctLastRow_(), f = shiftFigures_(s, endRow);
  requireCloseBalance_(p.expected, f.expected);
  var diff = round_(c.counted - f.expected), note = String(p.note || '').trim().slice(0, 300), date = today_();
  if (Math.abs(diff) > 0.005 && !note) fail_('Write a note explaining the ' + (diff < 0 ? 'shortage' : 'extra cash'));
  var adjustment = '';
  if (p.adjust && Math.abs(diff) > 0.005) {
    var t = acctTxn_(s.account_id, diff > 0 ? 'in' : 'out', Math.abs(diff), 'manual', uid_(), (diff > 0 ? 'Deposit' : 'Withdrawal') + ' — cash count ' + (diff > 0 ? 'extra' : 'shortage') + ' on ' + date + ' — ' + s.no + ': ' + note, user);
    adjustment = t && t.id ? t.id : '';
  }
  var rec = Object.assign({}, s, { closed_at: now_(), closed_by: user.name, end_row: endRow, in: f.in, out: f.out, expected: f.expected, counted: c.counted,
    notes: c.notes, difference: diff, note: note, adjusted: !!adjustment, adjustment_id: adjustment, lines: f.lines });
  // Not audit_(): that one swallows errors, and a close that was not saved must not look saved.
  insert_('AuditLog', { ts: rec.closed_at, user: user.name, action: 'shift_close', detail: JSON.stringify(rec) });
  saveOpenShifts_(open.filter(function (x) { return x.id !== s.id; }));
  return rec;
}

/* ---- Day book: every money entry of every account for the chosen days, with opening and closing balances,
 * and the business done on those days (sales, purchases, returns, expenses) — the shop's daily khata. */
var DAYBOOK_MAX = 5000;
function daybook_(p, user) {
  var t = today_(), from = String(p.from || t).slice(0, 10), to = String(p.to || from).slice(0, 10);
  if (!isDate_(from) || !isDate_(to)) fail_('Choose valid dates');
  if (from > to) { var x = from; from = to; to = x; }
  var allowed = accountScope_(user);
  var accs = all_('Accounts').filter(function (a) { return allowed(a.id); }), accIdx = indexBy_(accs), only = p.account_id ? accIdx[p.account_id] : null;
  if (p.account_id && !only) fail_('Account not found');
  var per = {};
  accs.forEach(function (a) { if (!only || a.id === only.id) per[a.id] = { id: a.id, name: a.name, type: a.type, active: !!a.active, opening: num_(a.opening_balance), in: 0, out: 0 }; });
  var entries = [];
  all_('AccountTxns').filter(function (r) { return !r.voided && per[r.account_id]; })
    .sort(function (a, b) { return String(a.date).localeCompare(String(b.date)) || a._row - b._row; })
    .forEach(function (r) {
      var d = String(r.date).slice(0, 10), a = num_(r.amount), acc = per[r.account_id];
      if (d > to) return;
      if (d < from) { acc.opening += r.direction === 'in' ? a : -a; return; }
      if (r.direction === 'in') acc.in += a; else acc.out += a;
      entries.push({ id: r.id, date: d, account_id: r.account_id, account_name: acc.name, direction: r.direction, amount: round_(a),
        type: r.ref_type || 'other', label: DAY_CLOSE_GROUPS[r.ref_type] || 'Other', note: r.note || '', user: r.user || '' });
    });
  var list = Object.keys(per).map(function (k) { var a = per[k]; a.opening = round_(a.opening); a.in = round_(a.in); a.out = round_(a.out); a.closing = round_(a.opening + a.in - a.out); return a; })
    .filter(function (a) { return a.active || a.opening || a.in || a.out; });
  var opening = round_(list.reduce(function (s, a) { return s + a.opening; }, 0)), run = opening;
  entries.forEach(function (e) { run = round_(run + (e.direction === 'in' ? e.amount : -e.amount)); e.balance = run; });
  var tin = round_(list.reduce(function (s, a) { return s + a.in; }, 0)), tout = round_(list.reduce(function (s, a) { return s + a.out; }, 0));
  var inRange = function (r) { var d = String(r.date).slice(0, 10); return d >= from && d <= to && r.status !== 'cancelled'; };
  var sum = function (rows, keys) { var o = { count: rows.length }; keys.forEach(function (k) { o[k] = round_(rows.reduce(function (s, r) { return s + num_(r[k]); }, 0)); }); return o; };
  function visible(table) { return all_(table).filter(function (r) { return inRange(r) && branchSees_(table, r.id); }); }
  var sales = visible('Sales'), purchases = visible('Purchases');
  var salesTotals = sum(sales, ['total', 'paid', 'due', 'credit_used']);
  salesTotals.received = round_(salesTotals.paid - salesTotals.credit_used);
  var business = only ? null : {
    sales: salesTotals, sales_returns: sum(visible('SalesReturns'), ['total', 'refund']),
    purchases: sum(purchases, ['total', 'paid', 'due']), purchase_returns: sum(visible('PurchaseReturns'), ['total', 'received']),
    expenses: sum(visible('Expenses'), ['amount']),
    collections: round_(entries.filter(function (e) { return e.type === 'cpay' && e.direction === 'in'; }).reduce(function (s, e) { return s + e.amount; }, 0)),
    supplier_payments: round_(entries.filter(function (e) { return e.type === 'spay' && e.direction === 'out'; }).reduce(function (s, e) { return s + e.amount; }, 0)),
    profit: can_(user, 'cost') ? round_(sales.reduce(function (s, r) { return s + num_(r.profit); }, 0)) : null
  };
  return { from: from, to: to, account_id: only ? only.id : '', accounts: list, opening: opening, in: tin, out: tout, closing: round_(opening + tin - tout),
    entries: entries.length > DAYBOOK_MAX ? entries.slice(entries.length - DAYBOOK_MAX) : entries, truncated: entries.length > DAYBOOK_MAX,
    all_accounts: accs.filter(function (a) { return a.active; }).map(function (a) { return { id: a.id, name: a.name }; }), business: business };
}

/* ---- Online orders: Facebook / website / phone orders are written down here, confirmed into a normal
 * sale (stock leaves, the customer owes the cash-on-delivery amount), handed to a courier (by API for
 * Steadfast, Pathao and RedX, or by hand), and closed when the courier pays (customer payment + courier
 * charge as an expense) or the parcel comes back (full return to stock). Orders live in a private sheet:
 * one row per order [id, last change (ms), order JSON]. */
var ORDER_SHEET = '__KarvioOnlineOrders', ORDER_MAX = 20000;
var ORDER_SOURCES = ['Facebook', 'Website', 'WhatsApp', 'Instagram', 'Phone', 'Other'];
var ORDER_STATUSES = ['new', 'confirmed', 'shipped', 'delivered', 'settled', 'returned', 'cancelled'];
var COURIERS = { steadfast: 'Steadfast', pathao: 'Pathao', redx: 'RedX', other: 'Other courier' };
var COURIER_EXPENSE = 'Courier charge', DELIVERY_PRODUCT = 'Delivery charge';
function orderRows_() {
  var sh = privateSheet_(ORDER_SHEET), last = sh.getLastRow(), rows = [];
  if (last) sh.getRange(1, 1, last, 3).getValues().forEach(function (r, i) { if (r[0]) rows.push({ pos: i + 1, id: String(r[0]), cells: r }); });
  return { sh: sh, rows: rows };
}
function orderParse_(r) { try { var o = JSON.parse(r.cells[2]); o.id = r.id; return o; } catch (e) { return null; } }
function orderFind_(id, manual, raw) {
  var all = orderRows_(), row = all.rows.filter(function (r) { return r.id === String(id || ''); })[0];
  if (!row || /^mc_/.test(row.id) !== !!manual) fail_(manual ? 'Booking not found' : 'Order not found');
  var o = orderParse_(row); if (!o) fail_('This order is damaged and cannot be opened');
  if (!orderSees_(o)) fail_('Permission denied: this order belongs to another branch');
  return { all: all, row: row, o: manual || raw ? o : orderSettlementView_(o) };
}
/** An order belongs to the branch of its invoice; before the invoice, to the branch it was taken in.
 *  Orders saved before branches were tracked on them stay visible to everyone until they get an invoice. */
function orderBranch_(o) { return o.sale_id ? docBranch_('Sales', o.sale_id) : String(o.branch || ''); }
function orderSees_(o) { var f = _reqUser ? branchFixed_(_reqUser) : '', b = f ? orderBranch_(o) : ''; return !f || !b || b === f; }
function orderWrite_(all, row, o) {
  var copy = Object.assign({}, o); delete copy.id; delete copy.sale_status; delete copy.due_now;
  var json = JSON.stringify(copy);
  if (row) all.sh.getRange(row.pos, 1, 1, 3).setValues([[row.id, Date.now(), json]]);
  else {
    if (all.rows.length >= ORDER_MAX) fail_('There are ' + ORDER_MAX + ' online orders. Contact support to archive old ones');
    var pos = all.sh.getLastRow() + 1; ensureRows_(all.sh, pos);
    all.sh.getRange(pos, 1, 1, 3).setValues([[o.id, Date.now(), json]]);
  }
  flush_();
}
function orderLog_(o, user, status, note) {
  o.status = status; o.updated_at = now_(); o.updated_by = user.name;
  o.history = (o.history || []).concat([{ at: o.updated_at, by: user.name, status: status, note: String(note || '').slice(0, 300) }]).slice(-80);
}
function orderPhone_(v) {
  var d = String(v || '').replace(/\D/g, '');
  if (/^8801\d{9}$/.test(d)) d = d.slice(2);
  if (!/^01\d{9}$/.test(d)) fail_('Write the customer\'s mobile number (01XXXXXXXXX)');
  return d;
}
/** Checks an order form and works out the totals. */
function orderClean_(p) {
  var c = p.customer || {}, name = String(c.name || '').trim().slice(0, 120), address = String(c.address || '').trim().slice(0, 400);
  if (!name) fail_('Write the customer name');
  var phone = orderPhone_(c.phone);
  if (address.length < 5) fail_('Write the delivery address');
  var source = ORDER_SOURCES.indexOf(p.source) >= 0 ? p.source : 'Other';
  var pmap = indexBy_(all_('Products')), items = [], seen = {}, subtotal = 0;
  (p.items || []).forEach(function (it) {
    var pr = pmap[it.product_id]; if (!pr || !pr.active) fail_('A product in the order is not available');
    if (seen[pr.id]) fail_(pr.name + ' is in the order twice'); seen[pr.id] = 1;
    var qty = inventoryQuantity_(it.qty, pr.name); if (!(qty > 0)) fail_('Write the quantity of ' + pr.name);
    if (!isDecimalUnit_(pr.unit) && qty % 1 !== 0) fail_('Quantity of ' + pr.name + ' must be a whole number');
    var price = Number(it.price); if (!isFinite(price) || price <= 0) fail_('Write the price of ' + pr.name + ' (more than 0)');
    price = round_(price); subtotal += qty * price;
    items.push({ product_id: pr.id, name: pr.name, unit: pr.unit || '', qty: qty, price: price, serial: isSerialProduct_(pr) });
  });
  if (!items.length) fail_('Add at least one product');
  var money = function (v, label) { var n = v === '' || v === undefined || v === null ? 0 : Number(v); if (!isFinite(n) || n < 0) fail_(label + ' must be 0 or more'); return round_(n); };
  var delivery = money(p.delivery_charge, 'Delivery charge'), discount = money(p.discount, 'Discount'), advance = money(p.advance, 'Advance');
  subtotal = round_(subtotal);
  var total = round_(subtotal + delivery - discount);
  if (total < 0) fail_('The discount is more than the order');
  if (advance > total + 0.005) fail_('The advance is more than the order total (' + total + ')');
  var accId = '';
  if (advance > 0) {
    accId = String(p.advance_account_id || '');
    if (!all_('Accounts').some(function (a) { return a.id === accId && a.active; })) fail_('Select the account the advance was paid into');
  }
  var courier = COURIERS[p.courier] ? p.courier : '';
  return { source: source, customer: { name: name, phone: phone, address: address, area: String(c.area || '').trim().slice(0, 120) }, items: items,
    subtotal: subtotal, delivery_charge: delivery, discount: discount, total: total, advance: advance, advance_account_id: accId, cod: round_(total - advance),
    note: String(p.note || '').trim().slice(0, 500), courier_choice: courier, weight: Math.min(Math.max(Number(p.weight) || 0.5, 0.1), 50) };
}
/** The customer an order belongs to: the one its advance was paid by, else found by phone or made from the order. */
function orderCustomer_(o, user) {
  var c = o.customer_id ? all_('Customers').filter(function (x) { return x.id === o.customer_id; })[0] : null;
  if (!c) c = customerByPhone_(o.customer.phone);
  if (!c) c = customerSave_({ name: o.customer.name, phones: o.customer.phone, addresses: o.customer.address, note: 'Online order ' + o.no }, user);
  return c;
}
/** The advance is money received now: it is booked as a customer payment the day it is taken and waits on the
 *  customer's account as credit until the invoice uses it (or it is paid back when the order is cancelled).
 *  Orders saved before this was done have no advance_booked: their advance is booked the next time they are saved. */
function orderBookAdvance_(o, user) {
  var booked = round_(num_(o.advance_booked)), more = round_(num_(o.advance) - booked);
  if (more < -0.005) fail_('An advance of ' + booked + ' is already received for this order. It cannot be lowered here: cancel the order to pay it back, or keep it');
  if (more <= 0.005) return;
  var c = orderCustomer_(o, user);
  var pay = customerPayment_({ customer_id: c.id, amount: more, account_id: o.advance_account_id, note: 'Online order advance ' + o.no }, user);
  o.customer_id = c.id; o.advance_booked = round_(booked + more);
  o.advance_entries = (o.advance_entries || []).concat([{ amount: more, account_id: o.advance_account_id, account_name: pay.account, receipt_no: pay.receipt_no, date: pay.date }]);
}
function orderSave_(p, user) {
  var clean = orderClean_(p), o, found = null;
  if (p.id) {
    found = orderFind_(p.id); o = found.o;
    if (o.status !== 'new') fail_('Only a new order can be changed. This one is ' + o.status);
    Object.assign(o, clean); o.updated_at = now_(); o.updated_by = user.name;
  } else {
    o = Object.assign({ id: uid_(), no: nextNo_('seq_online_order', 'OO-'), date: today_(), created_at: now_(), created_by: user.name, branch: _branch || '', history: [], advance_booked: 0 }, clean);
    orderLog_(o, user, 'new', 'Order taken from ' + clean.source);
    found = { all: orderRows_(), row: null };
  }
  orderBookAdvance_(o, user);
  orderWrite_(found.all, found.row, o);
  audit_(user, p.id ? 'order_update' : 'order_create', { no: o.no, customer: o.customer.name, total: o.total });
  return orderView_(o);
}
/** A service product for the delivery charge on the invoice (created the first time it is needed). */
function deliveryProduct_(user) {
  var pr = all_('Products').filter(function (x) { return nameKey_(x.name) === nameKey_(DELIVERY_PRODUCT); })[0];
  if (pr) { if (!isService_(pr)) fail_('A stock product is named "' + DELIVERY_PRODUCT + '". Rename it so the delivery charge can be added'); if (!pr.active) update_('Products', pr.id, { active: true }); return pr; }
  return productSave_({ name: DELIVERY_PRODUCT, service: true, sale_price: 0 }, user);
}
function orderConfirm_(p, user) {
  var f = orderFind_(p.id), o = f.o;
  if (o.status !== 'new') fail_('This order is already ' + o.status);
  var booked = o.advance_booked !== undefined; // orders saved before advances were booked pay theirs on the invoice
  var customer = orderCustomer_(o, user);
  var serials = p.serials || {}, items = o.items.map(function (it) {
    var line = { product_id: it.product_id, qty: it.qty, price: it.price };
    if (it.serial) line.serials = serials[it.product_id] || '';
    return line;
  });
  if (o.delivery_charge > 0) items.push({ product_id: deliveryProduct_(user).id, qty: 1, price: o.delivery_charge });
  // The advance already received is used as the customer's credit (what is still on the account: it may have cleared an older due).
  var credit = 0;
  if (booked && num_(o.advance_booked) > 0) {
    var lineTotal = round_(sum_(items, function (x) { return round_(num_(x.qty) * num_(x.price)); }));
    credit = round_(Math.min(num_(o.advance_booked), Math.max(-(customerBalances_()[customer.id] || 0), 0), Math.max(lineTotal - num_(o.discount), 0)));
  }
  var detail = saleCreate_({ customer_id: customer.id, items: items, discount: o.discount, credit_used: credit,
    payments: !booked && o.advance > 0 ? [{ account_id: o.advance_account_id, amount: o.advance }] : [],
    note: 'Online order ' + o.no + ' (' + o.source + ')' + (o.note ? ' — ' + o.note : ''), send_sms: p.send_sms === true }, user);
  o.customer_id = customer.id; o.sale_id = detail.sale.id; o.invoice_no = detail.sale.invoice_no; o.confirmed_at = now_();
  // COD stays total − advance: what the customer was told. Advance that cleared an older due already lowered that due.
  if (booked) o.credit_used = credit;
  orderLog_(o, user, 'confirmed', 'Invoice ' + o.invoice_no + (booked && credit + 0.005 < num_(o.advance_booked) ? ' · advance on the invoice ' + credit + ' of ' + o.advance_booked + ' (the rest went to an older due of this customer)' : ''));
  orderWrite_(f.all, f.row, o);
  return orderView_(o);
}
function orderShip_(p, user) {
  var f = orderFind_(p.id), o = f.o;
  if (o.sale_id) orderSaleActive_(o);
  if (o.status !== 'confirmed') fail_(o.status === 'new' ? 'Confirm the order first (it makes the invoice)' : 'This order is already ' + o.status);
  var courier = COURIERS[p.courier] ? p.courier : ''; if (!courier) fail_('Choose the courier');
  var tracking = String(p.tracking || '').trim().slice(0, 80); if (!tracking) fail_('Write the tracking or consignment number');
  o.courier = { name: courier, label: courier === 'other' ? String(p.courier_name || '').trim().slice(0, 60) || COURIERS.other : COURIERS[courier], consignment_id: tracking, tracking: tracking,
    booked_at: now_(), booked_by: user.name, by_api: false, status: '', charge: Math.max(round_(num_(p.charge)), 0) };
  if (o.courier_attempt) { o.courier_attempt.state = 'done'; delete o.courier_attempt.response; }
  orderLog_(o, user, 'shipped', o.courier.label + ' ' + tracking);
  orderWrite_(f.all, f.row, o);
  return orderView_(o);
}
function orderDeliver_(p, user) {
  var f = orderFind_(p.id), o = f.o;
  if (o.sale_id) orderSaleActive_(o);
  if (o.status !== 'shipped') fail_('Only a shipped order can be marked delivered');
  orderLog_(o, user, 'delivered', p.note || 'Delivered to the customer');
  orderWrite_(f.all, f.row, o);
  return orderView_(o);
}
/** Reconcile settlement with its active receipt/expense records, including old one-payment orders. */
function orderSettlementView_(o) {
  if (!o.settlement && !o.settlement_entries) return o;
  if (!_mem.__codSettlement) {
    var ledger = all_('CustomerLedger'), fees = all_('Expenses'), receipts = {}, legacyFees = {};
    ledger.forEach(function (l) {
      var order = /^COD (\S+) via /.exec(String(l.note || ''));
      if (order && l.type === 'payment') receipts[order[1] + '|' + l.customer_id + '|' + payForSale_(l.ref_id)] = l.id;
    });
    fees.forEach(function (fee) {
      var order = /^(\S+) — /.exec(String(fee.note || ''));
      if (order && nameKey_(fee.category) === nameKey_(COURIER_EXPENSE)) {
        legacyFees[order[1] + '|' + fee.date + '|' + fee.account_id] = fee.id;
      }
    });
    _mem.__codSettlement = { payments: indexBy_(ledger), expenses: indexBy_(fees), receipts: receipts, legacyFees: legacyFees };
  }
  var data = _mem.__codSettlement, entries = o.settlement_entries;
  if (!entries || !entries.length) {
    var old = o.settlement;
    if (!old) return o;
    entries = [Object.assign({}, old, {
      payment_id: data.receipts[o.no + '|' + o.customer_id + '|' + o.sale_id],
      expense_id: data.legacyFees[o.no + '|' + old.date + '|' + old.account_id]
    })];
  }
  var collected = 0, charge = 0;
  entries.forEach(function (e) {
    var payment = data.payments[e.payment_id], expense = data.expenses[e.expense_id];
    collected += e.payment_id ? (payment && !payment.voided ? num_(payment.credit) : 0) : num_(e.collected);
    charge += e.expense_id ? (expense && expense.status === 'active' ? num_(expense.amount) : 0) : num_(e.charge);
  });
  var result = Object.assign({}, o, { settlement_entries: entries,
    settlement: Object.assign({}, entries[entries.length - 1], { collected: round_(collected), charge: round_(charge), received: round_(collected - charge) }) });
  if (o.status === 'settled' && collected + 0.005 < num_(o.cod)) {
    result.status = (o.history || []).some(function (h) { return h.status === 'delivered'; }) ? 'delivered' : 'shipped';
  }
  return result;
}
/** The courier paid: the customer's cash-on-delivery is collected into the account, the courier's charge is an expense. */
function orderSettle_(p, user) {
  var f = orderFind_(p.id), o = f.o;
  if (o.sale_id) orderSaleActive_(o);
  if (o.status !== 'shipped' && o.status !== 'delivered') fail_('Only a shipped or delivered order can be settled');
  var acc = all_('Accounts').filter(function (a) { return a.id === p.account_id && a.active; })[0]; if (!acc) fail_('Select the account the courier paid into');
  var charge = Number(p.charge); if (!isFinite(charge) || charge < 0) fail_('Write the courier charge (0 or more)');
  charge = round_(charge);
  var previous = o.settlement ? num_(o.settlement.collected) : 0;
  var remaining = Math.max(0, round_(num_(o.cod) - previous));
  var collected = p.collected === undefined || p.collected === '' ? remaining : round_(Number(p.collected));
  if (!isFinite(collected) || collected < 0 || collected > remaining + 0.005) fail_('The collected amount must be between 0 and ' + remaining);
  if (remaining > 0 && collected <= 0 && charge <= 0) fail_('Enter a COD payment or a courier charge');
  var paymentId = '', expenseId = '';
  var date = bookDate_(p.date, 'courier payment');
  if (collected > 0) {
    _mem.__payForSale = o.sale_id || '';
    try { paymentId = customerPayment_({ customer_id: o.customer_id, amount: collected, account_id: acc.id, date: date, note: 'COD ' + o.no + ' via ' + (o.courier ? o.courier.label : 'courier') }, user).entry.id; }
    finally { delete _mem.__payForSale; }
  }
  if (charge > 0) {
    var cats = []; try { cats = JSON.parse(getSetting_('expense_categories', '[]')); } catch (e) {}
    if (!Array.isArray(cats)) cats = [];
    if (!cats.some(function (c) { return nameKey_(c) === nameKey_(COURIER_EXPENSE); })) setSetting_('expense_categories', JSON.stringify(cats.concat([COURIER_EXPENSE])));
    expenseId = expenseCreate_({ date: date, category: COURIER_EXPENSE, amount: charge, account_id: acc.id, note: o.no + ' — ' + (o.courier ? o.courier.label + ' ' + o.courier.tracking : 'courier') }, user).id;
  }
  o.settlement_entries = (o.settlement_entries || []).concat([{ date: date, collected: collected, charge: charge,
    account_id: acc.id, account_name: acc.name, at: now_(), by: user.name, payment_id: paymentId, expense_id: expenseId }]);
  delete _mem.__codSettlement;
  o = orderSettlementView_(o);
  orderLog_(o, user, collected + 0.005 >= remaining ? 'settled' : o.status, 'Courier paid ' + round_(collected - charge) + ' (COD ' + collected + ' − charge ' + charge + ') into ' + acc.name);
  orderWrite_(f.all, f.row, o);
  return orderView_(o);
}
/** The parcel came back: everything on the invoice returns to stock; the due is cleared (an advance stays as the customer's credit). */
function orderReturn_(p, user) {
  var f = orderFind_(p.id), o = f.o;
  if (['confirmed', 'shipped', 'delivered'].indexOf(o.status) < 0) fail_('Only a confirmed, shipped or delivered order can come back');
  var d = saleDetail_({ id: o.sale_id }, null);
  if (d.sale.status !== 'active') fail_('The invoice of this order is cancelled');
  var items = d.items.filter(function (i) { return i.qty - (i.returned_qty || 0) > 1e-9; }).map(function (i) {
    var left = round_(i.qty - (i.returned_qty || 0), 4), line = { sale_item_id: i.id, qty: left };
    if (i.serials) {
      var remainingSerials = i.serials_left || [];
      if (remainingSerials.length !== left) fail_('Returnable serial history changed; reopen the invoice');
      line.serials = remainingSerials.join(',');
    }
    return line;
  });
  var ret = null;
  if (items.length) ret = sreturnCreate_({ sale_id: o.sale_id, items: items, refund: { mode: 'adjust' }, note: 'Online order ' + o.no + ' returned' + (p.note ? ' — ' + p.note : '') }, user);
  var charge = Math.max(round_(num_(p.charge)), 0);
  if (charge > 0) {
    var acc = all_('Accounts').filter(function (a) { return a.id === p.account_id && a.active; })[0]; if (!acc) fail_('Select the account the return charge was paid from');
    var cats = []; try { cats = JSON.parse(getSetting_('expense_categories', '[]')); } catch (e) {}
    if (!Array.isArray(cats)) cats = [];
    if (!cats.some(function (c) { return nameKey_(c) === nameKey_(COURIER_EXPENSE); })) setSetting_('expense_categories', JSON.stringify(cats.concat([COURIER_EXPENSE])));
    expenseCreate_({ category: COURIER_EXPENSE, amount: charge, account_id: acc.id, note: o.no + ' returned — ' + (o.courier ? o.courier.label : 'courier') }, user);
  }
  o.return_id = ret ? (ret.id || (ret.return && ret.return.id) || '') : ''; o.return_charge = charge;
  orderLog_(o, user, 'returned', (p.note || 'Parcel came back') + (charge ? ' · return charge ' + charge : ''));
  orderWrite_(f.all, f.row, o);
  return orderView_(o);
}
function orderCancel_(p, user) {
  var f = orderFind_(p.id), o = f.o;
  if (o.status !== 'new') fail_('A confirmed order has an invoice: cancel the invoice from Sales & returns, or use "Parcel came back"');
  var note = String(p.reason || 'Cancelled'), adv = round_(num_(o.advance_booked));
  // The advance received: paid back from an account now, or kept on the customer's account as credit.
  if (adv > 0 && p.refund_account_id) {
    need_(user, 'customers'); // Cash refunds require customer-account permission.
    var available = round_(Math.max(-(customerBalances_()[o.customer_id] || 0), 0));
    if (adv > available + 0.005) fail_('The order advance is no longer fully on the customer account (available credit is ' + available + '). Keep it on the customer account');
    var back = customerPayment_({ customer_id: o.customer_id, amount: adv, account_id: p.refund_account_id, direction: 'pay', note: 'Online order advance returned ' + o.no }, user);
    o.advance_refund = { amount: adv, account_id: p.refund_account_id, account_name: back.account, receipt_no: back.receipt_no, date: back.date };
    note += ' · advance ' + adv + ' returned from ' + back.account;
  } else if (adv > 0) note += ' · advance ' + adv + ' kept on the customer account';
  orderLog_(o, user, 'cancelled', note);
  orderWrite_(f.all, f.row, o);
  return orderView_(o);
}
/** The invoice of an online order was cancelled: the order is cancelled too (no courier payment, no return). */
function orderSaleCancelled_(saleId, user, reason) {
  var all = orderRows_();
  all.rows.forEach(function (r) {
    var o = orderParse_(r);
    if (!o || o.sale_id !== saleId || ['confirmed', 'shipped', 'delivered'].indexOf(o.status) < 0) return;
    orderLog_(o, user, 'cancelled', 'Invoice ' + (o.invoice_no || '') + ' cancelled' + (reason ? ': ' + String(reason).slice(0, 150) : ''));
    orderWrite_(all, r, o);
  });
}
function orderSaleActive_(o) {
  var s = o.sale_id ? all_('Sales').filter(function (x) { return x.id === o.sale_id; })[0] : null;
  if (!s || s.status !== 'active') fail_('The invoice of this order is cancelled');
}
function orderView_(o, sales) {
  var v = Object.assign({}, orderSettlementView_(o));
  v.cod_remaining = Math.max(0, round_(num_(o.cod) - num_(v.settlement && v.settlement.collected)));
  v.booking_pending = !!o.courier_attempt && o.courier_attempt.state !== 'done';
  delete v.courier_attempt;
  if (o.sale_id) {
    var s = sales ? sales[o.sale_id] : all_('Sales').filter(function (x) { return x.id === o.sale_id; })[0];
    v.sale_status = s ? s.status : 'missing';
    if (s && v.credit_used !== undefined) v.credit_used = round_(num_(s.credit_used));
    if (v.sale_status === 'cancelled' && ['confirmed', 'shipped', 'delivered'].indexOf(v.status) >= 0) v.status = 'cancelled';
  }
  v.courier_label = o.courier ? o.courier.label : (o.courier_choice ? COURIERS[o.courier_choice] : '');
  return v;
}
function manualCourierSave_(p, user, paid, approvalPreview) {
  var existing = p.id ? orderFind_(p.id, true) : null;
  if (existing && (paid || existing.o.status === 'cancelled')) fail_('This booking cannot be edited');
  if (existing) lockCheck_(existing.o.date, 'a courier booking');
  function field(v, max) { return String(v == null ? '' : v).trim().slice(0, max); }
  var c = p.customer || {}, courier = p.courier || {};
  var customer = { name: field(c.name, 120), phone: field(c.phone, 60), address: field(c.address, 400) };
  var label = field(courier.label, 100), tracking = field(courier.tracking, 100);
  if (!customer.name || !customer.phone || !customer.address || !label) fail_('Enter recipient name, phone, address and courier');
  var digits = customer.phone.replace(/\D/g, '');
  if (!/^\+?[\d(). -]+$/.test(customer.phone) || digits.length < 7 || digits.length > 15) fail_('Enter a valid recipient phone number');
  var date = field(p.date, 10) || today_();
  if (!isDate_(date) || date > today_()) fail_('Enter a valid booking date up to today');
  if (!Array.isArray(p.items) || !p.items.length || p.items.length > 100) fail_('Enter 1 to 100 products');
  var items = p.items.map(function (i) {
    var name = field(i && i.name, 160);
    if (!name) fail_('Enter each product name');
    var qty = inventoryQuantity_(i.qty, name);
    if (!(qty > 0)) fail_('Enter a positive quantity for ' + name);
    return { name: name, qty: qty, unit: field(i.unit, 30) || 'pcs', serials: field(i.serials, 1000) };
  });
  var linked = existing && existing.o.expense_id;
  if (linked && date !== existing.o.date) fail_('Keep the original date for a booking linked to an expense');
  lockCheck_(date, 'a courier booking');
  var amount = Number(p.amount || 0);
  if (!linked && (!isFinite(amount) || amount < 0)) fail_('Enter a valid courier charge');
  var o = { id: existing ? existing.o.id : 'mc_' + uid_(), no: existing ? existing.o.no : nextNo_('seq_manual_courier', 'MC-'), manual: true,
    date: date, created_at: existing ? existing.o.created_at : now_(), branch: existing ? existing.o.branch : _branch || '', status: 'shipped',
    customer: customer, items: items, booking: paid ? 'cash' : 'due',
    courier: { label: label, tracking: tracking, booked_at: date, booked_by: field(p.booked_by, 100) || user.name } };
  if (linked) {
    o.expense_id = linked; o.category = existing.o.category; o.booking = existing.o.booking;
    o.courier.charge = existing.o.courier.charge;
  } else if (!paid && p.amount !== undefined && p.amount !== '') {
    o.courier.charge = round_(amount);
  }
  if (paid) {
    if (!isFinite(amount) || round_(amount) <= 0) fail_('Enter a positive courier charge');
    var cats = [];
    try { cats = JSON.parse(getSetting_('expense_categories', '[]')); } catch (e) {}
    if (!Array.isArray(cats)) cats = [];
    if (!cats.some(function (x) { return nameKey_(x) === 'transport'; })) setSetting_('expense_categories', JSON.stringify(cats.concat(['Transport'])));
    var expense = expenseCreate_({ date: date, category: 'Transport', amount: amount, account_id: p.account_id,
      note: 'Courier booking ' + o.no + ' — ' + label + (tracking ? ' · ' + tracking : '') }, user);
    o.expense_id = expense.id; o.category = expense.category; o.courier.charge = expense.amount;
  }
  if (!approvalPreview) orderWrite_(existing ? existing.all : orderRows_(), existing ? existing.row : null, o);
  return o;
}
function manualCourierView_(o, expenses) {
  if (o.booking !== 'cash' || !o.expense_id || (expenses[o.expense_id] && expenses[o.expense_id].status === 'active')) return o;
  return Object.assign({}, o, { booking: 'due' });
}
function manualCourierCancel_(p, user, reason) {
  var f = orderFind_(p.id, true), o = f.o;
  if (o.status === 'cancelled') fail_('Booking already cancelled');
  lockCheck_(o.date, 'a courier booking');
  var expense = o.expense_id && indexBy_(all_('Expenses'))[o.expense_id];
  if (expense && expense.status === 'active') {
    need_(user, 'expenses');
    branchRequire_('Expenses', expense.id);
    lockCheck_(expense.date, 'a transaction');
    reverseExpense_({ id: expense.id }, user, reason);
  }
  o.booking = '';
  orderLog_(o, user, 'cancelled', reason);
  orderWrite_(f.all, f.row, o);
  return true;
}
function orderChallanSave_(p) {
  var f = orderFind_(p.id, false, true), o = f.o;
  if (['', 'cash', 'due'].indexOf(p.booking) < 0) fail_('Choose a valid booking type');
  orderSaleActive_(o);
  if (['confirmed', 'shipped', 'delivered', 'settled'].indexOf(o.status) < 0) fail_('This challan cannot be edited');
  o.booking = p.booking;
  orderWrite_(f.all, f.row, o);
  return { booking: o.booking };
}
var COURIER_ACTIVITY = ['confirmed', 'shipped', 'delivered', 'returned'];
function courierActivity_(order, day, status) {
  return (order.history || []).some(function (event) {
    return event.status === status && String(event.at || '').slice(0, 10) === day;
  });
}
function courierRates_(key) {
  try { return JSON.parse(getSetting_('courier_rates_' + key, '{}')) || {}; }
  catch (e) { return {}; }
}
function validateCourierRates_(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail_('Enter valid courier rates');
  var rates = {};
  ['inside', 'outside', 'cod', 'return_fee'].forEach(function (key) {
    var value = input[key];
    if (value === undefined || value === null || value === '') { rates[key] = null; return; }
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value.trim()))) fail_('Enter a valid courier rate');
    var limit = key === 'cod' ? 100 : 1000000;
    var amount = Number(value);
    if (!isFinite(amount) || amount < 0 || amount > limit) fail_('Courier charges must be between 0 and 1,000,000; COD must be 0–100%');
    rates[key] = round_(amount);
  });
  rates.terms = String(input.terms || '').trim();
  if (rates.terms.length > 500) fail_('Keep courier terms under 500 characters');
  return rates;
}
function ordersList_(p, user) {
  var sales = indexBy_(all_('Sales'));
  var visible = orderRows_().rows.map(orderParse_).filter(function (o) { return o && orderSees_(o); });
  var list = visible.filter(function (o) { return !o.manual; }).map(function (o) { return orderView_(o, sales); })
    .sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); });
  if (p.courier_id && Object.keys(COURIERS).indexOf(p.courier_id) >= 0) {
    list = list.filter(function (o) { return (o.courier ? o.courier.name : o.courier_choice) === p.courier_id; });
  }
  var activityDay = String(p.activity_day || ''), activityStatus = p.activity_status;
  var activity = !!activityDay && isDate_(activityDay) && COURIER_ACTIVITY.indexOf(activityStatus) >= 0;
  var today = today_(), activityCounts = {};
  if (p.courier_overview) COURIER_ACTIVITY.forEach(function (status) {
    activityCounts[status] = list.filter(function (o) { return courierActivity_(o, today, status); }).length;
  });
  var counts = {}; ORDER_STATUSES.forEach(function (s) { counts[s] = 0; });
  var withCourier = 0, toSettle = 0;
  list.forEach(function (o) {
    counts[o.status] = (counts[o.status] || 0) + 1;
    if (o.status === 'shipped' || o.status === 'delivered') { withCourier += o.cod_remaining; if (o.status === 'delivered') toSettle += o.cod_remaining; }
  });
  var from = String(p.from || '').slice(0, 10), to = String(p.to || '').slice(0, 10);
  function inRange(o) {
    var date = p.delivery_report ? String(o.courier && o.courier.booked_at || '').slice(0, 10) : o.date;
    return (!from || date >= from) && (!to || date <= to);
  }
  if (activity) list = list.filter(function (o) { return courierActivity_(o, activityDay, activityStatus); });
  else if (p.delivery_report) list = list.filter(function (o) { return !!o.courier; });
  if (from || to) list = list.filter(inRange);
  var expenses = p.include_manual ? indexBy_(all_('Expenses')) : {};
  var manual = p.include_manual ? visible.filter(function (o) { return o.manual && inRange(o); })
    .map(function (o) { return manualCourierView_(o, expenses); })
    .sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); }) : [];
  var query = String(p.tracking_query || '').trim().slice(0, 100).toLowerCase();
  function matches(o) {
    return [o.no, o.id, o.courier && o.courier.tracking, o.courier && o.courier.consignment_id].some(function (value) {
      return !!value && String(value).toLowerCase().indexOf(query) >= 0;
    });
  }
  if (query) {
    var trackingCourier = Object.keys(COURIERS).indexOf(p.tracking_courier) >= 0 ? p.tracking_courier : '';
    function matchesCourier(o) {
      if (!trackingCourier) return true;
      if (!o.manual) return (o.courier ? o.courier.name : o.courier_choice) === trackingCourier;
      var label = nameKey_(o.courier && o.courier.label);
      var key = Object.keys(COURIERS).filter(function (k) { return nameKey_(COURIERS[k]) === label; })[0];
      return (key || 'other') === trackingCourier;
    }
    list = list.filter(function (o) { return matchesCourier(o) && matches(o); });
    manual = manual.filter(function (o) { return matchesCourier(o) && matches(o); });
  }
  return { orders: p.courier_overview ? [] : list.slice(0, query ? 100 : p.delivery_report || activity ? ORDER_MAX : 2000),
    manual: query ? manual.slice(0, 100) : manual, tracking_total: query ? list.length + manual.length : 0,
    activity_day: today, activity_counts: activityCounts, counts: counts, cod_with_courier: round_(withCourier), cod_delivered: round_(toSettle),
    sources: ORDER_SOURCES, couriers: Object.keys(COURIERS).map(function (k) { return { id: k, name: COURIERS[k], api: k !== 'other' && courierReady_(k),
      rates: courierRates_(k), checked_at: getSetting_('courier_checked_' + k) }; }) };
}

/* ---- Reports hub → Online orders and Courier report. Every order and courier booking the user may see, flattened
   with the date each step happened, so the page can filter and group them any way without asking again. */
function reportOrders_(p, user) {
  var sales = indexBy_(all_('Sales')), expenses = indexBy_(all_('Expenses')), prods = indexBy_(all_('Products'));
  var first = function (o, status) { var h = (o.history || []).filter(function (x) { return x.status === status; })[0]; return h ? String(h.at || '').slice(0, 10) : ''; };
  var courierKey = function (o) {
    if (!o.courier) return o.courier_choice || '';
    if (o.courier.name && COURIERS[o.courier.name]) return o.courier.name;
    var label = nameKey_(o.courier.label);
    return Object.keys(COURIERS).filter(function (k) { return nameKey_(COURIERS[k]) === label; })[0] || 'other';
  };
  var rows = orderRows_().rows.map(orderParse_).filter(function (o) { return o && orderSees_(o); }).map(function (raw) {
    var o = raw.manual ? manualCourierView_(raw, expenses) : orderView_(raw, sales);
    var c = o.customer || {}, k = o.courier || null, st = o.settlement || null, entries = o.settlement_entries || [];
    var lastPay = entries.length ? String(entries[entries.length - 1].date || '').slice(0, 10) : '';
    var r = {
      id: o.id, no: o.no, manual: !!o.manual, date: String(o.date || '').slice(0, 10), created_by: o.created_by || (k && k.booked_by) || '',
      source: o.manual ? 'Manual booking' : o.source || 'Other', status: o.status,
      customer: { name: c.name || '', phone: c.phone || '', address: c.address || '', area: c.area || '' },
      items: (o.items || []).map(function (i) { var pr = prods[i.product_id] || {}; return { product_id: i.product_id || '', name: i.name, qty: num_(i.qty), unit: i.unit || '', price: num_(i.price), group_id: pr.category_id || '' }; }),
      subtotal: num_(o.subtotal), delivery_charge: num_(o.delivery_charge), discount: num_(o.discount), total: num_(o.total), advance: num_(o.advance), cod: num_(o.cod),
      invoice_no: o.invoice_no || '', courier_key: courierKey(o), courier_label: o.courier_label || (k ? k.label : ''),
      tracking: k ? k.tracking || '' : '', courier_status: k ? k.status || '' : '', booked_at: k ? String(k.booked_at || '').slice(0, 10) : '', booked_by: k ? k.booked_by || '' : '',
      confirmed_at: first(o, 'confirmed'), delivered_at: first(o, 'delivered'), returned_at: first(o, 'returned'), cancelled_at: first(o, 'cancelled'),
      settled_at: o.status === 'settled' ? (first(o, 'settled') || lastPay) : '', last_payment_at: lastPay,
      collected: st ? num_(st.collected) : 0, charge: st && entries.length ? num_(st.charge) : k ? num_(k.charge) : 0, received: st ? num_(st.received) : 0,
      return_charge: num_(o.return_charge), cod_remaining: o.manual ? 0 : num_(o.cod_remaining),
      booking: o.manual ? o.booking || 'due' : (st && num_(st.charge) > 0 ? 'cod' : ''), note: o.note || ''
    };
    if (!r.delivered_at && r.status === 'settled') r.delivered_at = r.settled_at;
    return r;
  });
  rows.sort(function (a, b) { return String(b.date).localeCompare(String(a.date)) || String(b.no).localeCompare(String(a.no)); });
  var users = {}; rows.forEach(function (r) { if (r.created_by) users[r.created_by] = 1; if (r.booked_by) users[r.booked_by] = 1; });
  return { rows: rows, today: today_(), sources: ORDER_SOURCES, couriers: Object.keys(COURIERS).map(function (k2) { return { id: k2, name: COURIERS[k2] }; }), staff: Object.keys(users).sort() };
}
/* ---- Courier APIs. Requests are described here and sent by the server: Apps Script sends them itself; the
 * Supabase gateway asks for the description (courier.prepare), sends it, and hands the reply back
 * (courier.finish). The courier keys never reach the browser of a user without the settings permission. */
function courierReady_(k) {
  if (k === 'steadfast') return !!(getSetting_('courier_steadfast_key') && getSetting_('courier_steadfast_secret'));
  if (k === 'pathao') return !!(getSetting_('courier_pathao_client_id') && getSetting_('courier_pathao_client_secret') && getSetting_('courier_pathao_username') && getSetting_('courier_pathao_password') && getSetting_('courier_pathao_store_id'));
  if (k === 'redx') return !!getSetting_('courier_redx_token');
  return false;
}
function courierBase_(k) {
  if (k === 'steadfast') return 'https://portal.packzy.com/api/v1';
  if (k === 'pathao') return getSetting_('courier_pathao_sandbox') === 'true' ? 'https://courier-api-sandbox.pathao.com' : 'https://api-hermes.pathao.com';
  return getSetting_('courier_redx_sandbox') === 'true' ? 'https://sandbox.redx.com.bd/v1.0.0-beta' : 'https://openapi.redx.com.bd/v1.0.0-beta';
}
function courierHeaders_(k) {
  if (k === 'steadfast') return { 'Api-Key': getSetting_('courier_steadfast_key'), 'Secret-Key': getSetting_('courier_steadfast_secret'), 'Content-Type': 'application/json', Accept: 'application/json' };
  if (k === 'pathao') return { Authorization: 'Bearer {{token}}', 'Content-Type': 'application/json', Accept: 'application/json' };
  return { 'API-ACCESS-TOKEN': 'Bearer ' + getSetting_('courier_redx_token'), 'Content-Type': 'application/json', Accept: 'application/json' };
}
function courierReq_(k, method, path, body) {
  var spec = { courier: k, method: method, url: courierBase_(k) + path, headers: courierHeaders_(k), payload: body ? JSON.stringify(body) : '' };
  if (k === 'pathao') spec.pre = { method: 'POST', url: courierBase_(k) + '/aladdin/api/v1/issue-token', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, take: 'access_token',
    payload: JSON.stringify({ client_id: getSetting_('courier_pathao_client_id'), client_secret: getSetting_('courier_pathao_client_secret'), grant_type: 'password', username: getSetting_('courier_pathao_username'), password: getSetting_('courier_pathao_password') }) };
  return spec;
}
var COURIER_OPS = ['book', 'track', 'test', 'cities', 'zones', 'areas'];
/** What to send. Ops: book (an order), track (an order), test (the keys), cities / zones / areas (address lists). */
function courierPrepare_(p, user) {
  var op = COURIER_OPS.indexOf(p.op) >= 0 ? p.op : fail_('Unknown courier request');
  var k = p.courier;
  if (op === 'test' && !can_(user, 'settings')) fail_('Permission denied: Settings');
  if (op !== 'test' && !can_(user, 'pos')) fail_('Permission denied: ' + (PERMS.pos || 'pos'));
  var o = null;
  if (op === 'book' || op === 'track') {
    o = orderFind_(p.id).o;
    if (op === 'track') { if (!o.courier || !o.courier.by_api) fail_('This order was not booked through a courier API'); k = o.courier.name; }
    if (op === 'book') {
      if (o.status !== 'confirmed') fail_(o.status === 'new' ? 'Confirm the order first (it makes the invoice)' : 'This order is already ' + o.status);
      if (o.courier) fail_('This order is already booked with ' + o.courier.label);
    }
  }
  if (!COURIERS[k] || k === 'other') fail_('Choose Steadfast, Pathao or RedX');
  if (!courierReady_(k)) fail_(COURIERS[k] + ' is not set up. An admin can add its API keys in Settings → Courier');
  var qty = o ? o.items.reduce(function (s, it) { return s + Math.ceil(it.qty); }, 0) : 0;
  var desc = o ? o.items.map(function (it) { return it.name + ' x' + it.qty; }).join(', ').slice(0, 200) : '';
  if (k === 'steadfast') {
    if (op === 'book') return courierReq_(k, 'POST', '/create_order', { invoice: o.no, recipient_name: o.customer.name, recipient_phone: o.customer.phone, recipient_address: o.customer.address.slice(0, 250), cod_amount: Math.round(o.cod), note: (o.note || desc).slice(0, 200) });
    if (op === 'track') return courierReq_(k, 'GET', '/status_by_cid/' + encodeURIComponent(o.courier.consignment_id));
    if (op === 'test') return courierReq_(k, 'GET', '/get_balance');
    fail_('Steadfast needs no area list — the address is enough');
  }
  if (k === 'pathao') {
    if (op === 'book') {
      var city = Number(p.city_id), zone = Number(p.zone_id), area = Number(p.area_id);
      if (!(city > 0) || !(zone > 0)) fail_('Choose the city and zone for Pathao');
      var body = { store_id: Number(getSetting_('courier_pathao_store_id')), merchant_order_id: o.no, recipient_name: o.customer.name, recipient_phone: o.customer.phone, recipient_address: o.customer.address,
        recipient_city: city, recipient_zone: zone, delivery_type: 48, item_type: 2, special_instruction: o.note || '', item_quantity: Math.max(qty, 1), item_weight: o.weight || 0.5, amount_to_collect: Math.round(o.cod), item_description: desc };
      if (area > 0) body.recipient_area = area;
      return courierReq_(k, 'POST', '/aladdin/api/v1/orders', body);
    }
    if (op === 'track') return courierReq_(k, 'GET', '/aladdin/api/v1/orders/' + encodeURIComponent(o.courier.consignment_id) + '/info');
    if (op === 'test' || op === 'cities') return courierReq_(k, 'GET', '/aladdin/api/v1/city-list');
    if (op === 'zones') return courierReq_(k, 'GET', '/aladdin/api/v1/cities/' + Number(p.city_id) + '/zone-list');
    return courierReq_(k, 'GET', '/aladdin/api/v1/zones/' + Number(p.zone_id) + '/area-list');
  }
  if (op === 'book') {
    var areaId = Number(p.area_id); if (!(areaId > 0)) fail_('Choose the delivery area for RedX');
    return courierReq_(k, 'POST', '/parcel', { customer_name: o.customer.name, customer_phone: o.customer.phone, delivery_area: String(p.area_name || '').slice(0, 100), delivery_area_id: areaId,
      customer_address: o.customer.address, merchant_invoice_id: o.no, cash_collection_amount: String(Math.round(o.cod)), parcel_weight: Math.round((o.weight || 0.5) * 1000), instruction: o.note || '', value: Math.round(o.total) });
  }
  if (op === 'track') return courierReq_(k, 'GET', '/parcel/info/' + encodeURIComponent(o.courier.consignment_id));
  if (op === 'test' || op === 'areas') return courierReq_(k, 'GET', '/areas');
  fail_('RedX uses delivery areas — choose the area');
}
function courierJson_(res) {
  var data = null; try { data = JSON.parse(res.text || ''); } catch (e) {}
  var msg = data && (data.message || data.error || (data.errors && JSON.stringify(data.errors)));
  if (!(res.code >= 200 && res.code < 300) || !data) fail_('The courier answered: ' + (msg || ('HTTP ' + res.code)).toString().slice(0, 300));
  return data;
}
/** What the courier answered: stored on the order (book, track) or handed back (lists, test). */
function courierFinish_(p, user, res) {
  if (!res || typeof res.code !== 'number') fail_('The courier could not be reached. Try again');
  var op = p.op, data = courierJson_(res);
  if (op === 'test') {
    var verified = p.courier === 'steadfast' ? String(data.status) === '200' && data.current_balance != null
      : p.courier === 'pathao' ? Array.isArray(data.data && data.data.data)
      : p.courier === 'redx' && Array.isArray(data.areas);
    if (!verified) fail_('The courier did not confirm the connection. Check the saved keys and try again');
    var checkedAt = now_();
    setSetting_('courier_checked_' + p.courier, checkedAt);
    return { ok: true, courier: p.courier, checked_at: checkedAt, balance: data.current_balance !== undefined ? data.current_balance : null };
  }
  if (op === 'cities') return ((data.data && data.data.data) || []).map(function (c) { return { id: c.city_id, name: c.city_name }; });
  if (op === 'zones') return ((data.data && data.data.data) || []).map(function (c) { return { id: c.zone_id, name: c.zone_name }; });
  if (op === 'areas') {
    if (p.courier === 'redx') return (data.areas || []).map(function (a) { return { id: a.id, name: a.name + (a.post_code ? ' (' + a.post_code + ')' : ''), raw: a.name }; });
    return ((data.data && data.data.data) || []).map(function (c) { return { id: c.area_id, name: c.area_name }; });
  }
  var f = orderFind_(p.id), o = f.o;
  if (op === 'book') {
    if (o.status !== 'confirmed' || o.courier) fail_('This order changed while booking — open it again');
    var k = p.courier, cid = '', track = '', fee = 0, st = '';
    if (k === 'steadfast') {
      if (data.status !== 200 && data.status !== '200' || !data.consignment) fail_('Steadfast did not book the parcel: ' + String(data.message || JSON.stringify(data.errors || '')).slice(0, 300));
      cid = String(data.consignment.consignment_id); track = String(data.consignment.tracking_code || cid); st = String(data.consignment.status || '');
    } else if (k === 'pathao') {
      var d = data.data || {}; if (!d.consignment_id) fail_('Pathao did not book the parcel: ' + String(data.message || '').slice(0, 300));
      cid = String(d.consignment_id); track = cid; fee = num_(d.delivery_fee); st = String(d.order_status || '');
    } else {
      if (!data.tracking_id) fail_('RedX did not book the parcel: ' + String(data.message || '').slice(0, 300));
      cid = String(data.tracking_id); track = cid;
    }
    o.courier = { name: k, label: COURIERS[k], consignment_id: cid, tracking: track, booked_at: now_(), booked_by: user.name, by_api: true, status: st, checked_at: now_(), charge: round_(fee),
      city_id: p.city_id || '', zone_id: p.zone_id || '', area_id: p.area_id || '', area_name: p.area_name || '' };
    orderLog_(o, user, 'shipped', COURIERS[k] + ' booked · ' + track);
  } else {
    var status = '';
    if (o.courier.name === 'steadfast') status = String(data.delivery_status || '');
    else if (o.courier.name === 'pathao') status = String((data.data && (data.data.order_status || data.data.order_status_slug)) || '');
    else status = String((data.parcel && data.parcel.status) || '');
    o.courier.status = status; o.courier.checked_at = now_();
    var s = status.toLowerCase();
    if (o.status === 'shipped' && /deliver/.test(s) && !/pending|partial|return/.test(s)) orderLog_(o, user, 'delivered', o.courier.label + ': ' + status);
    else { o.updated_at = now_(); }
  }
  orderWrite_(f.all, f.row, o);
  return orderView_(o);
}
/** Apps Script: send the request here. (The Supabase gateway does this step itself — see handler.mjs.) */
function courierSend_(spec) {
  var go = function (r, token) {
    var h = {}; Object.keys(r.headers || {}).forEach(function (k) { h[k] = String(r.headers[k]).replace('{{token}}', token || ''); });
    var opt = { method: r.method.toLowerCase(), headers: h, muteHttpExceptions: true };
    if (r.payload) { opt.payload = r.payload; opt.contentType = 'application/json'; }
    var res = UrlFetchApp.fetch(r.url, opt);
    return { code: res.getResponseCode(), text: res.getContentText() };
  };
  var token = '';
  if (spec.pre) {
    var a = go(spec.pre, ''), data = null; try { data = JSON.parse(a.text); } catch (e) {}
    if (a.code < 200 || a.code >= 300 || !data || !data[spec.pre.take]) return a;
    token = data[spec.pre.take];
  }
  return go(spec, token);
}
function courierCall_(p, user) { return courierFinish_(p, user, courierSend_(courierPrepare_(p, user))); }
/** Persist the send intent before contacting a courier. A lost acknowledgement cannot authorize a second POST. */
function courierPrepareHosted_(p, user) {
  if (p.op !== 'book') return courierPrepare_(p, user);
  need_(user, 'pos');
  var f = orderFind_(p.id), o = f.o, a = o.courier_attempt;
  if (o.sale_id) branchRequire_('Sales', o.sale_id);
  if (a) {
    if (a.state === 'done' && a.request_id === p.__request_id) return { __booking_done: orderView_(o) };
    if (a.state === 'response' && o.status === 'confirmed' && !o.courier) return { __booking_response: a.response, __booking_payload: a.payload, __booking_id: a.id };
    if (a.state !== 'done') return { __booking_pending: true };
  }
  var spec = courierPrepare_(p, user);
  var payload = { op: 'book', id: p.id, courier: p.courier, city_id: p.city_id || '', zone_id: p.zone_id || '', area_id: p.area_id || '', area_name: p.area_name || '' };
  a = { id: uid_(), request_id: p.__request_id || '', state: 'sending', payload: payload, started_at: now_(), by: user.name };
  o.courier_attempt = a; orderWrite_(f.all, f.row, o);
  audit_(user, 'courier_booking_started', { order: o.no, courier: p.courier });
  spec.__booking_id = a.id; spec.__booking_payload = payload;
  return spec;
}
function courierRecordHosted_(p, user) {
  need_(user, 'pos');
  var f = orderFind_(p.id), o = f.o, a = o.courier_attempt;
  if (o.sale_id) branchRequire_('Sales', o.sale_id);
  if (!a || a.id !== p.__booking_id || a.state === 'done') fail_('Courier booking changed. Reopen the order');
  if (a.state !== 'response') {
    if (!p.__response || typeof p.__response.code !== 'number' || typeof p.__response.text !== 'string' || p.__response.text.length > 500000) fail_('Invalid courier response');
    a.response = p.__response; a.state = 'response'; orderWrite_(f.all, f.row, o);
  }
  return { recorded: true };
}
function courierFinishHosted_(p, user) {
  if (p.op !== 'book') return courierFinish_(p, user, p.__response);
  need_(user, 'pos');
  var f = orderFind_(p.id), a = f.o.courier_attempt;
  if (f.o.sale_id) branchRequire_('Sales', f.o.sale_id);
  if (!a || a.id !== p.__booking_id || a.state !== 'response') fail_('Courier response is not ready. Reopen the order');
  var result = courierFinish_(a.payload, user, a.response);
  f = orderFind_(p.id); f.o.courier_attempt.state = 'done'; delete f.o.courier_attempt.response;
  orderWrite_(f.all, f.row, f.o);
  return orderView_(f.o);
}
function courierReset_(p, user) {
  if (user.role !== 'admin') fail_('Only an admin can allow another courier booking attempt');
  confirmAdmin_(user, p.password);
  var reason = String(p.reason || '').trim();
  if (p.confirm !== 'NOT BOOKED' || reason.length < 5) fail_('Confirm NOT BOOKED after checking the courier portal, and write the reason');
  var f = orderFind_(p.id), o = f.o;
  if (o.sale_id) branchRequire_('Sales', o.sale_id);
  if (o.status !== 'confirmed' || o.courier || !o.courier_attempt || o.courier_attempt.state === 'done') fail_('This order has no unresolved booking to clear');
  delete o.courier_attempt;
  orderLog_(o, user, o.status, 'Courier portal checked: not booked — ' + reason.slice(0,200)); orderWrite_(f.all, f.row, o);
  audit_(user, 'courier_booking_reset', { order: o.no, reason: reason.slice(0,200) });
  return orderView_(o);
}


/* ---- Branches (multi-branch). Off until an admin adds the first branch. Each user can be fixed to one
 * branch (admins and unassigned users pick the branch they work in). Product stock (Products.stock) stays the
 * shop total; the share of each branch, where each serial is, which branch made each invoice, purchase, return
 * and expense, and the transfers between branches live in one private sheet, rows [key, number, text]:
 *   s|product|branch  → quantity        n|serial item → (text) branch        d|table|id → (text) branch
 *   t|transfer id     → (number) last change, (text) the transfer as JSON
 * Every stock change (update_ / insertMany_) lands in the branch of the request, so sales, purchases, returns,
 * adjustments and stock counts all follow without changes of their own. */
var BRANCH_SHEET = '__KarvioBranchRows', BRANCH_TRANSIT = '__transit';
var BRANCH_DOC_TABLES = ['Sales', 'Purchases', 'SalesReturns', 'PurchaseReturns', 'Expenses', 'Repairs'];
var _branch = '', _reqUser = null;
function jsonSetting_(k, def) { var v = null; try { v = JSON.parse(getSetting_(k, '')); } catch (e) {} return v && typeof v === 'object' ? v : def; }
/** All branches, the Main Branch first. The Main Branch is the shop as it was before branches (the first one made). */
function branchesAll_() {
  var a = jsonSetting_('branches', []); if (!Array.isArray(a)) return [];
  var m = a.filter(function (b) { return b.main; })[0] || a[0];
  a.forEach(function (b) { b.main = b === m; });
  return m ? [m].concat(a.filter(function (b) { return b !== m; })) : a;
}
var MAIN_BRANCH = 'Main Branch';
function branchesOn_() { return branchesAll_().some(function (b) { return b.active; }); }
function branchActive_(id) { return branchesAll_().some(function (b) { return b.id === id && b.active; }); }
function branchName_(id) { if (id === BRANCH_TRANSIT) return 'in transit'; var b = branchesAll_().filter(function (x) { return x.id === id; })[0]; return b ? b.name : 'another branch'; }
function branchDefault_() { var b = branchesAll_().filter(function (x) { return x.active; })[0]; return b ? b.id : ''; } // the Main Branch
function userBranches_() { return jsonSetting_('user_branches', {}); }
function accountBranches_() { return jsonSetting_('account_branches', {}); }
/** The branch a request works in: the user's own branch, or the one they chose, or the first branch. */
function branchFor_(user, asked) {
  if (!branchesOn_()) return '';
  var fixed = branchFixed_(user);
  if (fixed) return fixed; // a closed branch too: such staff are stopped in doPost until an admin moves them
  if (asked && branchActive_(String(asked))) return String(asked);
  return branchDefault_();
}
/** The branch a user is fixed to. Staff stay fixed to it even after it is closed (they cannot work until an admin
 *  moves them); an admin fixed to a closed branch works as an unassigned admin, so the shop is never locked out. */
function branchFixed_(user) {
  var f = user ? userBranches_()[user.id] : '';
  if (!f || !branchesAll_().some(function (b) { return b.id === f; })) return '';
  return branchActive_(f) || user.role !== 'admin' ? f : '';
}
function branchClosedFor_(user) { var f = branchesOn_() ? branchFixed_(user) : ''; return f && !branchActive_(f) ? f : ''; }
function branchClosedFail_(user) { var f = branchClosedFor_(user); if (f) fail_(branchName_(f) + ' is closed. Ask an admin to move you to an open branch'); }
function branchRows_() {
  if (_mem.__branchRows) return _mem.__branchRows;
  var sh = privateSheet_(BRANCH_SHEET), last = sh.getLastRow(), idx = {}, rows = [];
  if (last) sh.getRange(1, 1, last, 3).getValues().forEach(function (r, i) { if (r[0]) { var o = { pos: i + 1, key: String(r[0]), num: num_(r[1]), text: r[2] === null || r[2] === undefined ? '' : String(r[2]) }; rows.push(o); idx[o.key] = o; } });
  _mem.__branchRows = { sh: sh, rows: rows, idx: idx, dirty: {} };
  return _mem.__branchRows;
}
function branchGet_(key) { return branchRows_().idx[key] || null; }
function branchPut_(key, num, text) {
  var b = branchRows_(), r = b.idx[key];
  if (!r) { r = { pos: 0, key: key, num: 0, text: '' }; b.idx[key] = r; b.rows.push(r); }
  r.num = num; r.text = text === undefined ? r.text : String(text); b.dirty[key] = r;
}
/** Written once the request has done all its checks (doPost), so a refused request leaves no branch rows. */
function branchFlush_() {
  var b = _mem.__branchRows; if (!b || !Object.keys(b.dirty).length) return;
  var next = b.sh.getLastRow() + 1;
  Object.keys(b.dirty).forEach(function (k) {
    var r = b.dirty[k];
    if (!r.pos) { r.pos = next++; ensureRows_(b.sh, r.pos); }
    b.sh.getRange(r.pos, 1, 1, 3).setValues([[r.key, r.num, r.text]]);
  });
  b.dirty = {};
}
function branchQty_(pid, bid) { var r = branchGet_('s|' + pid + '|' + bid); return r ? r.num : 0; }
function branchMove_(pid, bid, delta, name) {
  if (Math.abs(delta) < 1e-9) return;
  var have = branchQty_(pid, bid), next = round_(have + delta, 4);
  if (delta < 0 && next < -1e-9) fail_((bid === BRANCH_TRANSIT ? 'Only ' : 'Only ') + round_(have, 4) + ' of ' + name + ' in ' + branchName_(bid) + (bid === BRANCH_TRANSIT ? '' : '. Move stock from another branch first (Branch transfer)'));
  branchPut_('s|' + pid + '|' + bid, next);
}
function serialBranch_(serialId) { var r = branchGet_('n|' + serialId); return r && r.text ? r.text : branchDefault_(); }
/* Hooks called by insertMany_ and update_ (only while branches are on and the request has a branch). */
function branchOnInsert_(name, objs) {
  if (!_branch) return;
  if (name === 'Products') objs.forEach(function (o) { if (num_(o.stock) && !isService_(o)) branchMove_(o.id, _branch, num_(o.stock), o.name); });
  else if (name === 'SerialItems') objs.forEach(function (o) { if (o.status === 'in_stock') branchPut_('n|' + o.id, 0, _branch); });
  else if (BRANCH_DOC_TABLES.indexOf(name) >= 0) objs.forEach(function (o) { branchPut_('d|' + name + '|' + o.id, 0, _branch); });
  else if (name === 'AccountTxns' && _reqUser && branchFixed_(_reqUser)) {
    var ab = accountBranches_(), mine = branchFixed_(_reqUser);
    objs.forEach(function (o) { if (ab[o.account_id] && ab[o.account_id] !== mine) fail_('That account belongs to ' + branchName_(ab[o.account_id]) + ' — use an account of your branch'); });
  }
}
function branchOnUpdate_(name, r, patch) {
  if (!_branch || _mem.__branchSkip) return;
  if (name === 'Repairs' && !branchGet_('d|Repairs|' + r.id)) branchPut_('d|Repairs|' + r.id, 0, _branch);
  if (name === 'Products' && patch.stock !== undefined && !isService_(r)) {
    var delta = round_(num_(patch.stock) - num_(r.stock), 4), held = repairReservations_(_mem.__repairDelivery, _branch).qty[r.id] || 0;
    if (delta < 0 && held > 0 && branchQty_(r.id, _branch) + delta < held - 1e-9) fail_('Stock is reserved for open repair or service jobs in ' + branchName_(_branch) + ': ' + r.name);
    branchMove_(r.id, _branch, delta, r.name);
  }
  if (name === 'SerialItems' && patch.status !== undefined && patch.status !== r.status) {
    if (r.status === 'in_stock' && patch.status !== 'in_stock') {
      var at = serialBranch_(r.id);
      if (at !== _branch) fail_('Serial ' + r.serial + ' is in ' + branchName_(at) + ', not in this branch. Move it with a branch transfer first');
    } else if (patch.status === 'in_stock') branchPut_('n|' + r.id, 0, _branch);
  }
}
/** A user fixed to a branch sees only that branch's documents; others see all. */
function branchSees_(table, id) { var f = _reqUser ? branchFixed_(_reqUser) : ''; if (table === 'Repairs' && !branchGet_('d|Repairs|' + id)) return true; return !f || docBranch_(table, id) === f; }
function branchRequire_(table, id) {
  // Shared party ledgers/accounts have no document branch tag.
  if (BRANCH_DOC_TABLES.indexOf(table) < 0) return;
  if (!branchSees_(table, id)) fail_('Permission denied: this document belongs to another branch');
}
function inDocumentBranch_(table, id, run) {
  branchRequire_(table, id);
  var old = _branch; if (_branch && (table !== 'Repairs' || branchGet_('d|Repairs|' + id))) _branch = docBranch_(table, id);
  try { return run(); } finally { _branch = old; }
}
function docBranch_(table, id) { var r = branchGet_('d|' + table + '|' + id); return r && r.text ? r.text : branchDefault_(); }

/** Stock quantities kept apart by selling unit ("12 pcs · 30.5 meter"): pieces and meters must not be added together. */
function unitQtyText_(m) {
  var keys = Object.keys(m || {}).filter(function (u) { return Math.abs(m[u]) > 1e-9; }).sort();
  if (!keys.length) return '0';
  if (keys.length === 1 && keys[0] === 'pcs') return String(round_(m.pcs, 4));
  return keys.map(function (u) { return round_(m[u], 4) + ' ' + u; }).join(' · ');
}
function addUnitQty_(maps, id, unit, n) { var m = maps[id] || (maps[id] = {}); unit = unit || 'pcs'; m[unit] = round_((m[unit] || 0) + n, 4); }
/* ---- Branch admin: list, add, change; who works where; which account belongs to which branch. */
function branchesInfo_(user) {
  var on = branchesOn_();
  return { on: on, list: branchesAll_(), mine: branchFixed_(user), current: _branch, can_switch: on && !branchFixed_(user) };
}
function branchesGet_(p, user) {
  var b = branchesInfo_(user), stock = {};
  var units = {}, prods = indexBy_(all_('Products'));
  branchRows_().rows.forEach(function (r) { if (r.key.indexOf('s|') === 0) { var k = r.key.split('|'), bid = k[2]; stock[bid] = round_((stock[bid] || 0) + r.num, 4); addUnitQty_(units, bid, (prods[k[1]] || {}).unit, r.num); } });
  b.stock_units = stock;
  b.stock_text = {}; Object.keys(units).forEach(function (bid) { b.stock_text[bid] = unitQtyText_(units[bid]); }); b.user_branches = userBranches_(); b.account_branches = accountBranches_();
  b.users = all_('Users').filter(function (u) { return u.active; }).map(function (u) { return { id: u.id, name: u.name, role: u.role }; });
  b.accounts = all_('Accounts').filter(function (a) { return a.active; }).map(function (a) { return { id: a.id, name: a.name, type: a.type }; });
  return b;
}
function branchSave_(p, user) {
  if (user.role !== 'admin') fail_('Only an admin can change branches');
  var list = branchesAll_(), wasOn = branchesOn_(), name = String(p.name || '').trim().slice(0, 80);
  if (!name) fail_('Write the branch name');
  if (list.some(function (b) { return b.id !== p.id && nameKey_(b.name) === nameKey_(name); })) fail_('A branch named "' + name + '" already exists');
  var row = { name: name, address: String(p.address || '').trim().slice(0, 300), phone: String(p.phone || '').trim().slice(0, 40), active: p.active === undefined ? true : (p.active === true || p.active === 'true') };
  var b;
  if (p.id) {
    b = list.filter(function (x) { return x.id === p.id; })[0]; if (!b) fail_('Branch not found');
    if (b.main && !row.active) fail_('The Main Branch cannot be closed. You can rename it');
    if (b.active && !row.active) {
      var left = 0; branchRows_().rows.forEach(function (r) { if (r.key.indexOf('s|') === 0 && r.key.split('|')[2] === b.id) left += Math.abs(r.num); });
      if (left > 1e-9) fail_(b.name + ' still has stock. Move it to another branch first');
      if (branchTransfers_().some(function (t) { return t.status === 'in_transit' && (t.from === b.id || t.to === b.id); })) fail_(b.name + ' has a transfer on the way');
      var ub = userBranches_(), staff = all_('Users').filter(function (u) { return u.active && u.role !== 'admin' && ub[u.id] === b.id; }).map(function (u) { return u.name; });
      if (staff.length) fail_(b.name + ' still has staff: ' + staff.slice(0, 5).join(', ') + (staff.length > 5 ? '…' : '') + '. Move them to another branch first');
      if (list.filter(function (x) { return x.active && x.id !== b.id; }).length === 0) fail_('Keep at least one branch open');
    }
    Object.assign(b, row);
  } else {
    // The very first branch: the shop as it is today becomes the Main Branch (with all its stock), then this one is added.
    if (!list.length && nameKey_(name) !== nameKey_(MAIN_BRANCH)) list.push({ id: 'b' + uid_().slice(0, 10), created_at: now_(), name: MAIN_BRANCH, address: '', phone: '', active: true, main: true });
    b = Object.assign({ id: 'b' + uid_().slice(0, 10), created_at: now_() }, row, { main: !list.length });
    if (!list.length) b.active = true;
    list.push(b);
  }
  setSetting_('branches', JSON.stringify(list));
  // The first branch takes all the stock and serials the shop has today.
  if (!wasOn && branchesOn_()) {
    var first = branchDefault_();
    all_('Repairs').forEach(function(job){if(!branchGet_('d|Repairs|' + job.id))branchPut_('d|Repairs|' + job.id,0,first);});
    all_('Products').forEach(function (pr) { if (!isService_(pr) && Math.abs(num_(pr.stock)) > 1e-9 && !branchGet_('s|' + pr.id + '|' + first)) branchPut_('s|' + pr.id + '|' + first, num_(pr.stock)); });
    all_('SerialItems').forEach(function (s) { if (s.status === 'in_stock' && !branchGet_('n|' + s.id)) branchPut_('n|' + s.id, 0, first); });
  }
  audit_(user, p.id ? 'branch_update' : 'branch_create', { name: b.name, active: b.active });
  _branch = branchFor_(user, _branch);
  return branchesGet_({}, user);
}
function branchAssign_(p, user) {
  if (user.role !== 'admin') fail_('Only an admin can change branches');
  if (!branchesOn_()) fail_('Add a branch first');
  var ub = userBranches_(), ab = accountBranches_();
  Object.keys(p.users || {}).forEach(function (uid) {
    var bid = String(p.users[uid] || '');
    if (!all_('Users').some(function (u) { return u.id === uid; })) fail_('User not found');
    if (bid && !branchActive_(bid) && ub[uid] !== bid) fail_('Choose an open branch');
    if (bid) ub[uid] = bid; else delete ub[uid];
  });
  Object.keys(p.accounts || {}).forEach(function (aid) {
    var bid = String(p.accounts[aid] || '');
    if (!all_('Accounts').some(function (a) { return a.id === aid; })) fail_('Account not found');
    if (bid && !branchActive_(bid)) fail_('Choose an open branch');
    if (bid) ab[aid] = bid; else delete ab[aid];
  });
  setSetting_('user_branches', JSON.stringify(ub)); setSetting_('account_branches', JSON.stringify(ab));
  audit_(user, 'branch_assign', { users: Object.keys(p.users || {}).length, accounts: Object.keys(p.accounts || {}).length });
  return branchesGet_({}, user);
}

/* ---- Branch transfers: stock leaves the sending branch at once and waits "in transit" until the receiving
 * branch takes it in (or the sender cancels). Serial products move by serial number. */
function branchTransfers_() {
  return branchRows_().rows.filter(function (r) { return r.key.indexOf('t|') === 0; }).map(function (r) { try { var t = JSON.parse(r.text); t.id = r.key.slice(2); return t; } catch (e) { return null; } })
    .filter(Boolean).sort(function (a, b) { return String(b.sent_at).localeCompare(String(a.sent_at)); });
}
function branchTransferPut_(t) { var c = Object.assign({}, t); delete c.id; branchPut_('t|' + t.id, Date.now(), JSON.stringify(c)); }
function branchTransfersList_(p, user) {
  if (!branchesOn_()) return { on: false, transfers: [] };
  var mine = branchFixed_(user);
  var visible = branchTransfers_().filter(function (t) { return !mine || t.from === mine || t.to === mine; });
  var pending = visible.filter(function (t) { return t.status === 'in_transit'; });
  var recent = visible.filter(function (t) { return t.status !== 'in_transit'; }).slice(0, 500);
  return { on: true, current: _branch, transfers: pending.concat(recent).map(function (t) {
    return Object.assign(t, { from_name: branchName_(t.from), to_name: branchName_(t.to) }); }) };
}
function branchTransferSerials_(p) {
  if (!_branch) return [];
  var reserved = repairReservations_(null, _branch).serial;
  return all_('SerialItems').filter(function (s) {
    return s.product_id === p.product_id && s.status === 'in_stock' &&
      !reserved[s.id] && serialBranch_(s.id) === _branch;
  }).map(function (s) { return { serial: s.serial }; });
}
function branchTransferSend_(p, user) {
  if (!branchesOn_()) fail_('Add branches first');
  var from = _branch, to = String(p.to || ''), reserved = repairReservations_(null, _branch);
  if (!branchActive_(to)) fail_('Choose the branch to send to');
  if (to === from) fail_('Choose another branch than this one');
  var pmap = indexBy_(all_('Products')), sidx = {}, lines = [], seen = {};
  all_('SerialItems').forEach(function (s) { if (s.status === 'in_stock') sidx[s.product_id + '|' + String(s.serial).toLowerCase()] = s; });
  (p.items || []).forEach(function (it) {
    var pr = pmap[it.product_id]; if (!pr || isService_(pr)) fail_('A product in the transfer is not a stock product');
    if (seen[pr.id]) fail_(pr.name + ' is listed twice'); seen[pr.id] = 1;
    var line = { product_id: pr.id, name: pr.name, unit: pr.unit || '', qty: 0, serials: [], serial_ids: [] };
    if (isSerialProduct_(pr)) {
      splitSerials_(it.serials).forEach(function (sn) {
        var s = sidx[pr.id + '|' + String(sn).toLowerCase()]; if (!s) fail_('Serial ' + sn + ' of ' + pr.name + ' is not in stock');
        if (serialBranch_(s.id) !== from) fail_('Serial ' + sn + ' is in ' + branchName_(serialBranch_(s.id)) + ', not in this branch');
        if (reserved.serial[s.id]) fail_('Serial ' + sn + ' is reserved for a repair or service job');
        if (line.serial_ids.indexOf(s.id) >= 0) fail_('Serial ' + sn + ' is listed twice');
        line.serials.push(s.serial); line.serial_ids.push(s.id);
      });
      line.qty = line.serials.length;
    } else {
      line.qty = inventoryQuantity_(it.qty, pr.name);
      if (!isDecimalUnit_(pr.unit) && line.qty % 1 !== 0) fail_('Quantity of ' + pr.name + ' must be a whole number');
    }
    if (!(line.qty > 0)) fail_('Write how many ' + pr.name + ' to send');
    if ((reserved.qty[pr.id] || 0) > 0 && line.qty > branchQty_(pr.id, from) - (reserved.qty[pr.id] || 0) + 1e-9) fail_('Only unreserved stock can be transferred: ' + pr.name);
    lines.push(line);
  });
  if (!lines.length) fail_('Add at least one product');
  lines.forEach(function (l) {
    branchMove_(l.product_id, from, -l.qty, l.name); branchMove_(l.product_id, BRANCH_TRANSIT, l.qty, l.name);
    l.serial_ids.forEach(function (sid) { branchPut_('n|' + sid, 0, BRANCH_TRANSIT); });
  });
  var t = { id: uid_(), no: nextNo_('seq_branch_transfer', 'BT-'), from: from, to: to, items: lines, note: String(p.note || '').trim().slice(0, 300), status: 'in_transit', sent_at: now_(), sent_by: user.name };
  branchTransferPut_(t);
  audit_(user, 'branch_transfer_send', { no: t.no, from: branchName_(from), to: branchName_(to), items: lines.length });
  return Object.assign(t, { from_name: branchName_(from), to_name: branchName_(to) });
}
function branchTransferFinish_(p, user, receive) {
  var t = branchTransfers_().filter(function (x) { return x.id === p.id; })[0]; if (!t) fail_('Transfer not found');
  if (t.status !== 'in_transit') fail_('This transfer is already ' + t.status);
  var mine = branchFixed_(user), dest = receive ? t.to : t.from;
  if (mine && mine !== dest) fail_(receive ? 'Only ' + branchName_(t.to) + ' can take this transfer in' : 'Only ' + branchName_(t.from) + ' can cancel this transfer');
  t.items.forEach(function (l) {
    branchMove_(l.product_id, BRANCH_TRANSIT, -l.qty, l.name); branchMove_(l.product_id, dest, l.qty, l.name);
    (l.serial_ids || []).forEach(function (sid) { branchPut_('n|' + sid, 0, dest); });
  });
  t.status = receive ? 'received' : 'cancelled'; t.done_at = now_(); t.done_by = user.name; t.done_note = String(p.note || '').trim().slice(0, 300);
  branchTransferPut_(t);
  audit_(user, receive ? 'branch_transfer_receive' : 'branch_transfer_cancel', { no: t.no });
  return Object.assign(t, { from_name: branchName_(t.from), to_name: branchName_(t.to) });
}

/* ---- All branches side by side: sales, returns, purchases, expenses, profit, stock and cash. */
function branchReport_(p, user) {
  if (!branchesOn_()) fail_('Add branches first (Settings → Branches)');
  var t = today_(), from = String(p.from || t.slice(0, 8) + '01').slice(0, 10), to = String(p.to || t).slice(0, 10);
  if (!isDate_(from) || !isDate_(to)) fail_('Choose valid dates');
  var limited = branchFixed_(user) || (user.role !== 'admin' ? _branch : '');
  var branches = branchesAll_().filter(function (b) { return !limited || b.id === limited; });
  var ids = branches.map(function (b) { return b.id; }), out = {}, showCost = can_(user, 'cost');
  var blank = function () { return { sales: 0, sales_count: 0, paid: 0, received: 0, credit_used: 0, due: 0, profit: 0, returns: 0, purchases: 0, purchase_count: 0, expenses: 0, stock_qty: 0, stock_value: 0, cash: 0 }; };
  ids.concat(['all']).forEach(function (id) { out[id] = blank(); });
  var add = function (id, k, v) { if (limited && id !== limited) return; if (!out[id]) out[id] = blank(); out[id][k] = round_(out[id][k] + v); out.all[k] = round_(out.all[k] + v); };
  var inRange = function (r) { var d = String(r.date).slice(0, 10); return d >= from && d <= to && r.status !== 'cancelled'; };
  all_('Sales').filter(inRange).forEach(function (s) {
    var b = docBranch_('Sales', s.id), paid = num_(s.paid), credit = num_(s.credit_used);
    add(b, 'sales', num_(s.total)); add(b, 'sales_count', 1);
    add(b, 'paid', paid); add(b, 'received', paid - credit); add(b, 'credit_used', credit);
    add(b, 'due', num_(s.due)); add(b, 'profit', num_(s.profit));
  });
  all_('SalesReturns').filter(inRange).forEach(function (r) {
    add(docBranch_('SalesReturns', r.id), 'returns', num_(r.total));
    // Reverse the profit in the selling branch, even if another branch accepts the return.
    add(docBranch_('Sales', r.sale_id), 'profit', -returnProfit_(r));
  });
  all_('Purchases').filter(inRange).forEach(function (r) { var b = docBranch_('Purchases', r.id); add(b, 'purchases', num_(r.total)); add(b, 'purchase_count', 1); });
  var fmB = expenseForMonthMap_(); // expenses count in the month they are for, like Profit
  all_('Expenses').filter(function (r) { return inRange({ date: expenseBookDate_(r, fmB), status: r.status }); }).forEach(function (r) { add(docBranch_('Expenses', r.id), 'expenses', num_(r.amount)); });
  var pmap = indexBy_(all_('Products')), transit = { qty: 0, value: 0 }, serialCosts = {}, units = {};
  all_('SerialItems').forEach(function (sn) {
    if (sn.status !== 'in_stock') return;
    var k = sn.product_id + '|' + serialBranch_(sn.id); serialCosts[k] = (serialCosts[k] || 0) + num_(sn.cost);
  });
  branchRows_().rows.forEach(function (r) {
    if (r.key.indexOf('s|') !== 0 || !r.num) return;
    var k = r.key.split('|'), pr = pmap[k[1]]; if (!pr) return;
    if (limited && k[2] !== limited) return;
    var v = isSerialProduct_(pr) ? (serialCosts[k[1] + '|' + k[2]] || 0) : r.num * num_(pr.cost_price);
    if (k[2] === BRANCH_TRANSIT) { transit.qty = round_(transit.qty + r.num, 4); transit.value += v; addUnitQty_(units, 'transit', pr.unit, r.num); return; }
    var totals = out[k[2]] || (out[k[2]] = blank());
    totals.stock_qty += r.num; out.all.stock_qty += r.num;
    totals.stock_value += v; out.all.stock_value += v;
    addUnitQty_(units, k[2], pr.unit, r.num); addUnitQty_(units, 'all', pr.unit, r.num);
  });
  // Quantities by unit for the screen (stock_qty adds pieces and meters together and stays only for older screens).
  ids.concat(['all']).forEach(function (id) {
    var r = out[id];
    r.stock_text = unitQtyText_(units[id]);
    r.stock_qty = round_(r.stock_qty, 4); r.stock_value = round_(r.stock_value);
  });
  transit.value = round_(transit.value);
  transit.text = unitQtyText_(units.transit);
  var ab = accountBranches_(), unassigned = 0;
  accountsList_().filter(function (a) { return a.active; }).forEach(function (a) { if (ab[a.id]) add(ab[a.id], 'cash', num_(a.balance)); else unassigned = round_(unassigned + num_(a.balance)); });
  if (!limited) out.all.cash = round_(out.all.cash + unassigned);
  var rows = branches.map(function (b) { return Object.assign({ id: b.id, name: b.name, active: b.active }, out[b.id]); });
  if (!showCost) rows.concat([out.all]).forEach(function (r) { delete r.profit; delete r.stock_value; });
  return { from: from, to: to, branches: rows, all: limited ? null : out.all, transit: limited ? null : showCost ? transit : { qty: transit.qty, text: transit.text }, shared_cash: limited ? null : unassigned };
}

/* ---- Approvals: chosen staff / managers send purchases, supplier payments, collections, expenses and branch
 * transfers to an admin. The work is checked exactly as if it were saved, then held (stock, cash, dues and ledgers do
 * not change) until an admin approves it — then it is saved as that person's work — or rejects it with a reason. */
var APPROVAL_SHEET = '__KarvioApprovals', APPROVAL_MAX = 20000;
var APPROVAL_KINDS = { purchase: 'Purchase', payment: 'Supplier payment', collection: 'Collection', expense: 'Expense', transfer: 'Branch transfer' };
var APPROVAL_ROUTE = { 'purchase.create': 'purchase', 'supplier.payment': 'payment', 'customer.payment': 'collection', 'expense.create': 'expense', 'courier.manual.paid': 'expense', 'branch.transfer.send': 'transfer',
  'hr.pay': 'expense', 'hr.pay.all': 'expense', 'buyback.create': 'purchase' }; // a buy back pays money for stock, like a purchase // salary, advances and commission are expenses too
var DEFAULT_APPROVAL_SMS = '{staff} sent a {kind} for approval: {details}. Open Karvio → Approval. {shop}';
function approvalUsers_() { try { var m = JSON.parse(getSetting_('approval_users', '{}') || '{}'); return m && typeof m === 'object' ? m : {}; } catch (e) { return {}; } }
function approvalKindsOf_(uid) { var k = approvalUsers_()[uid]; return Array.isArray(k) ? k.filter(function (x) { return APPROVAL_KINDS[x]; }) : []; }
function approvalKindsSet_(uid, kinds) {
  var list = (Array.isArray(kinds) ? kinds : String(kinds || '').split(',')).map(function (x) { return String(x).trim(); }).filter(function (x, i, a) { return APPROVAL_KINDS[x] && a.indexOf(x) === i; });
  var m = approvalUsers_(); if (list.length) m[uid] = list; else delete m[uid];
  setSetting_('approval_users', JSON.stringify(m));
  return list;
}
function approvalNeeded_(user, kind) { return user.role !== 'admin' && approvalKindsOf_(user.id).indexOf(kind) >= 0; }
function approvalRows_() {
  if (_mem.__approvalRows) return _mem.__approvalRows;
  // Reading never makes the sheet (a read must not write); the first request creates it.
  var sh = ss_().getSheetByName(APPROVAL_SHEET), last = sh ? sh.getLastRow() : 0, rows = [];
  if (last) sh.getRange(1, 1, last, 3).getValues().forEach(function (r, i) { if (r[0]) { try { var o = JSON.parse(r[2]); o.id = String(r[0]); rows.push({ pos: i + 1, o: o }); } catch (e) { /* damaged row: skipped */ } } });
  _mem.__approvalRows = { sh: sh, rows: rows };
  return _mem.__approvalRows;
}
function approvalWrite_(o) {
  var all = approvalRows_(), row = all.rows.filter(function (r) { return r.o.id === o.id; })[0];
  if (!all.sh) all.sh = privateSheet_(APPROVAL_SHEET);
  var copy = Object.assign({}, o); delete copy.id;
  if (row) { all.sh.getRange(row.pos, 1, 1, 3).setValues([[o.id, Date.now(), JSON.stringify(copy)]]); row.o = o; }
  else {
    if (all.rows.length >= APPROVAL_MAX) fail_('There are ' + APPROVAL_MAX + ' approval requests. Contact support to archive old ones');
    var pos = all.sh.getLastRow() + 1; ensureRows_(all.sh, pos);
    all.sh.getRange(pos, 1, 1, 3).setValues([[o.id, Date.now(), JSON.stringify(copy)]]);
    all.rows.push({ pos: pos, o: o });
  }
  flush_();
}
/** Undo everything a checked-but-held request staged: no row, SMS or cached change of it survives. */
function approvalDiscard_() {
  if (_txn) { Object.keys(_txn.rows).forEach(function (k) { delete _txn.rows[k]; }); _txn.sms.length = 0; }
  _mem = {};
}
function approvalMoney_(v) { return 'Tk ' + smsAmt_(v); }
/** What the request is, in a few words and lines, for the list, the SMS and the dashboard. */
function approvalSummary_(kind, p, r) {
  var name = function (table, id) { var x = all_(table).filter(function (y) { return y.id === id; })[0]; return x ? x.name : ''; };
  if (kind === 'purchase') {
    var pu = (r && r.purchase) || {};
    return { party: (r && r.supplier && r.supplier.name) || pu.supplier_name || name('Suppliers', p.supplier_id), amount: num_(pu.total), date: String(pu.date || p.date || '').slice(0, 10),
      lines: ((r && r.items) || []).map(function (i) { return { name: i.name, qty: num_(i.qty), price: num_(i.cost), total: num_(i.total), serials: String(i.serials || '') }; }),
      paid: num_(pu.paid), note: p.note || '', ref: p.supplier_invoice || '' };
  }
  if (kind === 'payment') return { party: name('Suppliers', p.supplier_id), amount: round_(num_(p.amount)), date: String(p.date || '').slice(0, 10), account: name('Accounts', p.account_id), note: p.note || '', direction: p.direction || 'pay' };
  if (kind === 'collection') return { party: (r && r.customer) || name('Customers', p.customer_id), amount: round_(num_(p.amount)), date: String((r && r.date) || p.date || '').slice(0, 10), account: (r && r.account) || name('Accounts', p.account_id), note: p.note || '', direction: p.direction || 'receive' };
  if (kind === 'expense' && r && r.hr_summary) return Object.assign({ date: String(p.date || '').slice(0, 10), account: name('Accounts', p.account_id), note: p.note || '' }, r.hr_summary);
  if (kind === 'expense') return { party: p.category || (r && r.category) || '', amount: round_(num_(p.amount)), date: String((r && r.date) || p.date || '').slice(0, 10), account: name('Accounts', p.account_id), note: p.note || '' };
  var t = r || {};
  return { party: (t.from_name || '') + ' → ' + (t.to_name || ''), amount: 0, date: String(t.date || '').slice(0, 10), note: p.note || '',
    lines: (t.lines || []).map(function (l) { return { name: l.name, qty: num_(l.qty), serials: (l.serials || []).join ? l.serials.join(', ') : String(l.serials || '') }; }) };
}
function approvalText_(a) {
  var s = a.summary || {}, parts = [s.party];
  if (s.amount) parts.push(approvalMoney_(s.amount));
  if (a.kind === 'transfer' && s.lines) parts.push(s.lines.length + ' item' + (s.lines.length === 1 ? '' : 's'));
  return parts.filter(Boolean).join(', ');
}
function approvalHold_(kind, req, route, user) {
  var payload = req.payload || {};
  // Work sent for approval keeps the day it was done: a blank date becomes today, not the day an admin approves it.
  if (kind !== 'transfer' && (payload.date === undefined || payload.date === null || String(payload.date).trim() === '')) payload = Object.assign({}, payload, { date: today_() });
  var preview = route.fn(payload, user, req.token, true); // check the save without writing private booking records
  var branch = _branch;
  approvalDiscard_();
  _branch = branch;
  var a = { id: uid_(), no: '', kind: kind, action: req.action, payload: payload, branch: branch || '', user_id: user.id, user_name: user.name, user_role: user.role,
    created_at: now_(), status: 'pending', summary: approvalSummary_(kind, payload, preview) };
  // Next number after the highest one used (never repeats, even if a row is damaged or removed).
  var top = 0; approvalRows_().rows.forEach(function (r) { var m = /^APR-(\d+)$/.exec(String(r.o.no || '')); if (m) top = Math.max(top, Number(m[1])); });
  if (approvalRows_().sh) top = Math.max(top, approvalRows_().sh.getLastRow());
  a.no = 'APR-' + ('00000' + (top + 1)).slice(-6);
  approvalWrite_(a);
  audit_(user, 'approval_request', { no: a.no, kind: APPROVAL_KINDS[kind], details: approvalText_(a) });
  var sms = null;
  if (smsOn_('approval')) {
    var numbers = smsAdminNumbers_('sms_approval_numbers');
    if (numbers.length) sms = smsToAll_(numbers, fillTpl_(getSetting_('sms_approval_template') || DEFAULT_APPROVAL_SMS,
      { staff: user.name, kind: APPROVAL_KINDS[kind], details: approvalText_(a), no: a.no, branch: branch ? branchName_(branch) : '', shop: getSetting_('shop_name') }, 'raw'));
  }
  return { pending_approval: true, approval: approvalOut_(a), sms: sms };
}
function approvalOut_(a) {
  return { id: a.id, no: a.no, kind: a.kind, kind_label: APPROVAL_KINDS[a.kind], status: a.status, created_at: a.created_at, user_id: a.user_id, user_name: a.user_name,
    branch: a.branch, branch_name: a.branch ? branchName_(a.branch) : '', summary: a.summary, details: approvalText_(a),
    decided_at: a.decided_at || '', decided_by: a.decided_by || '', reason: a.reason || '', result_no: a.result_no || '' };
}
/** Admins see every request; everyone else sees their own. */
function approvalsList_(p, user) {
  var admin = user.role === 'admin', kind = APPROVAL_KINDS[p.kind] ? p.kind : '', status = ['pending', 'approved', 'rejected'].indexOf(p.status) >= 0 ? p.status : '';
  var list = approvalRows_().rows.map(function (r) { return r.o; }).filter(function (a) {
    return (admin || a.user_id === user.id) && (!kind || a.kind === kind) && (!status || a.status === status);
  }).sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); });
  var counts = {}; approvalRows_().rows.forEach(function (r) { var a = r.o; if (a.status === 'pending' && (admin || a.user_id === user.id)) counts[a.kind] = (counts[a.kind] || 0) + 1; });
  return { rows: list.slice(0, 1000).map(approvalOut_), pending: counts, admin: admin };
}
function approvalPending_() {
  return approvalRows_().rows.map(function (r) { return r.o; }).filter(function (a) { return a.status === 'pending'; })
    .sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); }).map(approvalOut_);
}
/** Approve: saved now as the staff member's own work (in their branch); Reject: a reason is required. */
function approvalDecide_(p, user) {
  if (user.role !== 'admin') fail_('Only an admin can approve or reject');
  var row = approvalRows_().rows.filter(function (r) { return r.o.id === String(p.id || ''); })[0];
  if (!row) fail_('Approval request not found');
  var a = row.o;
  if (a.status !== 'pending') fail_('This request was already ' + a.status + (a.decided_by ? ' by ' + a.decided_by : ''));
  if (p.decision === 'reject') {
    var reason = String(p.reason || '').trim().slice(0, 300); if (!reason) fail_('Write why it is rejected');
    a = Object.assign({}, a, { status: 'rejected', decided_at: now_(), decided_by: user.name, reason: reason });
    audit_(user, 'approval_reject', { no: a.no, kind: APPROVAL_KINDS[a.kind], by: a.user_name, reason: reason });
    approvalWrite_(a);
    return approvalOut_(a);
  }
  if (p.decision !== 'approve') fail_('Choose approve or reject');
  var route = ROUTES[a.action]; if (!route) fail_('This kind of work can no longer be saved');
  var staff = all_('Users').filter(function (u) { return u.id === a.user_id; })[0];
  // The person must still be allowed to do this work now; otherwise the request can only be rejected.
  if (!staff) fail_(a.user_name + '\'s account no longer exists. Reject this request');
  if (!staff.active) fail_(a.user_name + '\'s account is disabled. Reject this request, or enable the account first');
  if (route.perm && !can_(staff, route.perm)) fail_(a.user_name + ' is no longer allowed to do this (' + (PERMS[route.perm] || route.perm) + '). Reject this request, or give the permission back first');
  var here = _branch, who = _reqUser, result;
  _branch = a.branch || ''; _reqUser = staff;
  try { result = route.fn(a.payload || {}, staff); }
  finally { _branch = here; _reqUser = who; }
  var no = (result && result.purchase && result.purchase.invoice_no) || (result && result.receipt_no) || (result && result.no) || (result && result.id) || '';
  a = Object.assign({}, a, { status: 'approved', decided_at: now_(), decided_by: user.name, result_no: String(no) });
  audit_(user, 'approval_approve', { no: a.no, kind: APPROVAL_KINDS[a.kind], by: a.user_name, saved: a.result_no });
  approvalWrite_(a);
  return Object.assign(approvalOut_(a), { result: result });
}

/* ---- Branch stock: every product with how much each branch holds, what is on the way, and the shop total.
 * Read only. Quantities come from the branch rows (the same numbers each branch sells from); serial products also
 * list which serial numbers are in which branch. Cost value only for users who may see cost. */
function branchStockData_(showCost, onlyPid) {
  var list = branchesAll_(), ids = list.map(function (b) { return b.id; }), per = {}, serials = {}, sCost = {};
  branchRows_().rows.forEach(function (r) {
    if (r.key.indexOf('s|') !== 0 || !r.num) return;
    var k = r.key.split('|'); if (onlyPid && k[1] !== onlyPid) return;
    (per[k[1]] = per[k[1]] || {})[k[2]] = r.num;
  });
  all_('SerialItems').forEach(function (sn) {
    if (sn.status !== 'in_stock' || (onlyPid && sn.product_id !== onlyPid)) return;
    var at = serialBranch_(sn.id), m = serials[sn.product_id] = serials[sn.product_id] || {};
    (m[at] = m[at] || []).push(String(sn.serial));
    sCost[sn.product_id] = (sCost[sn.product_id] || 0) + num_(sn.cost);
  });
  return { list: list, ids: ids, per: per, serials: serials, sCost: sCost, showCost: showCost };
}
function branchStockRow_(pr, d) {
  var q = d.per[pr.id] || {}, sn = d.serials[pr.id] || {}, row = { by: {}, serials: {}, transit: round_(q[BRANCH_TRANSIT] || 0, 4) }, sum = 0;
  d.ids.forEach(function (id) { var n = round_(q[id] || 0, 4); row.by[id] = n; sum += n; if (sn[id]) row.serials[id] = sn[id].slice().sort(); });
  if (sn[BRANCH_TRANSIT]) row.serials[BRANCH_TRANSIT] = sn[BRANCH_TRANSIT].slice().sort();
  row.total = round_(sum + row.transit, 4);
  if (d.showCost) row.value = isSerialProduct_(pr) ? round_(d.sCost[pr.id] || 0, 4) : round_(row.total * num_(pr.cost_price), 8);
  return row;
}
/** Reports → Branch stock. */
function branchStock_(p, user) {
  if (!branchesOn_()) fail_('Add branches first (Settings → Branches)');
  var d = branchStockData_(can_(user, 'cost')), cats = indexBy_(all_('Categories')), brands = indexBy_(all_('Brands'));
  var rows = all_('Products').filter(function (pr) { return !isService_(pr); }).map(function (pr) {
    var r = branchStockRow_(pr, d);
    return Object.assign(r, { product_id: pr.id, name: pr.name, unit: pr.unit || 'pcs', active: pr.active !== false && pr.active !== 'false', serial: isSerialProduct_(pr),
      group_id: pr.category_id || '', group: (cats[pr.category_id] || {}).name || 'No group', category_id: pr.subcategory_id || '', category: (cats[pr.subcategory_id] || {}).name || 'No category',
      brand_id: pr.brand_id || '', brand: (brands[pr.brand_id] || {}).name || 'No brand' });
  }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
  var totals = { by: {}, transit: 0, total: 0, value: 0 };
  rows.forEach(function (r) { d.ids.forEach(function (id) { totals.by[id] = round_((totals.by[id] || 0) + r.by[id], 4); }); totals.transit = round_(totals.transit + r.transit, 4); totals.total = round_(totals.total + r.total, 4); if (d.showCost) totals.value += r.value; });
  if (d.showCost) totals.value = round_(totals.value); else delete totals.value;
  return { branches: d.list.map(function (b) { return { id: b.id, name: b.name, main: !!b.main, active: b.active }; }), rows: rows, totals: totals, cost: d.showCost, current: _branch || '' };
}

/* ---- Owner's money: deposits (capital in) and withdrawals (drawings). They move an account balance
 * but are never sales, expenses or profit. Cash-count corrections from Day close are not the owner's money. */
function isCashCount_(t) { return /^(Deposit|Withdrawal) — cash count (extra|shortage) on \d{4}-\d{2}-\d{2} — /.test(String(t.note || '')); }
function ownerEntries_() {
  return all_('AccountTxns').filter(function (t) { return t.ref_type === 'manual' && !t.voided && !isCashCount_(t); })
    .sort(function (a, b) { return String(a.date).localeCompare(String(b.date)) || a._row - b._row; });
}
function ownerMoney_(p, user) {
  var from = p.from || '', to = p.to || '';
  if ((from && !isDate_(from)) || (to && !isDate_(to))) fail_('Choose valid dates');
  var accs = indexBy_(all_('Accounts')), run = 0, rows = [], putIn = 0, out = 0, nIn = 0, nOut = 0;
  var allowed = accountScope_(user);
  ownerEntries_().forEach(function (t) {
    if (!allowed(t.account_id)) return;
    var a = num_(t.amount), isIn = t.direction === 'in', d = String(t.date).slice(0, 10);
    if (to && d > to) return;
    run = round_(run + (isIn ? a : -a));
    if (from && d < from) return;
    if (isIn) { putIn += a; nIn++; } else { out += a; nOut++; }
    rows.push({ id: t.id, date: d, kind: isIn ? 'in' : 'out', account: accs[t.account_id] ? accs[t.account_id].name : '', note: String(t.note || '').replace(/^(Deposit|Withdrawal)( — )?/, ''), amount: a, invested: run, user: t.user });
  });
  var res = { from: from, to: to, put_in: round_(putIn), taken_out: round_(out), count_in: nIn, count_out: nOut, net: round_(putIn - out), invested: run, rows: rows.reverse() };
  if (can_(user, 'cost') && can_(user, 'reports')) res.profit = profitSummary_(from, to).net;
  return res;
}
function accountLedger_(p, user) {
  requireAccountScope_(p.account_id, user);
  var acc = all_('Accounts').filter(function (a) { return a.id === p.account_id; })[0]; if (!acc) fail_('Account not found');
  var rows = all_('AccountTxns').filter(function (t) { return t.account_id === acc.id && !t.voided; });
  if (p.from && p.to && p.from > p.to) fail_('From date must not be after To date');
  var run = num_(acc.opening_balance), opening = run, closing = run, out = [];
  rows.sort(function (a, b) { return String(a.date).localeCompare(String(b.date)) || a._row - b._row; }).forEach(function (t) {
    run = round_(run + (t.direction === 'in' ? num_(t.amount) : -num_(t.amount)));
    if (p.from && t.date < p.from) opening = run;
    if (!p.to || t.date <= p.to) closing = run;
    if (inRange_(t.date, p.from, p.to)) out.push({ id: t.id, date: t.date, direction: t.direction, in: t.direction === 'in' ? t.amount : 0, out: t.direction === 'out' ? t.amount : 0, balance: round_(run), ref_type: t.ref_type, note: t.note, user: t.user });
  });
  return { account: acc.name, opening: round_(opening), closing: round_(closing), current_balance: round_(run), rows: out };
}

/* ============================================================================
 *  9. USERS & SETTINGS
 * ========================================================================== */
function usersList_() { var ub = userBranches_(); return all_('Users').map(function (u) { var o = pubUser_(u); o.branch_id = ub[u.id] || ''; o.perms = permsForUser_(u); o.perms_custom = u.role !== 'admin' && !!userPermsSaved_(u.id); return o; }); }
/* ---- The most active users a shop may have: set by the server owner in the admin panel (never by the shop).
 * Disabled users do not count; lowering the limit removes nobody, it only stops adding or switching users on. */
function userLimit_() { try { return typeof security !== 'undefined' && security.userLimit ? security.userLimit() : null; } catch (e) { return null; } }
function activeUserCount_() { return all_('Users').filter(function (u) { return !!u.active; }).length; }
function userLimitCheck_() {
  var max = userLimit_(); if (!max) return;
  var n = activeUserCount_();
  if (n >= max) fail_('User limit reached: your plan allows ' + max + ' active user' + (max === 1 ? '' : 's') + ' and the shop already has ' + n + '. Disable a user who no longer works here, or contact Karvio to allow more users.');
}
function userLimitInfo_() { var max = userLimit_(); return { limit: max, active: activeUserCount_() }; }
/* ---- Deleting a user who never did anything. A user with any record (a sale, purchase, payment, expense,
 * stock change, service job, approval, attendance, salary, or any action in the Activity log) is never deleted:
 * the records and the accounts must keep the person they belong to. Signing in is not a record. */
var USER_ACTIVITY_LABELS = { Sales: 'sales', SaleItems: 'sales', Purchases: 'purchases', PurchaseItems: 'purchases', SalesReturns: 'sales returns', SalesReturnItems: 'sales returns',
  PurchaseReturns: 'purchase returns', PurchaseReturnItems: 'purchase returns', Expenses: 'expenses', AccountTxns: 'account entries', CustomerLedger: 'customer ledger entries',
  SupplierLedger: 'supplier ledger entries', ItemEvents: 'stock changes', WarrantyClaims: 'warranty claims', Repairs: 'service jobs', SerialItems: 'stock items', AuditLog: 'other actions in the Activity log' };
var USER_NAME_FIELDS = { user: 1, user_name: 1, created_by: 1, technician_name: 1, cancelled_by: 1, by: 1 };
/** Settings that only hold who may do what (not anything the user did). */
function userConfigKey_(k) { return /^(uperm_|user_branches$|approval_users$|uname_hist$|hr_cfg$|role_perms$|account_branches$|recurring_expenses$|credit_limits$)/.test(k); }
function userActivity_(u) {
  var name = String(u.name || ''), id = String(u.id), parts = {}, add = function (label) { parts[label] = (parts[label] || 0) + 1; };
  Object.keys(SCHEMA).forEach(function (t) {
    if (t === 'Users' || t === 'Settings' || t === 'SmsLog' || t === 'InvoiceLinks') return;
    var rows; try { rows = all_(t); } catch (e) { return; }
    var label = USER_ACTIVITY_LABELS[t] || 'other records';
    rows.forEach(function (r) {
      if (t === 'AuditLog') { if (name && String(r.user) === name && r.action !== 'session_signout') add(label); return; }
      for (var k in r) {
        if (k === '_row' || k === 'id') continue;
        var v = r[k];
        if (v === id || (USER_NAME_FIELDS[k] && name && String(v) === name)) { add(label); return; }
      }
    });
  });
  all_('Settings').forEach(function (r) {
    var k = String(r.key || ''); if (userConfigKey_(k)) return;
    if (String(r.value || '').indexOf(id) >= 0) add(/^hr_(att|adj)_/.test(k) ? 'attendance or salary records' : /^hr_pay$|^expense_staff$/.test(k) ? 'salary payments' : 'other records');
  });
  try { approvalRows_().forEach(function (x) { if (JSON.stringify(x.o).indexOf(id) >= 0) add('approval requests'); }); } catch (e) {}
  var list = Object.keys(parts).map(function (k) { return { label: k, count: parts[k] }; }).sort(function (a, b) { return b.count - a.count; });
  return { total: sum_(list, function (x) { return x.count; }), parts: list };
}
function userTarget_(p, user) {
  if (user.role !== 'admin') fail_('Only an Administrator can delete a user');
  var u = all_('Users').filter(function (x) { return x.id === String(p.id || ''); })[0];
  if (!u) fail_('User not found');
  return u;
}
function userDeleteBlock_(u, user) {
  if (String(u.username).toLowerCase() === OWNER_USERNAME) return 'The Administrator account is the shop owner and is never deleted';
  if (u.id === user.id) return 'You cannot delete yourself';
  var line = recurringTemplates_().filter(function (t) { return t.staff_id === u.id; })[0];
  if (line) return u.name + ' has a salary line in Monthly expenses ("' + line.name + '"). Remove that line first';
  return '';
}
/** What a user has done: { can_delete, reason, total, parts }. */
function userActivityInfo_(p, user) {
  var u = userTarget_(p, user), block = userDeleteBlock_(u, user), act = userActivity_(u);
  return { id: u.id, name: u.name, username: u.username, active: !!u.active, can_delete: !block && !act.total, reason: block || (act.total ? 'has records' : ''), total: act.total, parts: act.parts };
}
function userDelete_(p, user) {
  var u = userTarget_(p, user), block = userDeleteBlock_(u, user);
  if (block) fail_(block);
  var act = userActivity_(u);
  if (act.total) fail_(u.name + ' cannot be deleted: there are records of their work (' + act.parts.map(function (x) { return x.count + ' ' + x.label; }).join(', ') + '). Turn off "Can sign in" instead');
  confirmAdmin_(user, p.password);
  remove_('Users', u.id);
  // what only said who may do what goes with the user
  setSetting_('uperm_' + u.id, '');
  var ub = userBranches_(); if (ub[u.id] !== undefined) { delete ub[u.id]; setSetting_('user_branches', JSON.stringify(ub)); }
  var ap = approvalUsers_(); if (ap[u.id]) { delete ap[u.id]; setSetting_('approval_users', JSON.stringify(ap)); }
  var cfg = jsonSetting_('hr_cfg', null); if (cfg && cfg.staff && cfg.staff[u.id]) { delete cfg.staff[u.id]; setSetting_('hr_cfg', JSON.stringify(cfg)); }
  try { var live = propJson_('karvio_sessions', {}), changed = false; Object.keys(live).forEach(function (sid) { var x = live[sid] || {}; if (x.id === u.id || x.uid === u.id || x.user_id === u.id) { delete live[sid]; changed = true; } }); if (changed) propPut_('karvio_sessions', live); } catch (e) {}
  audit_(user, 'user_delete', { name: u.name, username: u.username, role: u.role });
  return usersList_();
}
function userSave_(p, user) {
  var username = String(p.username || '').trim().toLowerCase();
  if (!username || !String(p.name || '').trim()) fail_('Name and username are required');
  if (['admin'].concat(STAFF_ROLES).indexOf(p.role) < 0) fail_('Invalid role');
  all_('Users').forEach(function (u) { if (u.id !== p.id && u.username.toLowerCase() === username) fail_('Username already taken'); });
  var target = p.id ? all_('Users').filter(function (u) { return u.id === p.id; })[0] : null;
  if (p.id && !target) fail_('User not found');
  // Only an admin can make, edit or promote admins; staff with the users permission manage staff accounts only.
  if (user.role !== 'admin') {
    if (p.role === 'admin') fail_('Only an admin can give the admin role');
    if (target && target.role === 'admin') fail_('Only an admin can change an admin account');
    if (target && target.id === user.id && p.role !== target.role) fail_('You cannot change your own role');
  }
  if (target && isOwner_(target)) {
    if (!isOwner_(user)) fail_('Only the Administrator can change the Administrator account');
    if (username !== OWNER_USERNAME) fail_('The Administrator account keeps the username "admin"');
  } else if (username === OWNER_USERNAME) fail_('The username "admin" is reserved for the Administrator account');
  var shown = String(p.name).trim(); shown = shown.charAt(0).toUpperCase() + shown.slice(1); // names start with a capital letter
  var row = { name: shown, username: username, role: p.role, active: p.active === undefined ? true : (p.active === true || p.active === 'true'), phone: String(p.phone || '').trim() };
  // The server owner's limit on active users (admin panel): a new active user, or switching a user back on, needs room.
  if (row.active && (!target || !target.active)) userLimitCheck_();
  // A technician gets repair jobs by SMS, so the number is needed.
  if (row.role === 'technician' && phoneKey_(row.phone).length < 10) fail_('Enter the technician\'s mobile number (it gets the repair job SMS)');
  // working hours (staff only; admins are never limited)
  var lim = p.access_limit === true || p.access_limit === 'true';
  if (lim && row.role !== 'admin') {
    var from = String(p.access_from || '').trim(), to = String(p.access_to || '').trim();
    if (isNaN(hmMin_(from)) || isNaN(hmMin_(to)) || hmMin_(from) >= 1440 || hmMin_(to) >= 1440) fail_('Enter the working hours (start and end time)');
    if (hmMin_(from) === hmMin_(to)) fail_('Start and end time cannot be the same');
    var days = (Array.isArray(p.access_days) ? p.access_days : String(p.access_days || '').split(',')).map(function (x) { return String(x).trim().toLowerCase(); });
    days = WEEK_BD_.filter(function (d) { return days.indexOf(d) >= 0; });
    if (!days.length) fail_('Choose at least one working day');
    row.access_limit = true; row.access_from = from.length === 4 ? '0' + from : from; row.access_to = to.length === 4 ? '0' + to : to; row.access_days = days.join(',');
  } else { row.access_limit = false; row.access_from = ''; row.access_to = ''; row.access_days = ''; }
  // Branch (admins only, when branches are on): the same setting as Settings → Branches, so both places agree.
  var setBranch = p.branch_id !== undefined && user.role === 'admin' && branchesOn_(), bid = String(p.branch_id || '');
  if (setBranch && bid && !branchActive_(bid) && !(p.id && userBranches_()[p.id] === bid)) fail_('Choose an open branch');
  // Approvals (admins only): which of this person's work waits for an admin (Users & Roles).
  var setApprovals = p.approvals !== undefined && user.role === 'admin';
  // This person's own permissions (admins only): a list, or null to follow the role again.
  var setPerms = p.perms !== undefined && user.role === 'admin', perms = null;
  if (setPerms && p.perms !== null) {
    if (!Array.isArray(p.perms)) fail_('Choose the permissions');
    perms = p.perms.map(String).filter(function (k, i, a) { return PERMS[k] && a.indexOf(k) === i; });
  }
  var keepBranch = function (u) {
    if (setApprovals) u.approvals = approvalKindsSet_(u.id, row.role === 'admin' ? [] : p.approvals);
    if (setPerms) {
      setSetting_('uperm_' + u.id, row.role === 'admin' || perms === null ? '' : JSON.stringify({ perms: perms, known: Object.keys(PERMS) }));
      u.perms = permsForUser_(Object.assign({}, u, { role: row.role })); u.perms_custom = row.role !== 'admin' && perms !== null;
    }
    if (!setBranch) return u;
    var ub = userBranches_(); if (bid) ub[u.id] = bid; else delete ub[u.id];
    setSetting_('user_branches', JSON.stringify(ub)); u.branch_id = bid; return u;
  };
  if (p.id) {
    if (p.id === user.id && !row.active) fail_('You cannot disable your own account');
    if (p.id === user.id && user.role === 'admin' && row.role !== 'admin') fail_('You cannot demote your own account');
    if (p.password) { requirePassword_(p.password); row.salt = uid_(); row.password_hash = pwHash_(row.salt, p.password); }
    var oldName = (all_('Users').filter(function (x) { return x.id === p.id; })[0] || {}).name; // read before update_ changes the row
    var saved = update_('Users', p.id, row);
    if (oldName !== undefined && row.name !== oldName) { shiftRenamed_(p.id, row.name); userNameHistoryAdd_(p.id, oldName); }
    return keepBranch(pubUser_(saved));
  }
  requirePassword_(p.password);
  row.salt = uid_(); row.password_hash = pwHash_(row.salt, p.password); row.created_at = now_();
  return keepBranch(pubUser_(insert_('Users', row)));
}
function rolePermsSave_(p, user) {
  if (user.role !== 'admin') fail_('Only an admin can change what each role may do');
  var cfg = {};
  STAFF_ROLES.forEach(function (r) { cfg[r] = (Array.isArray(p[r]) ? p[r] : (DEFAULT_ROLE_PERMS[r] || [])).filter(function (x) { return PERMS[x]; }); });
  cfg.known = Object.keys(PERMS);
  setSetting_('role_perms', JSON.stringify(cfg));
  return cfg;
}

/* ---- Full database reset: Administrator account only. A copy of the whole spreadsheet is made first;
 *      if the copy cannot be made, nothing is deleted. ---- */
var RESET_WORD = 'RESET';
/** A safety copy of the whole database before a restore or reset. The server version replaces this with a
 *  private snapshot (engine overrides); without one there is no copy. Throws if the copy cannot be made. */
function driveCopy_(ss, name) { return null; }
function blankRows_(h, w) { var out = []; for (var i = 0; i < h; i++) out.push(Array(w).fill('')); return out; }
/** Full-table operations (restore, reset): the server runs each request as one database transaction,
 *  so they need no extra snapshot of their own. */
function withMaintenance_(fn) { return fn(); }
function restoreTables_(tables) {
  var ss = ss_();
  tables.forEach(function (t) {
    if (!SCHEMA[t.name] && t.name !== RECEIPT_SHEET) fail_('Recovery required: unknown snapshot table');
    var sh = ss.getSheetByName(t.name) || ss.insertSheet(t.name);
    var height = Math.max(sh.getLastRow(), t.values.length);
    ensureRows_(sh, height);
    for (var i = 0; i < height; i += 5000) {
      var rows = blankRows_(Math.min(5000, height - i), t.width);
      rows.forEach(function (row, n) { if (i + n < t.values.length) rows[n] = t.values[i + n].map(restoreCell_); });
      sh.getRange(i + 1, 1, rows.length, t.width).setValues(rows);
    }
  });
  flush_();
}
/** Empty every business table (headers stay) and the private transaction journal / request receipts. */
function wipeAll_(ss) {
  Object.keys(SCHEMA).forEach(function (name) {
    var sh = sheet_(name), last = sh.getLastRow(), w = cols_(name).length;
    if (last > 1) sh.getRange(2, 1, last - 1, w).setValues(blankRows_(last - 1, w));
  });
  [[JOURNAL_SHEET, 1], [RECEIPT_SHEET, 3], [QUOTE_SHEET, 3]].forEach(function (x) {
    if (_maintenance && x[0] === JOURNAL_SHEET) return;
    var sh = ss.getSheetByName(x[0]), last = sh ? sh.getLastRow() : 0;
    if (last) sh.getRange(1, 1, last, x[1]).setValues(blankRows_(last, x[1]));
  });
  flush_();
  _mem = { __ss: ss };
}

/* ---- Full database backup (export) and restore (import): Administrator account only ----
 * The file holds every business table (not the private journal / receipts) and a checksum,
 * so a damaged or hand-edited file is refused before anything is changed. */
var BACKUP_FORMAT = 'Karvio database backup', BACKUP_VERSION = 1, RESTORE_WORD = 'RESTORE';
function backupDigest_(tables) { return hash_('karvio-backup-v1', JSON.stringify(tables)); }
function tableRows_(name) {
  if (name === 'Settings') {
    var last = dataLastRow_('Settings');
    return last > 1 ? dataValues_('Settings', 2, last - 1, 2).filter(function (r) { return r[0] !== '' && r[0] !== null; })
      .map(function (r) { return [String(r[0]), r[1] === null || r[1] === undefined ? '' : String(r[1])]; }) : [];
  }
  var cs = cols_(name);
  return all_(name).map(function (o) { return cs.map(function (c) { return ser_(o[c.k], c.t); }); });
}
function databaseInfo_(p, user) {
  if (!isOwner_(user)) fail_('Only the Administrator account can see this');
  var tables = Object.keys(SCHEMA).map(function (name) { return { name: name, rows: name === 'Settings' ? tableRows_(name).length : all_(name).length }; });
  tables.push({ name: 'SavedQuotes', rows: savedQuoteRows_().rows.length });
  tables.push({ name: 'OnlineOrders', rows: orderRows_().rows.length });
  tables.push({ name: 'Approvals', rows: approvalRows_().rows.length });
  if (branchesOn_() || branchRows_().rows.length) tables.push({ name: 'BranchRows', rows: branchRows_().rows.length });
  return {
    tables: tables, total: sum_(tables, function (t) { return t.rows; }),
    last_backup: getSetting_('last_backup_at', ''), last_restore: getSetting_('last_restore_at', '')
  };
}
function databaseExport_(p, user) {
  if (!isOwner_(user)) fail_('Only the Administrator account can back up the database');
  var tables = {}, counts = {};
  Object.keys(SCHEMA).forEach(function (name) {
    var rows = tableRows_(name);
    tables[name] = { columns: name === 'Settings' ? ['key', 'value'] : cols_(name).map(function (c) { return c.k; }), rows: rows };
    counts[name] = rows.length;
  });
  var created = now_();
  var out = { format: BACKUP_FORMAT, version: BACKUP_VERSION, app_version: APP_VERSION, created_at: created,
    shop_name: getSetting_('shop_name', ''), created_by: user.name, counts: counts, tables: tables, checksum: backupDigest_(tables) };
  // Saved quotations live in a private sheet; they travel beside the tables with their own checksum,
  // so an older Karvio still restores this file (it ignores the extra field).
  var quotes = backupQuoteRows_();
  out.saved_quotes = quotes; out.quotes_checksum = quotesDigest_(quotes); counts.SavedQuotes = quotes.length;
  var orders = backupJsonRows_(orderRows_());
  out.online_orders = orders; out.orders_checksum = hash_('karvio-orders-v1', JSON.stringify(orders)); counts.OnlineOrders = orders.length;
  // Approval requests (waiting, approved and rejected) travel the same way.
  var approvals = backupApprovalRows_();
  out.approvals = approvals; out.approvals_checksum = hash_('karvio-approvals-v1', JSON.stringify(approvals)); counts.Approvals = approvals.length;
  var brows = branchRows_().rows.map(function (r) { return [r.key, r.num, r.text]; });
  out.branch_rows = brows; out.branch_checksum = hash_('karvio-branches-v1', JSON.stringify(brows)); counts.BranchRows = brows.length;
  setSetting_('last_backup_at', created); // straight to the sheet: this route is not journaled
  audit_(user, 'database_backup', { rows: sum_(Object.keys(counts), function (k) { return counts[k]; }) });
  flush_();
  return out;
}
/** Approval requests as [id, last change (ms), request JSON] rows, read straight from the sheet (none when it was never made). */
function backupApprovalRows_() {
  var sh = ss_().getSheetByName(APPROVAL_SHEET), last = sh ? sh.getLastRow() : 0, rows = [];
  if (last) sh.getRange(1, 1, last, 3).getValues().forEach(function (r) { if (r[0]) rows.push([String(r[0]), num_(r[1]), String(r[2] === null || r[2] === undefined ? '' : r[2])]); });
  return rows;
}
/** Replace every approval request (an empty list clears them). The sheet is made only when there is something to write. */
function writeApprovalRows_(rows) {
  if (rows.length || ss_().getSheetByName(APPROVAL_SHEET)) writeJsonRows_(APPROVAL_SHEET, rows);
  delete _mem.__approvalRows;
}
function quotesDigest_(rows) { return hash_('karvio-quotes-v1', JSON.stringify(rows)); }
/** Saved quotations as [id, last change (ms), quotation JSON] rows, oldest sheet row first. */
function backupQuoteRows_() { return backupJsonRows_(savedQuoteRows_()); }
function backupJsonRows_(all) {
  return all.rows.map(function (r) { return [r.id, num_(r.cells[1]), String(r.cells[2] === null || r.cells[2] === undefined ? '' : r.cells[2])]; });
}
/** The [id, ms, JSON] rows of a backup section, checked; null when the backup does not have the section. */
function checkBackupJsonRows_(rows, checksum, salt, what) {
  if (rows === undefined) return null;
  if (!Array.isArray(rows) || hash_(salt, JSON.stringify(rows)) !== checksum) fail_('The ' + what + ' in the backup are damaged or were edited — nothing was restored');
  var seen = {};
  rows.forEach(function (r) {
    if (!Array.isArray(r) || r.length !== 3 || typeof r[0] !== 'string' || !r[0] || typeof r[1] !== 'number' || typeof r[2] !== 'string') fail_('One of the ' + what + ' in the backup is damaged');
    try { JSON.parse(r[2]); } catch (e) { fail_('One of the ' + what + ' in the backup is damaged'); }
    if (seen[r[0]]) fail_('Duplicate in the ' + what + ' of the backup: ' + r[0]);
    seen[r[0]] = 1;
  });
  return rows;
}
function checkBackupBranchRows_(b) {
  if (b.branch_rows === undefined) return null;
  if (!Array.isArray(b.branch_rows) || hash_('karvio-branches-v1', JSON.stringify(b.branch_rows)) !== b.branch_checksum) fail_('The branch data in the backup is damaged or was edited — nothing was restored');
  var seen = {};
  b.branch_rows.forEach(function (r) {
    if (!Array.isArray(r) || r.length !== 3 || typeof r[0] !== 'string' || !/^[sndt]\|/.test(r[0]) || typeof r[1] !== 'number' || !isFinite(r[1]) || typeof r[2] !== 'string') fail_('The branch data in the backup is damaged');
    if (seen[r[0]]) fail_('The branch data in the backup is damaged'); seen[r[0]] = 1;
  });
  return b.branch_rows;
}
function writeJsonRows_(sheet, rows) {
  var sh = privateSheet_(sheet), last = sh.getLastRow();
  if (last) sh.getRange(1, 1, last, 3).setValues(blankRows_(last, 3));
  if (rows.length) sh.getRange(1, 1, rows.length, 3).setValues(rows.map(function (r) { return [r[0], r[1], r[2]]; }));
}
/** The saved quotations of a backup, checked; null when the backup was made before quotations were backed up. */
function checkBackupQuotes_(b) {
  if (b.saved_quotes === undefined) return null;
  if (!Array.isArray(b.saved_quotes) || quotesDigest_(b.saved_quotes) !== b.quotes_checksum) fail_('The saved quotations in the backup are damaged or were edited — nothing was restored');
  var seen = {};
  b.saved_quotes.forEach(function (r) {
    if (!Array.isArray(r) || r.length !== 3 || typeof r[0] !== 'string' || !r[0] || typeof r[1] !== 'number' || typeof r[2] !== 'string') fail_('A saved quotation in the backup is damaged');
    try { JSON.parse(r[2]); } catch (e) { fail_('A saved quotation in the backup is damaged'); }
    if (seen[r[0]]) fail_('Duplicate saved quotation in the backup: ' + r[0]);
    seen[r[0]] = 1;
  });
  return b.saved_quotes;
}
/** Replace every saved quotation with the backup's list. */
function writeBackupQuotes_(rows) {
  var sh = privateSheet_(SAVED_QUOTE_SHEET), last = sh.getLastRow();
  if (last) sh.getRange(1, 1, last, 3).setValues(blankRows_(last, 3));
  if (rows.length) sh.getRange(1, 1, rows.length, 3).setValues(rows.map(function (r) { return [r[0], r[1], r[2]]; }));
}
/** Checks a backup completely and returns the rows to write. Throws (changing nothing) on any problem. */
function checkBackup_(b) {
  if (!b || typeof b !== 'object' || b.format !== BACKUP_FORMAT) fail_('This is not a Karvio database backup file');
  if (b.version !== BACKUP_VERSION) fail_('This backup was made by a newer Karvio. Update Karvio first');
  if (!b.tables || typeof b.tables !== 'object' || Array.isArray(b.tables)) fail_('The backup file has no tables');
  if (backupDigest_(b.tables) !== b.checksum) fail_('The backup file is damaged or was edited — nothing was restored');
  var plan = {};
  Object.keys(b.tables).forEach(function (name) { if (!SCHEMA.hasOwnProperty(name)) fail_('Unknown table in the backup: ' + name); });
  Object.keys(SCHEMA).forEach(function (name) {
    var t = b.tables[name];
    if (!t) { if (name === 'Users' || name === 'Settings') fail_('The backup has no ' + name + ' table'); plan[name] = []; return; }
    var want = name === 'Settings' ? ['key', 'value'] : cols_(name).map(function (c) { return c.k; });
    if (!Array.isArray(t.columns) || !t.columns.length || t.columns.length > want.length) fail_('The ' + name + ' table in the backup does not match this Karvio');
    t.columns.forEach(function (c, i) { if (c !== want[i]) fail_('The ' + name + ' table in the backup does not match this Karvio (' + c + ')'); });
    if (!Array.isArray(t.rows)) fail_('The ' + name + ' table in the backup is damaged');
    var seen = {};
    plan[name] = t.rows.map(function (r) {
      if (!Array.isArray(r) || r.length !== t.columns.length) fail_('A row in ' + name + ' is damaged');
      r.forEach(function (v) { if (v !== null && ['string', 'number', 'boolean'].indexOf(typeof v) < 0) fail_('A row in ' + name + ' is damaged'); });
      var id = String(r[0] === null ? '' : r[0]);
      if (!id) fail_('A row in ' + name + ' has no ID');
      if (seen[id]) fail_('Duplicate ID in ' + name + ': ' + id);
      seen[id] = 1;
      var full = r.map(function (v) { return v === null ? '' : v; });
      while (full.length < want.length) full.push('');
      return full;
    });
  });
  var uc = cols_('Users').map(function (c) { return c.k; }), iu = uc.indexOf('username'), ir = uc.indexOf('role'), ia = uc.indexOf('active');
  var owner = plan.Users.some(function (r) { return String(r[iu]).toLowerCase() === OWNER_USERNAME && r[ir] === 'admin' && (r[ia] === true || r[ia] === 'TRUE' || r[ia] === 'true'); });
  if (!owner) fail_('The backup has no active Administrator account (username admin) — nothing was restored');
  return plan;
}
function databaseRestore_(p, user) {
  _branch = ''; // restored rows bring their own branch data; nothing here is a new stock movement
  if (!isOwner_(user)) fail_('Only the Administrator account can restore the database');
  if (!pwCheck_(user, p.password)) fail_('Incorrect password — nothing was restored');
  if (String(p.confirm || '').trim() !== RESTORE_WORD) fail_('Type RESTORE to confirm — nothing was restored');
  var b; try { b = JSON.parse(String(p.backup_text || '')); } catch (e) { fail_('This is not a Karvio database backup file'); }
  var plan = checkBackup_(b), quotes = checkBackupQuotes_(b), orders = checkBackupJsonRows_(b.online_orders, b.orders_checksum, 'karvio-orders-v1', 'online orders'), branchRows = checkBackupBranchRows_(b);
  var approvals = checkBackupJsonRows_(b.approvals, b.approvals_checksum, 'karvio-approvals-v1', 'approval requests');
  var ss = ss_(), stamp = now_().replace('T', ' ');
  var safety = driveCopy_(ss, 'Karvio backup before restore ' + stamp);
  return withMaintenance_(function () {
  wipeAll_(ss);
  Object.keys(plan).forEach(function (name) {
    var rows = plan[name], sh = sheet_(name);
    for (var i = 0; i < rows.length; i += 5000) {
      var part = rows.slice(i, i + 5000);
      ensureRows_(sh, 1 + i + part.length);
      sh.getRange(2 + i, 1, part.length, part[0].length).setValues(part);
    }
  });
  if (quotes) writeBackupQuotes_(quotes); // a backup made before quotations were backed up keeps today's list
  if (orders) writeJsonRows_(ORDER_SHEET, orders); // the same for online orders
  if (branchRows) { writeJsonRows_(BRANCH_SHEET, branchRows); delete _mem.__branchRows; }
  // Approval requests come back with the backup. A backup made before they were backed up has none: today's requests
  // are cleared, because they were made against data that is no longer there.
  writeApprovalRows_(approvals || []);
  flush_();
  _mem = { __ss: ss };
  setupDatabase(); // only fills what is missing (settings added after this backup was made)
  _mem = { __ss: ss };
  var restoredAt = now_();
  setSetting_('last_restore_at', restoredAt);
  audit_(user, 'database_restore', { from: b.created_at, shop: b.shop_name, safety_copy: safety ? safety.name : '' });
  flush_();
  var me = all_('Users').filter(function (u) { return u.id === user.id; })[0];
  var stillSignedIn = !!me && me.active && me.salt === user.salt && me.password_hash === user.password_hash && isOwner_(me);
  var counts = {}; Object.keys(plan).forEach(function (k) { counts[k] = plan[k].length; });
  if (quotes) counts.SavedQuotes = quotes.length;
  if (orders) counts.OnlineOrders = orders.length;
  if (branchRows) counts.BranchRows = branchRows.length;
  counts.Approvals = approvals ? approvals.length : 0;
  return { safety: safety, backup_created_at: b.created_at, shop_name: b.shop_name, counts: counts, signed_out: !stillSignedIn, restored_at: restoredAt };
  });
}
function databaseReset_(p, user) {
  if (!isOwner_(user)) fail_('Only the Administrator account can reset the database');
  if (_branch && _branch !== branchDefault_()) fail_('Switch to the Main Branch before resetting the database');
  _branch = '';
  if (!pwCheck_(user, p.password)) fail_('Incorrect password — nothing was reset');
  if (String(p.confirm || '').trim() !== RESET_WORD) fail_('Type RESET to confirm — nothing was reset');
  var keepUsers = p.keep_users === true, keepSettings = p.keep_settings === true;
  var ss = ss_(), stamp = now_().replace('T', ' ');

  var backup = driveCopy_(ss, 'Karvio backup before reset ' + stamp);
  return withMaintenance_(function () {

  // What stays: this Administrator account (same password), and on request the other users / the shop settings.
  var users = all_('Users').filter(function (u) { return u.id === user.id || keepUsers; })
    .map(function (u) { var o = {}; cols_('Users').forEach(function (c) { o[c.k] = u[c.k]; }); return o; });
  var sm = settingsMap_();
  var settings = keepSettings ? Object.keys(sm).filter(function (k) {
    // Attendance, salary payments, VAT marks and warranty SMS records belong to the old data (hr_cfg, the rules, stays).
    return k.indexOf('seq_') !== 0 && !/^(campaign_job_|campaign_next$|hr_att_|hr_adj_|hr_pay$|svat_|wsms_|imei2_|imei_products$|bb_)/.test(k) && ['branches', 'user_branches', 'account_branches', 'open_shifts', 'day_close_locks', 'books_locked_until'].indexOf(k) < 0;
  }).map(function (k) { return [k, sm[k]]; }) : [];

  wipeAll_(ss);
  writeJsonRows_(BRANCH_SHEET, []); delete _mem.__branchRows; // stock per branch means nothing once the stock is gone
  // Saved quotations, online orders and approval requests belong to the old data: a fresh start has none.
  writeJsonRows_(SAVED_QUOTE_SHEET, []); writeJsonRows_(ORDER_SHEET, []); writeApprovalRows_([]);

  insertMany_('Users', users);
  if (settings.length) writeRows_('Settings', 2, 1, settings);
  _mem = { __ss: ss };
  setupDatabase(); // default settings, Cash account, warranty periods, units and categories, as on day one
  _mem = { __ss: ss };
  audit_(user, 'database_reset', { backup: backup ? backup.name : '', kept_users: keepUsers, kept_settings: keepSettings });
  flush_();
  return { backup: backup, users: users.length, kept_settings: keepSettings };
  });
}

var SECRET_KEYS = ['sms_api_key', 'courier_steadfast_key', 'courier_steadfast_secret', 'courier_pathao_client_id', 'courier_pathao_client_secret', 'courier_pathao_username', 'courier_pathao_password', 'courier_redx_token'];
function settingsGet_(p, user) {
  var m = Object.assign({}, settingsMap_());
  Object.keys(m).forEach(function (k) { if (k.indexOf('campaign_') === 0 || k.indexOf('seq_') === 0 || k.indexOf('notes_') === 0 || k.indexOf('po_') === 0 || k.indexOf('uperm_') === 0 || k.indexOf('hr_') === 0 || k.indexOf('svat_') === 0 || k.indexOf('wsms_') === 0 || k.indexOf('imei2_') === 0 || k.indexOf('bb_') === 0 || k === 'uname_hist' || k === 'commission_rules' || k === 'open_shifts') delete m[k]; });
  if (!can_(user, 'settings')) SECRET_KEYS.concat(['sms_url', 'sms_body', 'sms_sender_id', 'sms_headers']).forEach(function (k) { delete m[k]; });
  // Each user's own Dashboard choice reaches only that user, as dashboard_mine.
  Object.keys(m).forEach(function (k) { if (k.indexOf('dash_mine_') === 0) { if (user && k === 'dash_mine_' + user.id) m.dashboard_mine = m[k]; delete m[k]; } });
  // Each user's own ★ menu favorites reach only that user, as nav_favorites.
  Object.keys(m).forEach(function (k) { if (k.indexOf('nav_fav_') === 0) { if (user && k === 'nav_fav_' + user.id) m.nav_favorites = m[k]; delete m[k]; } });
  return m;
}
/** Dashboard → Customize: the cards this user hides for themselves (on top of what the admin hides for everyone). */
function dashboardMine_(p, user) {
  var list = Array.isArray(p.hidden) ? p.hidden : null; if (!list) fail_('Choose the cards to hide');
  var seen = {}; list = list.map(function (k) { return String(k || ''); }).filter(function (k) { if (!/^[a-z_]{1,40}$/.test(k) || seen[k]) return false; seen[k] = true; return true; }).slice(0, 80);
  setSetting_('dash_mine_' + user.id, JSON.stringify(list));
  return { hidden: list };
}
/** Menu ★ Favorites: the pages this user pinned to the top of their menu (their own, on every device). */
function navFavorites_(p, user) {
  var list = Array.isArray(p.pages) ? p.pages : null; if (!list) fail_('Choose the pages to pin');
  var seen = {}; list = list.map(function (k) { return String(k || ''); }).filter(function (k) { if (!/^\/[a-z0-9\-\/]{1,60}$/.test(k) || seen[k]) return false; seen[k] = true; return true; }).slice(0, 12);
  setSetting_('nav_fav_' + user.id, JSON.stringify(list));
  return { pages: list };
}
/** Expense categories live in the Expenses module (staff with the expenses permission manage them). */
function expenseCategoryUsage_() {
  var used = {};
  all_('Expenses').forEach(function(e) { var key = nameKey_(e.category); if (key) used[key] = (used[key] || 0) + 1; });
  return used;
}
function checkedExpenseCategories_(values) {
  if (!Array.isArray(values)) fail_('Expense categories must be a list');
  var seen = {}, list = values.map(function(c) { return String(c || '').trim().replace(/\s+/g, ' '); }).filter(function(c) {
    var key = nameKey_(c); if (!key || seen[key]) return false; seen[key] = true; return true;
  });
  if (!list.length || list.length > 200) fail_('Keep between 1 and 200 expense categories');
  var old = []; try { old = JSON.parse(getSetting_('expense_categories','[]')); } catch(e) {}
  var used = expenseCategoryUsage_();
  old.forEach(function(c) { if (used[nameKey_(c)] && !seen[nameKey_(c)]) fail_('Expense category "' + c + '" has history and cannot be deleted or renamed, including after cancellation'); });
  return list;
}
function expenseCategoriesSave_(p, user) {
  var list = checkedExpenseCategories_(p.categories);
  setSetting_('expense_categories', JSON.stringify(list));
  audit_(user, 'expense_categories', { count: list.length });
  return list;
}
function settingsSave_(p, user) {
  var allowed = ['shop_name', 'shop_phone', 'shop_tel', 'shop_email', 'shop_web', 'shop_social', 'shop_address', 'shop_footer', 'currency', 'invoice_prefix', 'receipt_width', 'low_stock_default', 'expense_categories',
    'sms_enabled', 'sms_method', 'sms_url', 'sms_body', 'sms_body_type', 'sms_api_key', 'sms_sender_id', 'sms_number_format', 'sms_template', 'sms_repair_template', 'sms_technician_template', 'sms_quote_template', 'sms_due_template', 'sms_headers', 'sms_service_tech_template', 'sms_service_customer_template', 'sms_service_done_template', 'sms_service_done_numbers',
    'dashboard_hidden', 'invoice_template', 'invoice_paper', 'invoice_custom_width', 'invoice_custom_height', 'invoice_note',
    'sms_invoice_link', 'invoice_link_base', 'books_locked_until', 'shop_logo', 'invoice_qr', 'daily_summary_enabled', 'daily_summary_phones', 'daily_summary_hour', 'day_close_lock', 'whatsapp_template', 'shift_mode', 'shift_required',
    'courier_steadfast_key', 'courier_steadfast_secret', 'courier_pathao_client_id', 'courier_pathao_client_secret', 'courier_pathao_username', 'courier_pathao_password', 'courier_pathao_store_id', 'courier_pathao_sandbox', 'courier_redx_token', 'courier_redx_sandbox',
    'sms_on_sale', 'sms_on_due_reminder', 'sms_on_quote', 'sms_on_repair_done', 'sms_on_repair_tech', 'sms_on_service_tech', 'sms_on_service_customer', 'sms_on_service_done', 'sms_due_template',
    'invoice_link_days', 'quote_link_days', 'sms_repair_done_numbers', 'sms_on_approval', 'sms_approval_template', 'sms_approval_numbers',
    'vat_enabled', 'vat_rate', 'vat_label', 'vat_bin', 'vat_mode', 'pos_sms_default', 'invoice_stamp', 'invoice_stamp_mm', 'sms_on_warranty', 'sms_warranty_days', 'sms_warranty_min', 'sms_warranty_template', 'imei_on'];
  var vals = Object.assign({}, p.values || {});
  Object.keys(COURIERS).forEach(function (key) {
    var field = 'courier_rates_' + key;
    if (vals[field] === undefined) return;
    if (user.role !== 'admin') fail_('Only an admin can edit courier rates');
    vals[field] = validateCourierRates_(vals[field]);
    allowed.push(field);
  });
  if (vals.pos_sms_default !== undefined) vals.pos_sms_default = String(vals.pos_sms_default) === 'true' ? 'true' : 'false';
  if (vals.imei_on !== undefined) {
    // Shop type: only the admin turns the mobile-phone (IMEI) boxes on or off.
    if (user.role !== 'admin') fail_('Only an admin can change the shop type');
    vals.imei_on = vals.imei_on === true || vals.imei_on === 'true' ? 'true' : '';
  }
  // Company stamp / seal printed above the signature line (a picture, like the logo)
  if (vals.invoice_stamp !== undefined) {
    var stamp = String(vals.invoice_stamp || '');
    if (stamp && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+\/=]+$/.test(stamp)) fail_('The stamp must be a PNG, JPEG or WebP picture');
    if (stamp.length > 260000) fail_('The stamp picture is too large; use a smaller picture (under about 190 KB)');
  }
  if (vals.invoice_stamp_mm !== undefined && vals.invoice_stamp_mm !== '') {
    var mm = Number(vals.invoice_stamp_mm);
    if (!(mm >= 20 && mm <= 45)) fail_('Stamp size must be between 20 and 45 mm');
    vals.invoice_stamp_mm = String(Math.round(mm));
  }
  if (vals.shop_logo !== undefined) {
    var logo = String(vals.shop_logo || '');
    // A small picture only (the app shrinks it before upload): it travels with every invoice and the sign-in screen.
    if (logo && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+\/=]+$/.test(logo)) fail_('The logo must be a PNG, JPEG or WebP picture');
    if (logo.length > 200000) fail_('The logo is too large; use a smaller picture (under about 150 KB)');
    vals.shop_logo = logo;
  }
  // Link validity (Settings → Invoice): 1 to 3650 days, or "life" = the link never expires.
  ['invoice_link_days', 'quote_link_days'].forEach(function (k) {
    if (vals[k] === undefined) return;
    var v = String(vals[k] || '').trim().toLowerCase();
    if (v === 'life' || v === 'lifetime' || v === '0') { vals[k] = 'life'; return; }
    if (v === '') { vals[k] = ''; return; } // never set = the default (15 / 3 days)
    var n = Number(v);
    if (!(n >= 1 && n <= 3650) || Math.round(n) !== n) fail_((k === 'invoice_link_days' ? 'Invoice' : 'Quotation') + ' link validity: enter 1 to 3650 days, or choose Lifetime');
    vals[k] = String(n);
  });
  if (vals.invoice_qr !== undefined) vals.invoice_qr = String(vals.invoice_qr) === 'false' ? 'false' : 'true';
  // VAT (Settings → Invoice): prices include VAT; the invoice shows the VAT part and the BIN.
  if (vals.vat_enabled !== undefined) vals.vat_enabled = String(vals.vat_enabled) === 'true' ? 'true' : 'false';
  if (vals.vat_mode !== undefined) vals.vat_mode = vals.vat_mode === 'choose' ? 'choose' : 'always';
  if (vals.vat_rate !== undefined) {
    var vr = String(vals.vat_rate || '').trim();
    if (vr !== '') { var vn = Number(vr); if (!(vn > 0 && vn <= 100)) fail_('VAT rate: enter a percent between 0 and 100'); vals.vat_rate = String(Math.round(vn * 100) / 100); }
    else vals.vat_rate = '';
  }
  if (vals.vat_label !== undefined) { vals.vat_label = String(vals.vat_label || '').trim(); if (vals.vat_label.length > 20) fail_('The VAT label is too long (keep it under 20 letters)'); }
  if (vals.vat_bin !== undefined) { vals.vat_bin = String(vals.vat_bin || '').trim(); if (vals.vat_bin.length > 40) fail_('The BIN is too long'); }
  if (vals.vat_enabled === 'true' && !(Number(vals.vat_rate !== undefined ? vals.vat_rate : settingsMap_().vat_rate) > 0)) fail_('Enter the VAT rate to turn VAT on');
  if (vals.day_close_lock !== undefined) vals.day_close_lock = String(vals.day_close_lock) === 'false' ? 'false' : 'true';
  if (vals.shift_mode !== undefined) vals.shift_mode = vals.shift_mode === 'shared' ? 'shared' : 'cashier';
  if (vals.shift_required !== undefined) vals.shift_required = String(vals.shift_required) === 'true' ? 'true' : 'false';
  ['sms_on_sale', 'sms_on_due_reminder', 'sms_on_quote', 'sms_on_repair_done', 'sms_on_repair_tech', 'sms_on_service_tech', 'sms_on_service_customer', 'sms_on_service_done', 'sms_on_approval'].forEach(function (k) { if (vals[k] !== undefined) vals[k] = String(vals[k]) === 'false' ? 'false' : 'true'; });
  if (vals.sms_due_template !== undefined) { vals.sms_due_template = String(vals.sms_due_template || '').trim(); if (vals.sms_due_template.length > 480) fail_('The due reminder message is too long (keep it under 480 letters)'); }
  ['courier_pathao_sandbox', 'courier_redx_sandbox'].forEach(function (k) { if (vals[k] !== undefined) vals[k] = String(vals[k]) === 'true' ? 'true' : 'false'; });
  ['courier_steadfast_key', 'courier_steadfast_secret', 'courier_pathao_client_id', 'courier_pathao_client_secret', 'courier_pathao_username', 'courier_pathao_password', 'courier_pathao_store_id', 'courier_redx_token'].forEach(function (k) {
    if (vals[k] !== undefined) { vals[k] = String(vals[k] || '').trim(); if (vals[k].length > 2000) fail_('A courier key is too long'); }
  });
  if (vals.courier_pathao_store_id && !/^\d{1,12}$/.test(vals.courier_pathao_store_id)) fail_('The Pathao store ID is a number');
  if (vals.whatsapp_template !== undefined) { vals.whatsapp_template = String(vals.whatsapp_template || '').trim(); if (vals.whatsapp_template.length > 700) fail_('The WhatsApp message is too long (700 letters at most)'); }
  if (vals.daily_summary_enabled !== undefined) vals.daily_summary_enabled = String(vals.daily_summary_enabled) === 'true' ? 'true' : 'false';
  // Admin / manager numbers (1 to 20, separated by commas): every one of them gets the SMS.
  if (vals.daily_summary_phones !== undefined) vals.daily_summary_phones = smsPhoneList_(vals.daily_summary_phones, 'Daily summary');
  if (vals.sms_service_done_numbers !== undefined) vals.sms_service_done_numbers = smsPhoneList_(vals.sms_service_done_numbers, 'Service done');
  if (vals.sms_repair_done_numbers !== undefined) vals.sms_repair_done_numbers = smsPhoneList_(vals.sms_repair_done_numbers, 'Repair completed');
  if (vals.sms_approval_numbers !== undefined) vals.sms_approval_numbers = smsPhoneList_(vals.sms_approval_numbers, 'Approval request');
  if ((vals.sms_on_approval !== undefined || vals.sms_approval_numbers !== undefined)
      && String(vals.sms_on_approval !== undefined ? vals.sms_on_approval : getSetting_('sms_on_approval', 'true')) !== 'false'
      && !String(vals.sms_approval_numbers !== undefined ? vals.sms_approval_numbers : getSetting_('sms_approval_numbers', '')).trim()) fail_('Approval request: add at least 1 admin number (up to 20), or turn this SMS off');
  if (vals.sms_warranty_days === '') vals.sms_warranty_days = '30';
  if (vals.sms_warranty_days !== undefined) { var wd = Math.round(Number(vals.sms_warranty_days)); if (!(wd >= 1 && wd <= 60)) fail_('Warranty SMS: send 1 to 60 days before the end'); vals.sms_warranty_days = String(wd); }
  if (vals.sms_warranty_min !== undefined) { var wm = Number(vals.sms_warranty_min || 0); if (!(wm >= 0) || wm > 1e9) fail_('Warranty SMS: write the lowest price, or 0'); vals.sms_warranty_min = String(round_(wm)); }
  if (vals.sms_warranty_template !== undefined) { vals.sms_warranty_template = String(vals.sms_warranty_template || '').trim(); if (vals.sms_warranty_template.length > 480) fail_('The warranty SMS is too long (keep it under 480 letters)'); }
  if (vals.sms_on_warranty !== undefined) vals.sms_on_warranty = vals.sms_on_warranty === true || vals.sms_on_warranty === 'true' ? 'true' : 'false';
  if (vals.sms_approval_template !== undefined) { vals.sms_approval_template = String(vals.sms_approval_template || '').trim(); if (vals.sms_approval_template.length > 500) fail_('The approval SMS is too long (500 letters at most)'); }
  if ((vals.sms_on_service_done !== undefined || vals.sms_service_done_numbers !== undefined)
      && String(vals.sms_on_service_done !== undefined ? vals.sms_on_service_done : getSetting_('sms_on_service_done', 'true')) !== 'false'
      && !String(vals.sms_service_done_numbers !== undefined ? vals.sms_service_done_numbers : getSetting_('sms_service_done_numbers', '')).trim()) fail_('Service done: add at least 1 admin / manager number (up to 20), or turn this SMS off');
  if (vals.daily_summary_hour !== undefined) { var hr = Math.round(Number(vals.daily_summary_hour)); if (!(hr >= 17 && hr <= 23)) fail_('Daily summary time must be between 17:00 and 23:00'); vals.daily_summary_hour = String(hr); }
  if (vals.daily_summary_enabled === 'true' && !String(vals.daily_summary_phones !== undefined ? vals.daily_summary_phones : getSetting_('daily_summary_phones', '')).trim()) fail_('Daily summary: add the phone number that should receive it');
  if (vals.expense_categories !== undefined) {
    var cats = vals.expense_categories;
    if (typeof cats === 'string') { try { cats = JSON.parse(cats); } catch(e) { fail_('Expense categories must be a valid list'); } }
    vals.expense_categories = checkedExpenseCategories_(cats);
  }
  if (vals.books_locked_until !== undefined && String(vals.books_locked_until || '') !== lockedUntil_()) {
    if (user.role !== 'admin') fail_('Only an admin can close or reopen the books');
    var lk = String(vals.books_locked_until || '').trim().slice(0, 10);
    if (lk && !isDate_(lk)) fail_('Books closed up to: not a valid date (use YYYY-MM-DD)');
    if (lk && lk >= today_()) fail_('The books can only be closed up to yesterday');
    vals.books_locked_until = lk;
    audit_(user, 'books_lock', { from: lockedUntil_(), to: lk });
  }
  Object.keys(vals).forEach(function (k) {
    if (allowed.indexOf(k) < 0) return;
    var v = vals[k];
    if (typeof v === 'object') v = JSON.stringify(v);
    setSetting_(k, v === undefined || v === null ? '' : v);
  });
  audit_(user, 'settings_save', Object.keys(vals));
  return settingsGet_(p, user);
}

/* ============================================================================
 *  10. SMS GATEWAY
 * ========================================================================== */
function fillTpl_(tpl, vars, mode) {
  return String(tpl || '').replace(/\{(\w+)\}/g, function (m, k) {
    if (!vars.hasOwnProperty(k)) return m;
    var v = String(vars[k]);
    if (mode === 'json') return JSON.stringify(v).slice(1, -1);
    if (mode === 'raw') return v;
    return encodeURIComponent(v);
  });
}
// Campaigns use Bangladesh local time and a snapshot of the selected contacts.
// Verify both the current number and the suppression list again before dispatch.
function campaignPhone_(raw) {
  var digits = String(raw || '').replace(/[\s()+-]/g, '').replace(/^88/, '');
  return /^01[3-9]\d{8}$/.test(digits) ? digits : '';
}
function campaignState_() {
  var cfg = settingsMap_(), blocked = JSON.parse(cfg.campaign_blocked || '[]'), people = {}, jobs = [];
  all_('Customers').forEach(function (c) {
    if (!c.active) return;
    var phone = parseList_(c.phones).map(campaignPhone_).find(Boolean) || '';
    people[c.id] = { id:c.id, name:c.name, address:c.addresses, phone:phone, blocked:blocked.indexOf(phone)>=0 };
  });
  Object.keys(cfg).forEach(function(k) { if (k.indexOf('campaign_job_')===0) jobs.push(JSON.parse(cfg[k])); });
  return { people:people, jobs:jobs, blocked:blocked, shop:cfg.shop_name, ready:cfg.sms_enabled==='true' && !!cfg.sms_url,
    templates:JSON.parse(cfg.campaign_templates || '[]') };
}
function campaignLogs_() {
  var logs = {};
  all_('SmsLog').forEach(function(l) { logs[l.id] = { status:l.status, at:l.ts }; });
  return logs;
}
function campaignList_() {
  var d = campaignState_(), logs = campaignLogs_();
  d.jobs.forEach(function(j) {
    j.rows.forEach(function(r) {
      if (r.log) Object.assign(r, logs[r.log] || {status:'unknown'});
    });
  });
  d.jobs.sort(function(a,b) { return b.created.localeCompare(a.created); });
  return d;
}
function campaignTick_() {
  var d = campaignState_(), now = now_().slice(0,16), next = '', count = 0;
  d.jobs.sort(function(a,b) { return a.when.localeCompare(b.when); }).forEach(function(j) {
    var changed = false;
    j.rows.forEach(function(r) {
      if (r.status !== 'pending') return;
      if (j.when > now || count >= 10 || !d.ready) {
        if (!next || next > j.when) next = j.when;
        return;
      }
      changed = true;
      var c = d.people[r.id];
      if (d.blocked.indexOf(r.phone)>=0 || (!j.test && (!c || c.phone!==r.phone))) { r.status='skipped'; return; }
      r.log = uid_();
      r.status = 'queued';
      sendSms_(r.phone, 'Dear '+r.name+',\n'+j.body+'\n'+j.shop, null, r.log);
      count++;
    });
    if (changed) setSetting_('campaign_job_'+j.id, JSON.stringify(j));
  });
  setSetting_('campaign_next', next);
  return { queued:count };
}
function campaignSave_(p,user) {
  var d = campaignState_(), body = String(p.body || '').trim(), now = now_(), phone = campaignPhone_(p.phone);
  var job = d.jobs.find(function(j){ return j.id===p.id; });
  if (p.op==='block' || p.op==='allow') {
    if (!phone) fail_('Invalid mobile number');
    var list = d.blocked.filter(function(n){ return n!==phone; });
    if (p.op==='block') list.push(phone);
    setSetting_('campaign_blocked',JSON.stringify(list));
  } else if (p.op==='template' || p.op==='remove') {
    var name = String(p.name || '').trim();
    if (!name || name.length>80) fail_('Enter a template name');
    var templates = d.templates.filter(function(t){ return t.name!==name; });
    if (p.op==='template') {
      if (!body || body.length>1000) fail_('Enter up to 1,000 characters');
      templates.push({name:name,body:body});
    }
    setSetting_('campaign_templates',JSON.stringify(templates));
  } else if (p.op==='cancel') {
    if (!job) fail_('Campaign not found');
    job.rows.forEach(function(r){ if (r.status==='pending') r.status='cancelled'; });
    setSetting_('campaign_job_'+job.id,JSON.stringify(job));
    campaignTick_();
  } else {
    if (!d.ready) fail_('Enable the SMS gateway in Settings');
    if (p.op==='retry') {
      if (!job) fail_('Campaign not found');
      var logs = campaignLogs_(), retries = 0;
      job.rows.forEach(function(r) {
        if (!r.log || !logs[r.log] || logs[r.log].status!=='failed') return;
        r.previous = (r.previous || []).concat(r.log);
        delete r.log;
        r.status='pending';
        retries++;
      });
      if (!retries) fail_('No confirmed failures to retry');
    } else {
      if (p.op!=='send' && p.op!=='test') fail_('Unknown campaign action');
      if (!body || body.length>1000) fail_('Enter up to 1,000 characters');
      var when = now.slice(0,16), rows = [], seen = {};
      if (p.op==='test') {
        if (!phone || d.blocked.indexOf(phone)>=0) fail_('Enter a valid mobile number that has not opted out');
        rows.push({name:user.name,phone:phone,status:'pending'});
      } else {
        if (p.when) {
          if (!/^\d{4}-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d$/.test(p.when) || !isDate_(p.when.slice(0,10)) || p.when<=when) fail_('Choose a future time in Bangladesh');
          when = p.when;
        }
        (p.ids || []).forEach(function(id){
          var c=d.people[id];
          if (!c || !c.phone || c.blocked || seen[c.phone]) return;
          seen[c.phone]=true;
          rows.push({id:c.id,name:c.name,phone:c.phone,status:'pending'});
        });
        if (!rows.length || rows.some(function(r,i){return !p.phones || p.phones[i]!==r.phone;}) || rows.length!==p.phones.length) fail_('Review recipients again');
      }
      job={id:uid_(),body:body,shop:d.shop,created:now,when:when,by:user.name,test:p.op==='test',rows:rows};
    }
    setSetting_('campaign_job_'+job.id,JSON.stringify(job));
    campaignTick_();
  }
  audit_(user,'campaign_'+p.op,{id:job && job.id});
  return {ok:true};
}

function smsNumber_(phone) {
  var d = String(phone || '').replace(/\D/g, '');
  if (getSetting_('sms_number_format', 'intl') === 'intl') {
    if (d.length === 11 && d.indexOf('01') === 0) return '88' + d;
    if (d.length === 10 && d.indexOf('1') === 0) return '880' + d;
  } else if (d.indexOf('8801') === 0 && d.length === 13) return d.slice(2);
  return d;
}
function smsRequestVars_(number, message) {
  // MRAM uses Unicode for messages containing Bangla or other non-ASCII characters.
  return { api_key: getSetting_('sms_api_key'), sender_id: getSetting_('sms_sender_id'), number: number,
    message: message, sms_type: /[^\x00-\x7f]/.test(String(message)) ? 'unicode' : 'text' };
}
function sendSms_(phone, message, logMessage) {
  if (_txn) {
    var queued = { ok: false, status: 'queued', response: 'Financial changes saved; SMS delivery is not confirmed. Check SMS log before resending.' };
    _txn.sms.push({ phone: phone, message: message, logMessage: logMessage, result: queued });
    return queued;
  }
  var number = smsNumber_(phone);
  if (!number) return { ok: false, status: 'skipped', response: 'No phone number' };
  var vars = smsRequestVars_(number, message);
  var method = getSetting_('sms_method', 'GET').toUpperCase(), res, status = 'sent', text = '';
  // Extra request headers, one "Name: value" per line (e.g. "Authorization: Bearer {api_key}" for OneCodeSoft v3).
  var headers = {};
  String(getSetting_('sms_headers', '') || '').split(/\r?\n/).forEach(function (line) {
    var i = line.indexOf(':'); if (i < 1) return;
    var k = line.slice(0, i).trim(), v = fillTpl_(line.slice(i + 1).trim(), vars, 'raw');
    if (k && !/^content-type$/i.test(k)) headers[k] = v;
  });
  try {
    if (method === 'POST') {
      var type = getSetting_('sms_body_type', 'form');
      var body = fillTpl_(getSetting_('sms_body'), vars, type === 'json' ? 'json' : 'form');
      if (type === 'json') {
        // leave out optional fields that are empty (e.g. no Sender ID set)
        try { var o = JSON.parse(body); Object.keys(o).forEach(function (k) { if (o[k] === '') delete o[k]; }); body = JSON.stringify(o); } catch (e) {}
      }
      res = UrlFetchApp.fetch(fillTpl_(getSetting_('sms_url'), vars, 'url'), {
        method: 'post', contentType: type === 'json' ? 'application/json' : 'application/x-www-form-urlencoded', payload: body, headers: headers, muteHttpExceptions: true
      });
    } else {
      res = UrlFetchApp.fetch(fillTpl_(getSetting_('sms_url'), vars, 'url'), { method: 'get', headers: headers, muteHttpExceptions: true });
    }
    text = res.getContentText().slice(0, 300);
    if (res.getResponseCode() >= 400 || smsReplyFailed_(text)) status = 'failed';
  } catch (e) { status = 'unknown'; text = 'Delivery could not be confirmed. Check gateway before resending: ' + String(e.message || e); }
  // A log write failure must never turn an already committed sale into a reported failure.
  try { insert_('SmsLog', { ts: now_(), phone: number, message: logMessage || message, status: status, response: text }); } catch (logError) { return { ok: false, status: 'unknown', response: 'SMS response received but log could not be saved. Check gateway before resending.' }; }
  return { ok: status === 'sent', status: status, response: text };
}
/* ---- SMS balance: OneCodeSoft (Bulk SMS API v3) answers GET {base}/v3/balance with the same Bearer key as
 * {base}/v3/send-sms: {"status":"success","data":{"balance":…,"estimate_sms":…}}. Only that gateway is asked;
 * the key never leaves the server (the browser gets the balance only). */
function smsBalanceJob_() {
  var url = String(getSetting_('sms_url', '') || '').trim();
  if (!/\/v3\/send-sms\/?(\?.*)?$/i.test(url)) fail_('Balance can be checked for OneCodeSoft (Bulk SMS API v3) only');
  if (!getSetting_('sms_api_key')) fail_('Save the API key first');
  var vars = smsRequestVars_('', ''), headers = { Accept: 'application/json' };
  String(getSetting_('sms_headers', '') || '').split(/\r?\n/).forEach(function (line) {
    var i = line.indexOf(':'); if (i < 1) return;
    var k = line.slice(0, i).trim(), v = fillTpl_(line.slice(i + 1).trim(), vars, 'raw');
    if (k && !/^content-type$/i.test(k)) headers[k] = v;
  });
  return { url: fillTpl_(url.replace(/\/send-sms\/?(\?.*)?$/i, '/balance'), vars, 'url'), headers: headers };
}
/** The gateway's reply → { balance, estimate_sms } or a plain error. */
function smsBalanceParse_(code, text) {
  var j = null; try { j = JSON.parse(String(text || '')); } catch (e) {}
  if (code === 401 || code === 403) fail_('The SMS gateway refused the API key. Check the API key in SMS gateway settings.');
  var d = j && (j.data && typeof j.data === 'object' ? j.data : j);
  if (code >= 400 || !d || d.balance === undefined || d.balance === null || isNaN(Number(d.balance))) {
    fail_('The SMS gateway did not return a balance' + (j && j.message ? ': ' + String(j.message).slice(0, 120) : code ? ' (HTTP ' + code + ')' : ''));
  }
  return { balance: round_(Number(d.balance)), estimate_sms: d.estimate_sms === undefined || d.estimate_sms === null || isNaN(Number(d.estimate_sms)) ? null : Math.floor(Number(d.estimate_sms)), checked_at: now_() };
}
function smsBalance_() {
  var job = smsBalanceJob_(), res;
  try { res = UrlFetchApp.fetch(job.url, { method: 'get', headers: job.headers, muteHttpExceptions: true }); }
  catch (e) { fail_('Could not reach the SMS gateway: ' + String(e.message || e)); }
  return smsBalanceParse_(res.getResponseCode(), res.getContentText());
}
/**
 * Bangladeshi gateways (MRAM, BulkSMSBD and similar panels) answer HTTP 200 even when nothing was sent,
 * with an error code in the body: a bare number such as "1003", or JSON like {"response_code":1007}.
 * 202 / "SMS SUBMITTED" means accepted. Anything else is treated as sent.
 */
function smsReplyFailed_(text) {
  var t = String(text || '').trim();
  // JSON gateways (OneCodeSoft v3 and similar): {"status":"error"} or a recipient result failed / blocked / spam
  if (t.charAt(0) === '{') {
    try {
      var j = JSON.parse(t);
      if (String(j.status).toLowerCase() === 'error' || j.success === false) return true;
      var rs = (j.data && j.data.results) || j.results;
      if (Array.isArray(rs) && rs.length && rs.every(function (r) { return /^(failed|blocked|spam|error|rejected)$/i.test(String(r.status)); })) return true;
      if (String(j.status).toLowerCase() === 'success') return false;
    } catch (e) {}
  }
  if (/^\d{4}$/.test(t) && t !== '0000') return true;                 // bare error code, e.g. 1003
  var m = t.match(/"(?:response_code|code|status_code)"\s*:\s*"?(\d+)"?/i);
  if (m && m[1] !== '202' && m[1] !== '200' && /^1\d{3}$/.test(m[1])) return true;
  return /\b(invalid|insufficient|not found|error|failed|unauthori[sz]ed)\b/i.test(t) && !/submitted|success/i.test(t);
}
function itemsSummary_(lines) {
  var s = lines.map(function (l) { return l.name + ' x' + l.qty; }).join(', ');
  return s.length > 110 ? s.slice(0, 107) + '...' : s;
}
/** Taka amounts in SMS use Bangladeshi grouping: 125000 -> 1,25,000 (paisa kept when present). */
function smsAmt_(v) { return (Math.round(num_(v) * 100) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 }); }
function smsMessage_(tplKey, vars) { return fillTpl_(getSetting_(tplKey), vars, 'raw'); }
/** SMS features (Settings → SMS settings): each one can be turned off; all need the gateway switched on. */
var SMS_FEATURES = { sale: 'Sale invoice SMS', due_reminder: 'Due reminder SMS', quote: 'Quotation SMS', repair_done: 'Repair completed SMS', repair_tech: 'Repair technician SMS',
  service_tech: 'Service technician SMS', service_customer: 'Service — customer told about the technician SMS', service_done: 'Service done SMS', daily_summary: 'Daily summary SMS', approval: 'Approval request SMS', warranty: 'Warranty ending soon SMS' };
function smsOn_(feature) { return getSetting_('sms_enabled', 'false') === 'true' && getSetting_('sms_on_' + feature, 'true') !== 'false'; }
function smsNeed_(feature) {
  if (getSetting_('sms_enabled', 'false') !== 'true') fail_('Turn on the SMS gateway first (Settings → SMS gateway)');
  if (!smsOn_(feature)) fail_(SMS_FEATURES[feature] + ' is turned off (Settings → SMS settings)');
}
function sendSaleSms_(sale, lines, customer) {
  if (!smsOn_('sale') || !customer) return null;
  var phone = parseList_(customer.phones)[0]; if (!phone) return null;
  // A private link to this invoice when the message has {link}; how long it works is set in Settings → Invoice → Link validity.
  var tpl = getSetting_('sms_template');
  var link = String(tpl).indexOf('{link}') >= 0 ? invoiceLinkCreate_(sale.id) : null;
  var msg = fillTpl_(tpl, {
    name: customer.name, shop: getSetting_('shop_name'), items: itemsSummary_(lines), invoice: sale.invoice_no,
    total: smsAmt_(sale.total), paid: smsAmt_(sale.paid), due: smsAmt_(sale.due), date: sale.date, link: link ? link.url : ''
  }, 'raw');
  // the SMS log keeps the message without the working link
  var r = sendSms_(phone, msg, link ? msg.split(link.url).join(maskLink_(link.url)) : null);
  if (_txn && link) _txn.sms[_txn.sms.length - 1].linkId = link.id;
  if (link && (r.status === 'failed' || r.status === 'skipped')) removeLink_(link.id); // retain valid links when delivery is merely unconfirmed
  return r;
}

/* ============================================================================
 *  10b. CUSTOMER INVOICE LINKS — a private, read-only view of one invoice.
 *  Only a SHA-256 hash of the link's key is stored; links stop working after LINK_DAYS days and
 *  their rows are deleted (when opened, when a new link is made, and once a day on any save).
 * ========================================================================== */
var LINK_DAYS = 15;
var LIFETIME_ISO = '9999-12-31T23:59:59', LIFETIME_MS = Date.UTC(9999, 11, 31, 12, 0, 0);
/** How long a public link stays valid, from Settings → Invoice: days, or 0 = lifetime (never expires). */
function linkDays_(key, def) {
  var v = String(getSetting_(key, '') || '').trim().toLowerCase();
  if (!v) return def;
  if (v === 'life' || v === 'lifetime' || v === '0') return 0;
  var n = Math.round(Number(v));
  return n >= 1 && n <= 3650 ? n : def;
}
function invoiceLinkDays_() { return linkDays_('invoice_link_days', LINK_DAYS); }
function quoteLinkDays_() { return linkDays_('quote_link_days', QUOTE_LINK_DAYS); }
var DEFAULT_LINK_BASE = 'https://codewithroni.github.io/karvio/';
/** Customer links: '#/i/…' for the hash-address app (GitHub Pages, desktop); the VPS overrides it to '' (plain /i/…). */
function linkPath_() { return '#/'; }
function linkHash_(token) { return hash_('karvio-invoice-link', token); }
function linkBase_() {
  var b = String(getSetting_('invoice_link_base', '') || DEFAULT_LINK_BASE).trim();
  if (!/^https?:\/\//i.test(b)) b = DEFAULT_LINK_BASE;
  return b.replace(/[#?].*$/, '').replace(/\/*$/, '/');
}
/** 22 random letters and digits (about 130 bits). */
function newLinkToken_() {
  var abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', out = '';
  while (out.length < 22) {
    var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid() + Date.now() + Math.random(), Utilities.Charset.UTF_8);
    for (var i = 0; i < bytes.length && out.length < 22; i++) { var b = bytes[i] & 0xff; if (b < 248) out += abc.charAt(b % 62); } // 248 = 4 × 62: no bias
  }
  return out;
}
function maskLink_(url) { return String(url).replace(/((?:#\/|\/)i\/)([A-Za-z0-9]{4})[A-Za-z0-9]+$/, '$1$2…'); }
function linkExpiry_(fromIso) {
  var days = invoiceLinkDays_();
  if (!days) return LIFETIME_ISO;
  var d = new Date(fromIso.slice(0, 10) + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10) + fromIso.slice(10); // same time of day, LINK_DAYS later
}
function invoiceLinkCreate_(saleId) {
  cleanupLinks_();
  var token = newLinkToken_(), created = now_();
  var row = insert_('InvoiceLinks', { token_hash: linkHash_(token), sale_id: saleId, created_at: created, expires_at: linkExpiry_(created) });
  return { id: row.id, url: linkBase_() + linkPath_() + 'i/' + token, expires_at: row.expires_at };
}
/** A short-lived link (1 hour) to one invoice, for the server owner's admin panel (Sales History → open the
 *  invoice with Print and PDF). Only the server gateway runs it (engine-overrides: admin.invoice_link). */
var ADMIN_LINK_MINUTES = 60;
function adminInvoiceLink_(p) {
  var sale = all_('Sales').filter(function (s) { return s.id === String(p.sale_id || ''); })[0];
  if (!sale) fail_('Invoice not found');
  cleanupLinks_();
  var token = newLinkToken_(), created = now_();
  var exp = new Date(Date.UTC(+created.slice(0, 4), +created.slice(5, 7) - 1, +created.slice(8, 10), +created.slice(11, 13), +created.slice(14, 16) + ADMIN_LINK_MINUTES, +created.slice(17, 19)));
  insert_('InvoiceLinks', { token_hash: linkHash_(token), sale_id: sale.id, created_at: created, expires_at: exp.toISOString().slice(0, 19) });
  return { url: linkBase_() + linkPath_() + 'i/' + token, invoice_no: sale.invoice_no, minutes: ADMIN_LINK_MINUTES };
}
function removeLink_(id) { try { remove_('InvoiceLinks', id); } catch (e) {} }
/** Delete every expired link row (bottom-up, so row numbers stay valid). */
function cleanupLinks_() {
  var now = now_(), dead = all_('InvoiceLinks').filter(function (l) { return !l.expires_at || l.expires_at <= now; });
  if (!dead.length) return 0;
  dead.forEach(function (l) { remove_('InvoiceLinks', l.id); });
  delete _mem.InvoiceLinks;
  return dead.length;
}
/** Once a day, on the first save, clear out expired links even if nobody opens them. */
function dailyLinkCleanup_() {
  try {
    var props = PropertiesService.getScriptProperties(), day = today_();
    if (props.getProperty('links_cleaned') === day) return;
    cleanupLinks_();
    cleanupQuoteLinks_();
    props.setProperty('links_cleaned', day);
  } catch (e) {}
}
/** Once a day, after a save has fully committed: remove old request receipts. */
function dailyReceiptPrune_() {
  try {
    var props = PropertiesService.getScriptProperties(), day = today_();
    if (props.getProperty('receipts_pruned') === day) return;
    pruneReceipts_();
    props.setProperty('receipts_pruned', day);
  } catch (e) {}
}
/** Staff: make (or re-make) a customer link for an invoice, e.g. to share on WhatsApp. */
function saleLink_(p, user) {
  var s = all_('Sales').filter(function (x) { return x.id === p.id; })[0];
  if (!s) fail_('Invoice not found');
  branchRequire_('Sales', s.id);
  if (!s.customer_id) fail_('Cash sales have no customer, so no customer link is made');
  if (!can_(user, 'sales.all') && s.user_id !== user.id) fail_('Permission denied: this invoice belongs to another user');
  var l = invoiceLinkCreate_(s.id);
  audit_(user, 'invoice_link', s.invoice_no);
  return { url: l.url, expires_at: l.expires_at, days: invoiceLinkDays_() };
}
/** Public (no sign-in): the invoice behind a link, with only what is printed on the invoice. */
function invoicePublic_(p) {
  var token = String(p.token || '');
  var bad = 'This invoice link has expired or is not valid. Please contact the shop for a new one.';
  if (!/^[A-Za-z0-9]{20,40}$/.test(token)) fail_(bad);
  cleanupLinks_();
  var h = linkHash_(token), link = all_('InvoiceLinks').filter(function (l) { return l.token_hash === h; })[0];
  if (!link) fail_(bad);
  var s = all_('Sales').filter(function (x) { return x.id === link.sale_id; })[0];
  if (!s) { removeLink_(link.id); fail_(bad); }
  var d = saleDetail_({ id: s.id }, null);
  var pick = function (o, keys) { var r = {}; keys.forEach(function (k) { if (o && o[k] !== undefined) r[k] = o[k]; }); return r; };
  var st = settingsMap_(), shop = {};
  ['shop_name', 'shop_address', 'shop_phone', 'shop_tel', 'shop_email', 'shop_web', 'shop_social', 'shop_footer', 'currency', 'invoice_template', 'invoice_note', 'shop_logo', 'invoice_qr', 'invoice_stamp', 'invoice_stamp_mm', 'vat_enabled', 'vat_rate', 'vat_label', 'vat_bin', 'vat_mode']
    .forEach(function (k) { shop[k] = st[k] || ''; });
  var pays = []; try { pays = (typeof s.payments === 'string' ? JSON.parse(s.payments || '[]') : s.payments) || []; } catch (e) {}
  var returnedTotal = round_(sum_(d.returns.filter(function(r) { return r.status === 'active'; }), function(r) { return num_(r.total); }));
  var netTotal = s.status === 'active' ? round_(Math.max(num_(s.total) - returnedTotal, 0)) : 0;
  var paidNow = round_(Math.max(netTotal - num_(d.sale.due_now), 0));
  return {
    sale: Object.assign(pick(s, ['invoice_no', 'date', 'customer_id', 'customer_name', 'subtotal', 'discount', 'total', 'paid', 'credit_used', 'due', 'note', 'status', 'user_name', 'created_at', 'cancel_reason', 'next_payment_date', 'balance_snapshot']),
      { original_due: s.due, paid_at_sale: s.paid, paid_now: paidNow, net_total: netTotal, returned_total: returnedTotal, live_invoice: true, due: d.sale.due_now, due_now: d.sale.due_now, payments: pays.map(function (x) { return { account_name: x.account_name || '', amount: x.amount }; }) }),
    items: d.items.map(function (i) { return pick(i, ['id', 'name', 'unit', 'qty', 'price', 'total', 'serials', 'warranty_type', 'warranty_days', 'warranty_expiry', 'returned_qty']); }),
    customer: d.customer ? pick(d.customer, ['name', 'phones', 'addresses', 'balance']) : null,
    returns: d.returns.map(function (r) { return pick(r, ['return_no', 'date', 'total', 'status']); }),
    shop: shop, vat: d.vat, imei2: d.imei2 || undefined,
    expires_at: link.expires_at, lifetime: String(link.expires_at).slice(0, 4) === '9999'
  };
}
/* ============================================================================
 *  10c. QUOTATION LINKS — a PC-builder quote sent to the customer by SMS.
 *  The customer opens it without signing in for QUOTE_LINK_DAYS days; then it is deleted.
 *  Quotes live in a private table (not a business table), and only a SHA-256 hash of the link key is kept.
 *  Rows: [key hash, expiry (ms), quote JSON]. Expired rows are removed when a quote is sent or opened, and
 *  once a day on any save.
 * ========================================================================== */
var QUOTE_LINK_DAYS = 3, QUOTE_SHEET = '__KarvioQuoteLinks', QUOTE_LINK_MAX = 2000;
var DEFAULT_DUE_SMS = 'Dear {name}, your due at {shop} is Tk {due}. Please pay at your earliest convenience. Thank you. {shop_phone}';
var DEFAULT_QUOTE_SMS = 'Dear {name}, your quotation from {shop}: {title}, total {total}. View it here (valid {days} days): {link}';
function quoteLinkHash_(token) { return hash_('karvio-quote-link', token); }
function quoteLinkRows_() {
  var sh = privateSheet_(QUOTE_SHEET), last = sh.getLastRow();
  return { sh: sh, rows: last ? sh.getRange(1, 1, last, 3).getValues().filter(function (r) { return r[0]; }) : [] };
}
function cleanupQuoteLinks_() {
  var q = quoteLinkRows_(), now = Date.now(), live = q.rows.filter(function (r) { return num_(r[1]) > now; });
  if (live.length !== q.rows.length) {
    q.sh.clearContents();
    if (live.length) q.sh.getRange(1, 1, live.length, 3).setValues(live);
    flush_();
  }
  return live;
}
function quoteText_(v, max) { return String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max); }
/* ---- Saved quotations (Quotation page): kept on the server for every user and device until someone deletes them.
 * One row per quotation in the private sheet __KarvioSavedQuotes: [id, updated (ms), JSON]. */
var SAVED_QUOTE_SHEET = '__KarvioSavedQuotes', SAVED_QUOTE_MAX = 5000;
function savedQuoteRows_() {
  var sh = privateSheet_(SAVED_QUOTE_SHEET), last = sh.getLastRow(), rows = [];
  if (last) sh.getRange(1, 1, last, 3).getValues().forEach(function (r, i) { if (r[0]) rows.push({ pos: i + 1, id: String(r[0]), cells: r }); });
  return { sh: sh, rows: rows };
}
function savedQuoteParse_(r) { try { var q = JSON.parse(r.cells[2]); q.id = r.id; return q; } catch (e) { return null; } }
function quotesList_() {
  return savedQuoteRows_().rows.sort(function (a, b) { return num_(b.cells[1]) - num_(a.cells[1]) || b.pos - a.pos; }) // newest change first
    .map(savedQuoteParse_).filter(Boolean);
}
/** Save a new quotation, or update the one that was opened (p.id). Customer name and mobile number are required
 *  (quotations brought over from a device's old local list may lack them: p.imported). */
function quoteSave_(p, user) {
  var meta = p.meta || {}, kind = p.kind === 'cctv' ? 'cctv' : 'pc';
  var customer = quoteText_(meta.customer, 120), phone = quoteText_(meta.phone, 30), digits = phone.replace(/\D/g, '');
  if (!p.imported) {
    if (!customer) fail_('Write the customer name');
    if (!/^(?:01\d{9}|8801\d{9})$/.test(digits)) fail_('Write the customer\'s mobile number (01XXXXXXXXX)');
  }
  var lines = (Array.isArray(p.lines) ? p.lines : []).slice(0, 120).map(function (l) {
    l = l || {};
    return { group: quoteText_(l.group, 60), product_id: quoteText_(l.product_id, 40), name: quoteText_(l.name, 200), qty: String(l.qty === undefined ? '' : l.qty).slice(0, 20),
      price: String(l.price === undefined ? '' : l.price).slice(0, 20), warranty: quoteText_(l.warranty, 40), manual: !!l.manual };
  });
  if (!lines.some(function (l) { return l.name && Number(l.qty) > 0; })) fail_('Add at least one part to the quotation');
  var clean = { customer: customer, phone: phone, title: quoteText_(meta.title, 120) || (kind === 'cctv' ? 'CC Camera setup' : 'Custom PC build'),
    discount: String(meta.discount === undefined ? '' : meta.discount).slice(0, 20), note: String(meta.note || '').slice(0, 1000), validDays: Math.min(Math.max(Math.round(num_(meta.validDays)) || 7, 1), 365) };
  var all = savedQuoteRows_(), old = p.id ? all.rows.filter(function (r) { return r.id === p.id; })[0] : null, prev = old ? savedQuoteParse_(old) : null;
  if (p.id && !old) fail_('That saved quotation was deleted. Save it again as a new one');
  var now = now_(), q = { kind: kind, meta: clean, lines: lines, date: prev ? prev.date : (p.imported && isDate_(String(p.date || '')) ? p.date : today_()),
    created_by: prev ? prev.created_by : user.name, created_at: prev ? prev.created_at : now, updated_by: user.name, updated_at: now };
  var json = JSON.stringify(q); if (json.length > 60000) fail_('This quotation is too long to save');
  if (old) all.sh.getRange(old.pos, 1, 1, 3).setValues([[old.id, Date.now(), json]]);
  else {
    if (all.rows.length >= SAVED_QUOTE_MAX) fail_('There are ' + SAVED_QUOTE_MAX + ' saved quotations. Delete some old ones first');
    var id = uid_(), pos = all.sh.getLastRow() + 1; ensureRows_(all.sh, pos);
    all.sh.getRange(pos, 1, 1, 3).setValues([[id, Date.now(), json]]);
    q.id = id;
  }
  if (old) q.id = old.id;
  flush_();
  audit_(user, old ? 'quote_update' : 'quote_save', { customer: customer, title: clean.title, kind: kind });
  return q;
}
function quoteDelete_(p, user) {
  var all = savedQuoteRows_(), gone = all.rows.filter(function (r) { return r.id === p.id; })[0];
  if (!gone) fail_('That saved quotation is already deleted');
  var q = savedQuoteParse_(gone) || { meta: {} };
  all.sh.getRange(gone.pos, 1, 1, 3).setValues([['', '', '']]); // an empty row is skipped when reading
  flush_();
  audit_(user, 'quote_delete', { customer: q.meta.customer || '', title: q.meta.title || '' });
  return true;
}
function quoteSend_(p, user) {
  smsNeed_('quote');
  var digits = String(p.phone || '').replace(/\D/g, '');
  if (!/^(?:01\d{9}|8801\d{9})$/.test(digits)) fail_('Enter the customer\'s mobile number (01XXXXXXXXX) to send the quotation');
  var lines = Array.isArray(p.lines) ? p.lines : [];
  if (!lines.length || lines.length > 60) fail_('A quotation needs 1 to 60 parts');
  var clean = lines.map(function (l) {
    var name = quoteText_(l && l.name, 200), qty = Number(l && l.qty), price = Number(l && l.price);
    if (!name) fail_('Every part on the quotation needs a name');
    if (!isFinite(qty) || qty <= 0 || qty > 100000) fail_('Invalid quantity for ' + name);
    if (!isFinite(price) || price < 0 || price > 1e9) fail_('Invalid price for ' + name);
    qty = inventoryQuantity_(qty, name);
    // Keep the entered unit price: rounding it separately changes the printed extension.
    return { group: quoteText_(l.group, 60), name: name, warranty: quoteText_(l.warranty, 40), qty: qty, price: price, total: round_(qty * price) };
  });
  var subtotal = round_(sum_(clean, function (l) { return l.total; }));
  var discount = round_(Math.max(num_(p.discount), 0));
  if (discount > subtotal + 0.005) fail_('Discount cannot be more than the subtotal');
  var validDays = Math.round(num_(p.valid_days)); if (validDays < 1 || validDays > 365) validDays = 7;
  var live = cleanupQuoteLinks_();
  if (live.length >= QUOTE_LINK_MAX) {
    // Full: the oldest never-expiring (Lifetime) link makes room; links with an end date are never cut short.
    var oldest = live.filter(function (r) { return num_(r[1]) >= LIFETIME_MS - 864e5; })[0];
    if (!oldest) fail_('Too many quotation links are open right now. Try again after some expire');
    live = live.filter(function (r) { return r !== oldest; });
    var qs = quoteLinkRows_().sh; qs.clearContents(); if (live.length) qs.getRange(1, 1, live.length, 3).setValues(live); flush_();
  }
  var qDays = quoteLinkDays_(), token = newLinkToken_(), created = Date.now(), expires = qDays ? created + qDays * 864e5 : LIFETIME_MS;
  var quote = {
    // Date, time and two random digits: does not repeat (the old 7-digit clock suffix repeated every ~2.8 hours).
    no: 'Q-' + Utilities.formatDate(new Date(created), TZ_(), "yyyy-MM-dd'T'HH:mm:ss").replace(/\D/g, '').slice(2) + ('0' + Math.floor(Math.random() * 100)).slice(-2), date: today_(), customer: quoteText_(p.customer, 100), phone: digits.length === 13 ? '0' + digits.slice(3) : digits,
    title: quoteText_(p.title, 120) || 'Custom PC build', valid_days: validDays, lines: clean, subtotal: subtotal, discount: discount,
    total: round_(subtotal - discount), note: String(p.note || '').trim().slice(0, 1000), sent_by: user.name,
    expires_at: Utilities.formatDate(new Date(expires), TZ_(), "yyyy-MM-dd'T'HH:mm:ss")
  };
  var json = JSON.stringify(quote);
  if (json.length > 40000) fail_('This quotation is too long to send by link');
  var sh = privateSheet_(QUOTE_SHEET), row = sh.getLastRow() + 1;
  ensureRows_(sh, row);
  sh.getRange(row, 1, 1, 3).setValues([[quoteLinkHash_(token), expires, json]]);
  flush_();
  var url = linkBase_() + linkPath_() + 'q/' + token;
  var tpl = getSetting_('sms_quote_template', DEFAULT_QUOTE_SMS);
  // A lifetime link has no "valid N days" to tell the customer.
  if (!qDays) tpl = String(tpl).replace(/\s*\(?\s*valid\s*(for\s*)?\{days\}\s*days?\s*\)?/i, '');
  var msg = fillTpl_(tpl, { name: quote.customer || 'customer', shop: getSetting_('shop_name'), title: quote.title, total: smsAmt_(quote.total), days: qDays || 'unlimited', link: url }, 'raw');
  if (String(tpl).indexOf('{link}') < 0) msg += ' View: ' + url;
  var masked = msg.split(url).join(url.replace(/(\/q\/[A-Za-z0-9]{4})[A-Za-z0-9]+$/, '$1…'));
  var sms = sendSms_(quote.phone, msg, masked);
  if (sms && (sms.status === 'failed' || sms.status === 'skipped')) fail_('SMS could not be sent: ' + (sms.response || sms.status) + '. The quotation link was not kept');
  audit_(user, 'quote_send', { no: quote.no, phone: quote.phone, total: quote.total, parts: clean.length });
  // The working link goes only to the customer's phone; it is not returned, so request receipts never hold it.
  return { no: quote.no, phone: quote.phone, expires_at: quote.expires_at, days: qDays, lifetime: !qDays, sms: sms };
}
/** Public (no sign-in): the quotation behind a link, while it is valid. */
function quotePublic_(p) {
  var token = String(p.token || '');
  var bad = 'This quotation link has expired or is not valid. Please contact the shop for a new quotation.';
  if (!/^[A-Za-z0-9]{20,40}$/.test(token)) fail_(bad);
  var h = quoteLinkHash_(token), row = cleanupQuoteLinks_().filter(function (r) { return r[0] === h; })[0];
  // Answer (not throw) so the clean-up of expired quotes above is kept.
  if (!row) return { expired: true, message: bad };
  var quote; try { quote = JSON.parse(row[2]); } catch (e) { return { expired: true, message: bad }; }
  var st = settingsMap_(), shop = {};
  ['shop_name', 'shop_address', 'shop_phone', 'shop_tel', 'shop_email', 'shop_web', 'shop_social', 'shop_footer', 'currency', 'shop_logo'].forEach(function (k) { shop[k] = st[k] || ''; });
  return { quote: quote, shop: shop, expires_at: quote.expires_at, lifetime: String(quote.expires_at).slice(0, 4) === '9999' };
}
/* ---- Daily summary SMS for the owner (Settings → SMS settings) ---- */
function dailySummaryText_(date) {
  var d = date || today_(), m = function (v) { return Math.round(num_(v)).toLocaleString('en-IN'); };
  var x = profitSummary_(d, d);
  var ins = {}; all_('AccountTxns').forEach(function (t) { if (!t.voided && String(t.date).slice(0, 10) === d && t.direction === 'in') ins[t.ref_type] = (ins[t.ref_type] || 0) + num_(t.amount); });
  var sales = all_('Sales').filter(function (s) { return s.status === 'active' && s.date === d; });
  var newDue = sum_(sales, function (s) { return s.due; });
  var accs = accountsList_().filter(function (a) { return a.active; });
  var cash = sum_(accs.filter(function (a) { return a.type === 'cash'; }), function (a) { return a.balance; }), total = sum_(accs, function (a) { return a.balance; });
  var thDef = num_(getSetting_('low_stock_default', '5'));
  var low = all_('Products').filter(function (p) { return p.active && !isService_(p) && p.stock <= (p.low_stock > 0 ? p.low_stock : thDef); }).length;
  var lines = [
    getSetting_('shop_name', 'Shop') + ' - ' + Utilities.formatDate(new Date(d + 'T12:00:00'), TZ_(), 'yyyy-MM-dd'),
    'Sales ' + m(x.net_sales) + ' (' + x.invoices + ' inv)' + (x.returns ? ', returns ' + m(x.returns) : ''),
    'Profit ' + m(x.gross) + ', net ' + m(x.net),
    'Expenses ' + m(x.expenses),
    'Due collected ' + m(ins.cpay || 0) + ', new due ' + m(newDue),
    'Cash ' + m(cash) + ', all accounts ' + m(total)
  ];
  if (low) lines.push('Low stock: ' + low + ' item' + (low === 1 ? '' : 's'));
  return lines.join('\n');
}
function summaryPhones_() { return parseList_(getSetting_('daily_summary_phones', '')).filter(Boolean).slice(0, SMS_PHONES_MAX); }
var SMS_PHONES_MAX = 20;
/** A list of mobile numbers typed with commas: each must be a valid mobile number, at most 20, repeats dropped. */
function smsPhoneList_(raw, label) {
  var seen = {}, phones = String(raw || '').split(/[,;\n]+/).map(function (x) { return x.replace(/[^0-9+]/g, ''); }).filter(function (x) {
    if (!x || seen[phoneKey_(x)]) return false; seen[phoneKey_(x)] = 1; return true; });
  if (phones.length > SMS_PHONES_MAX) fail_(label + ': up to ' + SMS_PHONES_MAX + ' phone numbers');
  // a Bangladesh mobile (01XXXXXXXXX, with or without 880) or an international number written with +
  phones.forEach(function (x) { var d = x.replace(/\D/g, ''); if (!(/^(?:880|0)?1[3-9]\d{8}$/.test(d) || (x.charAt(0) === '+' && d.length >= 10 && d.length <= 15))) fail_(label + ': ' + x + ' is not a valid mobile number'); });
  return phones.join(', ');
}
/** Admin / manager numbers saved in Settings → SMS settings (as typed, at most 20). */
function smsAdminNumbers_(key) {
  return String(getSetting_(key, '') || '').split(/[,;\s]+/).map(function (x) { return x.trim(); }).filter(function (x) { return phoneKey_(x).length >= 10; }).slice(0, SMS_PHONES_MAX);
}
/** Send one message to several numbers; the result counts what went out. */
function smsToAll_(numbers, msg) {
  var out = { ok: true, status: 'sent', sent: 0, queued: 0, to: numbers.length }, failed = false;
  numbers.forEach(function (n) {
    try {
      var x = sendSms_(n, msg);
      if (x && x.ok) out.sent++;
      else if (x && x.status === 'queued') { out.queued++; if (!failed) { out.ok = false; out.status = 'queued'; out.response = x.response; } } // the outbox sends it
      else { failed = true; out.ok = false; out.status = x ? x.status : 'failed'; out.response = x ? x.response : ''; }
    } catch (e) { failed = true; out.ok = false; out.status = 'failed'; out.response = String(e.message || e); }
  });
  return out;
}
function summaryPreview_() {
  return { text: dailySummaryText_(), phones: summaryPhones_(), last_sent: getSetting_('daily_summary_last', ''), gateway: getSetting_('sms_enabled') === 'true' };
}
function summarySend_(p, user) {
  if (getSetting_('sms_enabled') !== 'true') fail_('Turn on the SMS gateway first (Settings → SMS gateway)');
  var phones = summaryPhones_(); if (!phones.length) fail_('Add the phone number that should receive the daily summary, then save');
  var text = dailySummaryText_(), out = phones.map(function (ph) { return Object.assign({ phone: ph }, sendSms_(ph, text)); });
  audit_(user, 'daily_summary', { phones: phones.length, manual: true });
  return { text: text, results: out };
}
/* ---- Warranty ending soon (Settings → SMS settings, Warranty claims → Ending soon) ----
 * Items sold with a warranty whose end date is near. Once a day (with the daily summary check) each customer with a
 * phone number gets one SMS for their items ending within the chosen days; each item is sent at most once.
 * Sent items are kept in Settings 'wsms_<YYYY-MM of the end date>' = { sale item id: date sent }. Off until turned on. */
var DEFAULT_WARRANTY_SMS = 'Dear {name}, the warranty of your {product} bought from {shop} ends on {date}. For service or an upgrade call {shop_phone}.';
function warrantySmsDays_() { var n = Math.round(Number(getSetting_('sms_warranty_days', '30'))); return n >= 1 && n <= 60 ? n : 30; }
function warrantySmsMin_() { var n = num_(getSetting_('sms_warranty_min', '0')); return n > 0 ? n : 0; }
function warrantySent_(month) { return jsonSetting_('wsms_' + month, {}); }
/** A mark is { d: day, p: number, h: message hash, at: time } (older marks: just the day). The SMS goes to the gateway
 *  after the save, so a mark whose SMS the gateway then refused (SMS log "failed") does not count: the item is sent again. */
function warrantyMarkKey_(phone, message) { return phone + '|' + hash_('warranty-sms', message).slice(0, 16); }
function warrantyFailedSms_() {
  var out = {};
  all_('SmsLog').forEach(function (l) { if (l.status === 'failed') { var k = warrantyMarkKey_(String(l.phone || ''), String(l.message || '')); if (!out[k] || String(l.ts) > out[k]) out[k] = String(l.ts); } });
  return out;
}
function warrantyMarkDay_(v, failed) {
  if (!v) return '';
  if (typeof v === 'string') return v;
  var f = v.p && v.h ? failed()[v.p + '|' + v.h] : '';
  return f && f >= String(v.at || '') ? '' : String(v.d || '');
}
/** Items whose warranty ends between today and `days` days from now (not returned, sale not cancelled). */
function warrantyEnding_(days) {
  var today = today_(), to = addDays_(today, days), min = warrantySmsMin_(), sent = {}, failedIdx = null;
  var failed = function () { return failedIdx = failedIdx || warrantyFailedSms_(); };
  var sales = {}; all_('Sales').forEach(function (s) { if (s.status === 'active' && branchSees_('Sales', s.id)) sales[s.id] = s; });
  var custs = indexBy_(all_('Customers')), rets = {}, back = {};
  all_('SalesReturns').forEach(function (r) { if (r.status === 'active') rets[r.id] = 1; });
  all_('SalesReturnItems').forEach(function (i) { if (rets[i.return_id]) back[i.sale_item_id] = (back[i.sale_item_id] || 0) + num_(i.qty); });
  var rows = [];
  all_('SaleItems').forEach(function (i) {
    var exp = String(i.warranty_expiry || '').slice(0, 10), s = sales[i.sale_id];
    if (!s || !isDate_(exp) || exp < today || exp > to || num_(i.price) < min || (back[i.id] || 0) >= num_(i.qty) - 1e-9) return;
    var m = exp.slice(0, 7); if (!sent[m]) sent[m] = warrantySent_(m);
    var c = custs[s.customer_id] || null, phone = c ? parseList_(c.phones)[0] || '' : '';
    rows.push({ id: i.id, sale_id: s.id, invoice_no: s.invoice_no, sale_date: s.date, customer_id: c ? c.id : '', customer_name: c ? c.name : (s.customer_name || 'Walk-in'), phone: phone,
      product: i.name, serials: String(i.serials || '').replace(/\n/g, ', '), price: num_(i.price), expiry: exp, days_left: daysBetween_(today, exp), sent_on: warrantyMarkDay_(sent[m][i.id], failed) });
  });
  return rows.sort(function (a, b) { return a.expiry.localeCompare(b.expiry) || String(a.customer_name).localeCompare(String(b.customer_name)); });
}
function warrantyEndingList_(p) {
  var days = Math.round(Number(p.days)); if (!(days >= 1 && days <= 90)) days = warrantySmsDays_();
  return { days: days, rows: warrantyEnding_(days), auto: getSetting_('sms_on_warranty') === 'true', sms_days: warrantySmsDays_(), gateway: getSetting_('sms_enabled', 'false') === 'true' };
}
/** One SMS per phone number for the given items; marks each item as sent. */
function warrantySmsSend_(rows) {
  var tpl = getSetting_('sms_warranty_template', DEFAULT_WARRANTY_SMS) || DEFAULT_WARRANTY_SMS, shop = getSetting_('shop_name');
  var shopPhone = parseList_(getSetting_('shop_phone') || getSetting_('shop_tel') || '')[0] || '', groups = {}, order = [], today = today_(), marks = {};
  rows.forEach(function (r) { if (!r.phone) return; if (!groups[r.phone]) { groups[r.phone] = []; order.push(r.phone); } groups[r.phone].push(r); });
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var day = function (d) { return Number(d.slice(8, 10)) + ' ' + MON[Number(d.slice(5, 7)) - 1] + ' ' + d.slice(0, 4); };
  var and = function (list) { return list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1]; };
  var results = order.map(function (ph) {
    var g = groups[ph], uniq = function (k) { return g.map(function (r) { return r[k]; }).filter(function (v, i, a) { return v && a.indexOf(v) === i; }); };
    var first = g.reduce(function (a, r) { return r.expiry < a ? r.expiry : a; }, g[0].expiry);
    var msg = fillTpl_(tpl, { name: g[0].customer_name, product: and(uniq('product')), serial: uniq('serials').join(', '), date: day(first), days: String(daysBetween_(today, first)),
      invoice: uniq('invoice_no').join(', '), shop: shop, shop_phone: shopPhone }, 'raw').slice(0, 480);
    var res = sendSms_(ph, msg), num = smsNumber_(ph), at = now_();
    // The mark keeps the number and the message's fingerprint, so a later "failed" in the SMS log undoes it.
    if (num && res.status !== 'failed' && res.status !== 'skipped') g.forEach(function (r) { var m = r.expiry.slice(0, 7); (marks[m] = marks[m] || warrantySent_(m))[r.id] = { d: today, p: num, h: hash_('warranty-sms', msg).slice(0, 16), at: at }; });
    return { phone: ph, name: g[0].customer_name, items: g.length, status: res.status, ok: res.ok };
  });
  Object.keys(marks).forEach(function (m) { setSetting_('wsms_' + m, JSON.stringify(marks[m])); });
  return { sent: results.filter(function (r) { return r.status !== 'failed' && r.status !== 'skipped'; }).length, failed: results.filter(function (r) { return r.status === 'failed'; }).length,
    no_phone: rows.filter(function (r) { return !r.phone; }).length, results: results };
}
/** Warranty claims → Ending soon → "Send SMS to ticked". */
function warrantyRemind_(p, user) {
  if (getSetting_('sms_enabled', 'false') !== 'true') fail_('Turn on the SMS gateway first (Settings → SMS gateway)');
  var ids = (Array.isArray(p.ids) ? p.ids : []).map(String); if (!ids.length) fail_('Tick the items to remind about');
  if (ids.length > 300) fail_('Send for at most 300 items at a time');
  var rows = warrantyEnding_(90).filter(function (r) { return ids.indexOf(r.id) >= 0; });
  if (!rows.length) fail_('These items are not ending within 90 days');
  if (!rows.some(function (r) { return r.phone; })) fail_('None of the ticked customers has a phone number');
  var out = warrantySmsSend_(rows);
  audit_(user, 'warranty_sms', { items: rows.length, sent: out.sent, failed: out.failed, manual: true });
  return out;
}
/** Called with the daily summary check: once a day, for items ending within the chosen days and not sent yet. */
function warrantySmsTick_() {
  if (getSetting_('sms_on_warranty') !== 'true') return { skipped: 'off' };
  if (getSetting_('sms_enabled') !== 'true') return { skipped: 'gateway off' };
  var today = today_(); if (getSetting_('wsms_last', '') === today) return { skipped: 'already done' };
  setSetting_('wsms_last', today);
  var rows = warrantyEnding_(warrantySmsDays_()).filter(function (r) { return !r.sent_on && r.phone; });
  if (!rows.length) return { sent: 0 };
  var out = warrantySmsSend_(rows);
  audit_({ name: 'Warranty SMS' }, 'warranty_sms', { items: rows.length, sent: out.sent, failed: out.failed, manual: false });
  return { sent: out.sent, failed: out.failed };
}
/** Called by the scheduler (Supabase: pg_cron → Edge, with a one-time code). Sends at most once a day, at or after the chosen hour. */
function dailySummaryTick_() {
  var warranty = null; try { warranty = warrantySmsTick_(); } catch (e) { warranty = { error: String(e && e.message || e) }; } // the same daily call also sends "warranty ending soon"
  var out = dailySummaryOnly_(); out.warranty = warranty; return out;
}
function dailySummaryOnly_() {
  if (getSetting_('daily_summary_enabled') !== 'true') return { skipped: 'off' };
  if (getSetting_('sms_enabled') !== 'true') return { skipped: 'gateway off' };
  var now = now_(), today = now.slice(0, 10), hour = Number(now.slice(11, 13)), at = Number(getSetting_('daily_summary_hour', '21')) || 21;
  if (hour < at) return { skipped: 'not yet' };
  if (getSetting_('daily_summary_last', '') === today) return { skipped: 'already sent' };
  var phones = summaryPhones_(); if (!phones.length) return { skipped: 'no phone' };
  var text = dailySummaryText_(today);
  phones.forEach(function (ph) { sendSms_(ph, text); });
  setSetting_('daily_summary_last', today);
  audit_({ name: 'Daily summary' }, 'daily_summary', { phones: phones.length, manual: false });
  return { sent: phones.length };
}
/**
 * Due reminder SMS to the ticked customers: {name}, {due}, {shop}, {shop_phone} fill in for each.
 * Customers with nothing due or without a phone number are skipped. The wording used is kept for next time.
 */
function dueReminder_(p, user) {
  smsNeed_('due_reminder');
  var ids = (Array.isArray(p.ids) ? p.ids : []).map(String).filter(Boolean);
  if (!ids.length) fail_('Tick the customers to remind');
  if (ids.length > 200) fail_('Send to at most 200 customers at a time');
  var tpl = String(p.template == null ? getSetting_('sms_due_template', DEFAULT_DUE_SMS) : p.template).trim();
  if (!tpl) fail_('Write the message first');
  if (tpl.length > 480) fail_('The message is too long (keep it under 480 letters)');
  if (tpl !== getSetting_('sms_due_template', DEFAULT_DUE_SMS)) setSetting_('sms_due_template', tpl);
  var byId = {}; customersList_().forEach(function (c) { byId[c.id] = c; });
  var shop = getSetting_('shop_name'), shopPhone = parseList_(getSetting_('shop_phone') || getSetting_('shop_tel') || '')[0] || '';
  var results = ids.map(function (id) {
    var c = byId[id]; if (!c) return { id: id, status: 'skipped', reason: 'not found' };
    var due = Math.round(num_(c.balance) * 100) / 100, phone = parseList_(c.phones)[0];
    if (due <= 0.004) return { id: id, name: c.name, status: 'skipped', reason: 'nothing due' };
    if (!phone) return { id: id, name: c.name, status: 'skipped', reason: 'no phone number' };
    var r = sendSms_(phone, fillTpl_(tpl, { name: c.name, due: smsAmt_(due), shop: shop, shop_phone: shopPhone }, 'raw'));
    return { id: id, name: c.name, phone: phone, due: due, status: r.status, ok: r.ok };
  });
  var count = function (f) { return results.filter(f).length; };
  var out = { sent: count(function (r) { return r.status !== 'skipped' && r.status !== 'failed'; }), failed: count(function (r) { return r.status === 'failed'; }), skipped: count(function (r) { return r.status === 'skipped'; }), results: results };
  audit_(user, 'due_reminder', { customers: ids.length, sent: out.sent, failed: out.failed, skipped: out.skipped });
  return out;
}
function smsTest_(p, user) {
  var r = sendSms_(p.phone, 'Test SMS from ' + getSetting_('shop_name') + ' - Karvio');
  if (!r.ok) fail_('SMS failed — gateway replied: ' + (r.response || 'nothing') + '. Check the API key, Sender ID, balance and the API URL.');
  return r;
}
function smsLog_() { return all_('SmsLog').slice(-100).reverse().map(function (x) { var o = Object.assign({}, x); delete o._row; return o; }); }

/* ============================================================================
 *  10b. REPAIR JOBS
 *  A job card for a device left at the shop: Received → Completed or Failed → Delivered (or Cancelled).
 *  The technician (a user with the Technician role) gets an SMS when given a job; Completed / Failed
 *  shows an alert on every admin's dashboard until one of them presses Seen.
 *  Money goes through the existing books, so stock, serials, accounts, profit and dues stay right:
 *    · an advance is a customer payment (it waits on the customer's account as credit);
 *    · delivery creates a normal sale invoice: the parts used (from stock) plus the repair charge
 *      as the service product "Repair service"; the advance is used on it as customer credit;
 *    · cancelling can pay the advance back, or leave it on the customer's account.
 * ========================================================================== */
var REPAIR_STATUSES = ['Received', 'Completed', 'Failed', 'Delivered', 'Cancelled'];
var REPAIR_OPEN = ['Received', 'Completed', 'Failed'];
var REPAIR_SERVICE_NAME = 'Repair service';
/** Jobs saved before "Ready" was renamed read as "Completed". */
function repairStatusOf_(r) { return r.status === 'Ready' ? 'Completed' : r.status; }
function repairOpen_(r) { return isServiceJob_(r) ? SERVICE_OPEN.indexOf(r.status) >= 0 : REPAIR_OPEN.indexOf(repairStatusOf_(r)) >= 0; }
function repairRow_(id) {
  var r = all_('Repairs').filter(function (x) { return x.id === id && !isServiceJob_(x); })[0];
  if (!r) fail_('Repair job not found');
  branchRequire_('Repairs', r.id);
  return r;
}
function repairParts_(r) { try { var a = typeof r.parts === 'string' ? JSON.parse(r.parts || '[]') : r.parts; return Array.isArray(a) ? a : []; } catch (e) { return []; } }
function repairLog_(r) { try { var a = typeof r.log === 'string' ? JSON.parse(r.log || '[]') : r.log; return Array.isArray(a) ? a : []; } catch (e) { return []; } }
function repairOut_(r, sales) {
  var o = Object.assign({}, r); delete o._row;
  o.status = repairStatusOf_(r);
  o.parts = repairParts_(r); o.log = repairLog_(r).map(function (l) { return l.status === 'Ready' ? Object.assign({}, l, { status: 'Completed' }) : l; });
  o.parts_total = round_(sum_(o.parts, function (x) { return round_(num_(x.qty) * num_(x.price)); }));
  o.total = round_(o.parts_total + num_(r.charge));
  var balances = _txn ? customerBalances_() : (_mem.__repairCreditBalances || (_mem.__repairCreditBalances = customerBalances_()));
  o.available_advance = round_(Math.min(num_(r.advance), Math.max(-(balances[r.customer_id] || 0), 0)));
  o.due = round_(Math.max(o.total - (repairOpen_(r) ? o.available_advance : num_(r.advance)), 0));
  if (r.sale_id && sales) { var s = sales[r.sale_id]; o.sale_status = s ? s.status : ''; }
  return o;
}
/** The parts list as stored on the job: real products in stock, the price typed, serials for serial items. */
function repairReservations_(exceptId, branchId) {
  var qty = {}, serial = {}, idx = serialIndex_();
  all_('Repairs').forEach(function (job) {
    if (job.id === exceptId || !repairOpen_(job)) return;
    var tag = branchId ? branchGet_('d|Repairs|' + job.id) : null;
    // Old releases stored no branch on jobs: keep their reservations conservative until edited/delivered.
    if (tag && tag.text && tag.text !== branchId) return;
    repairParts_(job).forEach(function (part) {
      qty[part.product_id] = (qty[part.product_id] || 0) + num_(part.qty);
      splitSerials_(part.serials).forEach(function (sn) { var rec = idx[part.product_id + '|' + sn]; if (rec) serial[rec.id] = job.id; });
    });
  });
  return { qty: qty, serial: serial };
}
function requirePartPricePermission_(parts, job, user) {
  if (!parts.length || can_(user, 'pos')) return;
  var savedParts = job ? repairParts_(job) : [], products = indexBy_(all_('Products'));
  parts.forEach(function (part) {
    var previous = savedParts.filter(function (x) { return x.product_id === part.product_id; })[0];
    var allowed = previous ? num_(previous.price) : num_(products[part.product_id].sale_price);
    if (round_(part.price) !== round_(allowed)) fail_('Permission denied: POS permission is required to change a part price');
  });
}
function repairPartsClean_(list, exceptId) {
  var jobTag = exceptId && _branch ? branchGet_('d|Repairs|' + exceptId) : null, bid = jobTag && jobTag.text ? jobTag.text : _branch;
  var pmap = indexBy_(all_('Products')), sidx = serialIndex_(), seen = {}, quantities = {}, reserved = repairReservations_(exceptId), branchReserved = bid ? repairReservations_(exceptId, bid).qty : {};
  return (list || []).map(function (it) {
    var pr = pmap[it.product_id]; if (!pr || !pr.active) fail_('Part not found or inactive');
    var qty = inventoryQuantity_(it.qty, pr.name); if (qty <= 0) fail_('Invalid quantity for ' + pr.name);
    if (!isDecimalUnit_(pr.unit) && qty % 1 !== 0) fail_('Quantity for ' + pr.name + ' must be a whole number');
    var price = round_(it.price); if (price < 0) fail_('Invalid price for ' + pr.name);
    quantities[pr.id] = (quantities[pr.id] || 0) + qty;
    if (!isService_(pr) && quantities[pr.id] > pr.stock - (reserved.qty[pr.id] || 0) + 1e-9) fail_('Only ' + Math.max(0, pr.stock - (reserved.qty[pr.id] || 0)) + ' ' + pr.unit + ' of ' + pr.name + ' available; the rest is reserved for repair or service jobs');
    if (bid && !isService_(pr) && quantities[pr.id] > branchQty_(pr.id, bid) - (branchReserved[pr.id] || 0) + 1e-9) fail_('Insufficient unreserved stock for ' + pr.name + ' in ' + branchName_(bid));
    var sers = [];
    if (isSerialProduct_(pr)) {
      sers = splitSerials_(it.serials);
      if (sers.length !== qty) fail_('Select ' + qty + ' serial number(s) for ' + pr.name);
      sers.forEach(function (s) {
        var k = pr.id + '|' + s;
        if (!sidx[k] || sidx[k].status !== 'in_stock') fail_('Serial ' + s + ' is not in stock for ' + pr.name);
        if (bid && serialBranch_(sidx[k].id) !== bid) fail_('Serial ' + s + ' is in another branch');
        if (reserved.serial[sidx[k].id]) fail_('Serial ' + s + ' is reserved for another repair or service job');
        if (seen[k]) fail_('Duplicate serial ' + s); seen[k] = 1;
      });
    } else if (!isService_(pr) && pr.stock < qty - 1e-9) fail_('Only ' + pr.stock + ' ' + pr.unit + ' of ' + pr.name + ' in stock');
    return { product_id: pr.id, name: pr.name, unit: pr.unit, qty: qty, price: price, serials: sers.join(',') };
  });
}
function repairCustomer_(p, user) {
  if (p.customer_id) {
    var c = all_('Customers').filter(function (x) { return x.id === p.customer_id && x.active; })[0];
    if (!c) fail_('Customer not found');
    return c;
  }
  var name = String(p.customer_name || '').trim(), phone = String(p.phone || '').trim();
  if (!name) fail_('Customer name is required');
  if (!phone) fail_('Customer phone is required');
  var same = customerByPhone_(phone);
  if (same) return same; // the same phone number is the same customer
  return insert_('Customers', { name: name, phones: phone, addresses: '', opening_balance: 0, note: '', active: true, created_at: now_() });
}
function serviceSalesStaff_(u) { return u.role === 'sales' && can_(u, 'service'); }
function repairTechnician_(id, keepId, service) {
  if (!id) return null;
  var u = all_('Users').filter(function (x) { return x.id === id && x.active; })[0];
  if (!u) fail_('Technician not found');
  if (service && serviceSalesStaff_(u)) return u;
  if (u.role !== 'technician' && u.id !== keepId) fail_(u.name + ' is not a Technician — add technicians in Users & Roles');
  return u;
}
/** SMS to the technician who was just given the job (if SMS is on and the technician has a number). */
function repairTechSms_(r, tech) {
  if (!tech || !smsOn_('repair_tech')) return null;
  if (!tech.phone) return { ok: false, status: 'skipped', response: tech.name + ' has no phone number (Users & Roles)' };
  var msg = smsMessage_('sms_technician_template', { technician: tech.name, job: r.job_no, device: r.device, problem: r.problem, name: r.customer_name, phone: r.phone, shop: getSetting_('shop_name') });
  if (!String(msg).trim()) return null;
  try { return sendSms_(tech.phone, msg); } catch (e) { return { ok: false, status: 'failed', response: String(e.message || e) }; }
}
function repairAdvance_(r, amount, accountId, user, customer) {
  var amt = round_(amount); if (amt <= 0) return 0;
  customerPayment_({ customer_id: customer.id, amount: amt, account_id: accountId, note: 'Repair advance ' + r.job_no }, user);
  return amt;
}
/** Staff and accounts the repair page needs (also for staff without the users or accounts permissions). */
function repairsMeta_(p, user) {
  var allowed = accountScope_(user);
  return {
    today: today_(),
    technicians: all_('Users').filter(function (u) { return u.active && u.role === 'technician'; }).map(function (u) { return { id: u.id, name: u.name, phone: u.phone || '' }; }),
    accounts: all_('Accounts').filter(function (a) { return a.active && allowed(a.id); }).map(function (a) { return { id: a.id, name: a.name, type: a.type }; }),
    statuses: REPAIR_STATUSES
  };
}
function repairsList_(p, user) {
  var q = String(p.q || '').toLowerCase(), sales = indexBy_(all_('Sales')), own = user && !can_(user, 'repairs.all');
  return all_('Repairs').filter(function (r) {
    if (isServiceJob_(r) || !branchSees_('Repairs', r.id)) return false;
    if (own && r.technician_id !== user.id) return false;
    if (p.status && repairStatusOf_(r) !== p.status) return false;
    if (p.technician_id && r.technician_id !== p.technician_id) return false;
    if (!inRange_(r.date, p.from, p.to)) return false;
    if (q && [r.job_no, r.customer_name, r.phone, r.device, r.serial, r.problem, r.invoice_no].join(' ').toLowerCase().indexOf(q) < 0) return false;
    return true;
  }).sort(function (a, b) { return b._row - a._row; }).map(function (r) { return repairOut_(r, sales); });
}
function repairGet_(p, user) {
  var r = repairRow_(p.id);
  if (user && !can_(user, 'repairs.all') && r.technician_id !== user.id) fail_('This repair job is not yours');
  return repairOut_(r, indexBy_(all_('Sales')));
}
/** New job card, or changes to an open one (customer is fixed once the job exists). */
function repairSave_(p, user) {
  var open = p.id ? repairRow_(p.id) : null;
  if (open && !repairOpen_(open)) fail_('Job ' + open.job_no + ' is ' + repairStatusOf_(open) + ' and can no longer be changed');
  var device = String(p.device || '').trim(), problem = String(p.problem || '').trim();
  if (!device) fail_('Device is required');
  if (!problem) fail_('Problem is required');
  var technicianId = open && p.technician_id === undefined ? open.technician_id : p.technician_id;
  var tech = repairTechnician_(technicianId, open ? open.technician_id : '');
  if (!tech) fail_('Technician is required');
  var charge = round_(p.charge); if (charge < 0) fail_('Repair charge cannot be negative');
  var estimate = round_(p.estimate); if (estimate < 0) fail_('Estimate cannot be negative');
  var parts = repairPartsClean_(p.parts, p.id);
  requirePartPricePermission_(parts, open, user);
  var fields = {
    device: device, serial: String(p.serial || '').trim(), problem: problem, accessories: String(p.accessories || '').trim(),
    technician_id: tech ? tech.id : '', technician_name: tech ? tech.name : '', estimate: estimate, charge: charge,
    parts: parts, note: String(p.note || '').trim(), updated_at: now_()
  };
  var addAmt = round_(p.advance), log;
  if (p.id) {
    var r = open;
    var cust = all_('Customers').filter(function (c) { return c.id === r.customer_id; })[0]; if (!cust) fail_('Customer of this job not found');
    log = repairLog_(r);
    var note = [];
    if (r.technician_id !== fields.technician_id) note.push('Technician: ' + (fields.technician_name || 'none'));
    var got = repairAdvance_(r, addAmt, p.account_id, user, cust);
    if (got) { fields.advance = round_(num_(r.advance) + got); note.push('Advance +' + got); }
    var newTech = tech && r.technician_id !== tech.id;
    log.push({ ts: now_(), status: repairStatusOf_(r), note: note.join(' · ') || 'Job updated', user: user.name });
    fields.log = log;
    var upd = update_('Repairs', r.id, fields);
    audit_(user, 'repair_update', r.job_no);
    var outU = repairOut_(upd);
    outU.tech_sms = newTech && p.send_tech_sms !== false ? repairTechSms_(upd, tech) : null;
    return outU;
  }
  var customer = repairCustomer_(p, user);
  var customerName = String(customer.name || '').trim();
  var phone = parseList_(customer.phones)[0] || String(p.phone || '').trim();
  if (!customerName) fail_('Customer name is required');
  if (!phone) fail_('Customer phone is required');
  var row = Object.assign({
    job_no: nextNo_('seq_repair', 'JOB-'), date: today_(), customer_id: customer.id, customer_name: customerName,
    phone: phone, advance: 0, status: 'Received',
    sale_id: '', invoice_no: '', ready_date: '', delivered_date: '', cancel_reason: '', user: user.name, created_at: now_()
  }, fields);
  row.log = [{ ts: now_(), status: 'Received', note: 'Device received' + (row.technician_name ? ' · Technician: ' + row.technician_name : ''), user: user.name }];
  var ins = insert_('Repairs', row);
  var adv = repairAdvance_(ins, addAmt, p.account_id, user, customer);
  if (adv) {
    var lg = repairLog_(ins); lg.push({ ts: now_(), status: 'Received', note: 'Advance ' + adv, user: user.name });
    ins = update_('Repairs', ins.id, { advance: adv, log: lg });
  }
  audit_(user, 'repair_create', ins.job_no);
  var outN = repairOut_(ins);
  outN.tech_sms = tech && p.send_tech_sms !== false ? repairTechSms_(ins, tech) : null;
  return outN;
}
/**
 * The technician's result: Completed (the customer may get an SMS) or Failed (a report is required),
 * or back to Received. Completed and Failed put an alert on the admins' dashboard until one of them presses Seen.
 */
function repairStatus_(p, user) {
  var r = repairRow_(p.id), to = p.status === 'Ready' ? 'Completed' : p.status, from = repairStatusOf_(r);
  if (['Received', 'Completed', 'Failed'].indexOf(to) < 0) fail_('Use Deliver or Cancel for that');
  if (!repairOpen_(r)) fail_('Job ' + r.job_no + ' is ' + from);
  if (from === to) fail_('Job ' + r.job_no + ' is already ' + from);
  var note = String(p.note || '').trim();
  if (to === 'Failed' && !note) fail_('Write why the repair failed (the report the admin will see)');
  var log = repairLog_(r);
  log.push({ ts: now_(), status: to, note: note || (to === 'Completed' ? 'Repair completed' : 'Back to work'), user: user.name });
  var patch = { status: to, log: log, updated_at: now_() };
  if (to === 'Received') { patch.ready_date = ''; patch.result_note = ''; patch.result_by = ''; patch.result_at = ''; patch.alert_seen = false; patch.alert_seen_by = ''; }
  else { patch.ready_date = today_(); patch.result_note = note; patch.result_by = user.name; patch.result_at = now_(); patch.alert_seen = false; patch.alert_seen_by = ''; }
  var upd = update_('Repairs', r.id, patch);
  audit_(user, 'repair_' + to.toLowerCase(), r.job_no);
  var out = repairOut_(upd), sms = null;
  if (to === 'Completed' && p.send_sms !== false && smsOn_('repair_done') && r.phone) {
    var msg = smsMessage_('sms_repair_template', { name: r.customer_name, device: r.device, job: r.job_no, shop: getSetting_('shop_name'), total: smsAmt_(out.total), advance: smsAmt_(r.advance), due: smsAmt_(out.due) });
    if (String(msg).trim()) {
      try { sms = sendSms_(r.phone, msg); } catch (e) { sms = { ok: false, status: 'failed', response: String(e.message || e) }; }
      // the same message to the admin / manager numbers set on the Repair completed card (optional, up to 20)
      var staffNos = smsAdminNumbers_('sms_repair_done_numbers').filter(function (n) { return phoneKey_(n) !== phoneKey_(r.phone); });
      if (staffNos.length) out.sms_staff = smsToAll_(staffNos, msg);
    }
  }
  out.sms = sms;
  return out;
}
/** Admins: the dashboard alert for a Completed / Failed job was read. */
function repairSeen_(p, user) {
  if (user.role !== 'admin') fail_('Only an admin can mark a repair alert as seen');
  var r = repairRow_(p.id);
  var upd = update_('Repairs', r.id, { alert_seen: true, alert_seen_by: user.name });
  return repairOut_(upd);
}
/** Dashboard alerts for admins: jobs the technician marked Completed or Failed that no admin has marked Seen. */
function repairAlerts_() {
  return all_('Repairs').filter(function (r) { var s = repairStatusOf_(r); return !isServiceJob_(r) && (s === 'Completed' || s === 'Failed') && !r.alert_seen && branchSees_('Repairs', r.id); })
    .sort(function (a, b) { return String(b.result_at || b.updated_at).localeCompare(String(a.result_at || a.updated_at)) || String(b.job_no).localeCompare(String(a.job_no)); })
    .map(function (r) {
      var o = repairOut_(r);
      return { id: o.id, job_no: o.job_no, status: o.status, device: o.device, problem: o.problem, customer_name: o.customer_name, phone: o.phone,
        technician_name: o.technician_name, result_note: o.result_note || '', result_by: o.result_by || '', result_at: o.result_at || o.updated_at, total: o.total, due: o.due };
    });
}
/** The one service product that carries repair charges on invoices (made the first time it is needed). */
function repairServiceProduct_() { return serviceProductNamed_(REPAIR_SERVICE_NAME, 'Charges for repair jobs'); }
/** A service product (no stock) with this exact name, made the first time it is needed. */
function serviceProductNamed_(name, description) {
  var pr = all_('Products').filter(function (x) { return isService_(x) && x.name === name; })[0];
  if (pr) { if (!pr.active) pr = update_('Products', pr.id, { active: true }); return pr; }
  return insert_('Products', { sku: '', barcode: '', name: name, category_id: '', subcategory_id: '', brand_id: '', unit: 'pcs', roll_length: 0, cost_price: 0, sale_price: 0, wholesale_price: 0, stock: 0, low_stock: 0, has_warranty: false, warranty_type: '', warranty_days: 0, active: true, created_at: now_(), service: true, description: description || '' });
}
function jobDiscount_(value, total) {
  var discount = Number(value === undefined || value === '' ? 0 : value);
  if (!isFinite(discount) || discount < 0 || round_(discount) > total) fail_('Discount must be between zero and the job total');
  return round_(discount);
}
/** Hand the device back: a sale invoice for the parts and the charge; the advance is used as credit. */
function repairDeliver_(p, user) { return inDocumentBranch_('Repairs', p.id, function () { return repairDeliver_In_(p, user); }); }
function repairDeliver_In_(p, user) {
  need_(user, 'pos'); // Handover creates a sale and can collect money or discount stock.
  var r = repairRow_(p.id);
  if (!repairOpen_(r)) fail_('Job ' + r.job_no + ' is ' + repairStatusOf_(r));
  var cust = all_('Customers').filter(function (c) { return c.id === r.customer_id; })[0]; if (!cust) fail_('Customer of this job not found');
  var parts = repairParts_(r), items = parts.map(function (x) { return { product_id: x.product_id, qty: x.qty, price: x.price, serials: x.serials }; });
  if (num_(r.charge) > 0) items.push({ product_id: repairServiceProduct_().id, qty: 1, price: num_(r.charge) });
  var sale = null, log = repairLog_(r);
  if (items.length) {
    var total = round_(sum_(items, function (x) { return round_(num_(x.qty) * num_(x.price)); }));
    var discount = jobDiscount_(p.discount, total);
    var avail = Math.max(-(customerBalances_()[cust.id] || 0), 0);
    var credit = round_(Math.min(num_(r.advance), avail, total - discount));
    if (p.expected_credit !== undefined) {
      if (!isFinite(Number(p.expected_credit)) || Number(p.expected_credit) < 0 || Math.abs(Number(p.expected_credit) - credit) > 0.005)
        fail_('Customer advance changed. Reopen delivery to check the available advance and payment');
    } else if (credit + 0.005 < Math.min(num_(r.advance), total - discount)) {
      fail_('Customer advance is no longer fully available. Reopen delivery to check the payment');
    }
    _mem.__repairDelivery = r.id;
    try { sale = saleCreate_({
      customer_id: cust.id, items: items, discount: discount, payments: p.payments || [], credit_used: credit,
      next_payment_date: p.next_payment_date, note: 'Repair ' + r.job_no + ' · ' + r.device, send_sms: false
    }, user); } finally { delete _mem.__repairDelivery; }
  }
  log.push({ ts: now_(), status: 'Delivered', note: sale ? 'Invoice ' + sale.sale.invoice_no : 'Delivered without charge', user: user.name });
  var upd = update_('Repairs', r.id, { status: 'Delivered', delivered_date: today_(), sale_id: sale ? sale.sale.id : '', invoice_no: sale ? sale.sale.invoice_no : '', log: log, updated_at: now_() });
  audit_(user, 'repair_deliver', r.job_no);
  var out = repairOut_(upd, indexBy_(all_('Sales')));
  out.sale = sale ? sale.sale : null;
  out.invoice = sale; // the full invoice (items, customer) for printing, also for staff without the POS permission
  return out;
}
/** Cancel an open job. The advance is paid back from an account, or stays on the customer's account as credit. */
function repairCancel_(p, user) {
  var r = repairRow_(p.id);
  if (!repairOpen_(r)) fail_('Job ' + r.job_no + ' is ' + repairStatusOf_(r));
  var reason = String(p.reason || '').trim(); if (!reason) fail_('Write why the job is cancelled');
  var log = repairLog_(r), note = reason;
  if (num_(r.advance) > 0 && p.refund_account_id) {
    need_(user, 'customers'); // Cash refunds require customer-account permission.
    var available = round_(Math.max(-(customerBalances_()[r.customer_id] || 0), 0));
    if (num_(r.advance) > available + 0.005) fail_('Repair advance is no longer fully available. Keep it on the customer account; available credit is ' + available);
    customerPayment_({ customer_id: r.customer_id, amount: num_(r.advance), account_id: p.refund_account_id, direction: 'pay', note: 'Repair advance returned ' + r.job_no }, user);
    note += ' · Advance ' + num_(r.advance) + ' returned';
  } else if (num_(r.advance) > 0) note += ' · Advance ' + num_(r.advance) + ' kept on the customer account';
  log.push({ ts: now_(), status: 'Cancelled', note: note, user: user.name });
  var upd = update_('Repairs', r.id, { status: 'Cancelled', cancel_reason: reason, log: log, updated_at: now_() });
  audit_(user, 'repair_cancel', { job: r.job_no, reason: reason });
  return repairOut_(upd);
}

/* ============================================================================
 *  10c. SERVICE JOBS  (field work: CC camera installation, new internet connection …)
 *  Kept in the Repairs table and told apart by the number (SRV-…), so stock reservations, customer checks and the
 *  invoice work exactly like repair jobs. Columns used: device = service type name, serial = service type id,
 *  problem = work details, accessories = work address, charge = service charge, parts = products the technician took.
 *  Pending → Work done (by the technician; an SMS goes to the numbers in Settings → SMS settings) → Completed (the admin sets
 *  what was used and what came back; an invoice is made) — or Cancelled. Products taken are reserved until then.
 * ========================================================================== */
var SERVICE_PREFIX = 'SRV-';
var SERVICE_STATUSES = ['Pending', 'Work done', 'Completed', 'Cancelled'];
var SERVICE_OPEN = ['Pending', 'Work done'];
var DEFAULT_SERVICE_TECH_SMS = '{technician}, new service job {job}: {service}. {details}. Customer {name} {phone}. Address: {address}. {shop}';
var DEFAULT_SERVICE_CUSTOMER_SMS = 'Dear {name}, your service {job} ({service}) has been assigned to our technician {technician}. For any help, contact the technician at {tech_phone}. Thank you for choosing {shop}!';
var DEFAULT_SERVICE_DONE_SMS = 'Service {job} is done: {service} for {name} {phone} by {technician}. {note}';
function isServiceJob_(r) { return String(r && r.job_no || '').indexOf(SERVICE_PREFIX) === 0; }
function serviceTypes_() { var v = null; try { v = JSON.parse(getSetting_('service_types', '[]')); } catch (e) {} return Array.isArray(v) ? v : []; }
function serviceRow_(id, user) {
  var r = all_('Repairs').filter(function (x) { return x.id === id && isServiceJob_(x); })[0];
  if (!r) fail_('Service job not found');
  branchRequire_('Repairs', r.id);
  if (user && !can_(user, 'service.all') && r.technician_id !== user.id) fail_('This service job is not yours');
  return r;
}
function serviceManager_(user) { if (user.role === 'technician') fail_('Only an admin or manager can do this'); }
// Visit plans live in the append-only job history, never in the invoice or stock fields.
function serviceVisit_(r) {
  if (r.status !== 'Pending') return null;
  var log = repairLog_(r);
  for (var i = log.length - 1; i >= 0; i--) {
    if (log[i].status === 'Work done') break;
    if (log[i].visit_date) return { date: log[i].visit_date, time: log[i].visit_time || '' };
  }
  return null;
}
function serviceOut_(r, sales) {
  var o = repairOut_(r, sales);
  o.next_visit = serviceVisit_(r);
  o.service = r.device; o.type_id = r.serial; o.details = r.problem; o.address = r.accessories;
  return o;
}
/** What the Service page needs: the service types, technicians and accounts. */
function servicesMeta_(p, user) {
  var all = serviceTypes_(), allowed = accountScope_(user);
  return {
    today: today_(), statuses: SERVICE_STATUSES, manage: user.role !== 'technician', admin: user.role === 'admin',
    types: user.role === 'admin' ? all : all.filter(function (t) { return t.active !== false; }),
    technicians: all_('Users').filter(function (u) { return u.active && (u.role === 'technician' || serviceSalesStaff_(u)); }).map(function (u) { return { id: u.id, name: u.name, phone: u.phone || '' }; }),
    accounts: user.role === 'technician' ? [] : all_('Accounts').filter(function (a) { return a.active && allowed(a.id); }).map(function (a) { return { id: a.id, name: a.name, type: a.type }; })
  };
}
/** Admin: add or change a service type (name and the usual charge). A type in use can be switched off, not deleted. */
function serviceTypeSave_(p, user) {
  if (user.role !== 'admin') fail_('Only an admin can change the service types');
  var name = String(p.name || '').replace(/\s+/g, ' ').trim().slice(0, 80); if (!name) fail_('Write the service name');
  var charge = round_(p.charge); if (!(charge >= 0)) fail_('The charge cannot be negative');
  var list = serviceTypes_(), same = list.filter(function (t) { return t.name.toLowerCase() === name.toLowerCase() && t.id !== p.id; })[0];
  if (same) fail_('"' + same.name + '" is already in the list');
  if (p.id) {
    var t = list.filter(function (x) { return x.id === p.id; })[0]; if (!t) fail_('Service type not found');
    t.name = name; t.charge = charge; t.active = p.active !== false;
  } else {
    if (list.length >= 300) fail_('Too many service types');
    list.push({ id: uid_(), name: name, charge: charge, active: true });
  }
  setSetting_('service_types', JSON.stringify(list));
  audit_(user, 'service_type_save', { name: name, charge: charge });
  return list;
}
function serviceTypeDelete_(p, user) {
  if (user.role !== 'admin') fail_('Only an admin can change the service types');
  var list = serviceTypes_(), t = list.filter(function (x) { return x.id === p.id; })[0]; if (!t) fail_('Service type not found');
  if (all_('Repairs').some(function (r) { return isServiceJob_(r) && r.serial === t.id; })) fail_('"' + t.name + '" has service jobs. Switch it off instead of deleting');
  setSetting_('service_types', JSON.stringify(list.filter(function (x) { return x.id !== t.id; })));
  audit_(user, 'service_type_delete', t.name);
  return serviceTypes_();
}
function servicesList_(p, user) {
  var q = String(p.q || '').toLowerCase(), sales = indexBy_(all_('Sales'));
  return all_('Repairs').filter(function (r) {
    if (!isServiceJob_(r) || !branchSees_('Repairs', r.id)) return false;
    if (!can_(user, 'service.all') && r.technician_id !== user.id) return false;
    if (p.status && r.status !== p.status) return false;
    if (p.technician_id && r.technician_id !== p.technician_id) return false;
    if (!inRange_(r.date, p.from, p.to)) return false;
    if (q && [r.job_no, r.customer_name, r.phone, r.device, r.problem, r.accessories, r.invoice_no, r.technician_name].join(' ').toLowerCase().indexOf(q) < 0) return false;
    return true;
  }).sort(function (a, b) { return b._row - a._row; }).map(function (r) { return serviceOut_(r, sales); });
}
function serviceGet_(p, user) {
  var job = serviceOut_(serviceRow_(p.id, user), indexBy_(all_('Sales')));
  if (job.customer_id && user.role !== 'technician' && can_(user, 'pos')) {
    job.available_advance = round_(Math.max(-(customerBalances_()[job.customer_id] || 0), 0));
  }
  return job;
}
function serviceCustomer_(p) {
  if (p.customer_id) {
    var c = all_('Customers').filter(function (x) { return x.id === p.customer_id && x.active; })[0];
    if (!c) fail_('Customer not found');
    return c;
  }
  var name = String(p.customer_name || '').trim(), phone = String(p.phone || '').trim();
  if (!name) fail_('Customer name is required');
  if (!phone) fail_('Customer phone is required');
  var same = customerByPhone_(phone);
  if (same) return same; // the same phone number is the same customer
  return insert_('Customers', { name: name, phones: phone, addresses: String(p.address || '').trim(), opening_balance: 0, note: '', active: true, created_at: now_() });
}
/** SMS to the technician given the job: what to do, the customer, number and address. */
function serviceTechSms_(r, tech) {
  if (!tech || !smsOn_('service_tech')) return null;
  if (!tech.phone) return { ok: false, status: 'skipped', response: tech.name + ' has no phone number (Users & Roles)' };
  var msg = fillTpl_(getSetting_('sms_service_tech_template') || DEFAULT_SERVICE_TECH_SMS, { technician: tech.name, job: r.job_no, service: r.device, details: r.problem,
    name: r.customer_name, phone: r.phone, address: r.accessories, shop: getSetting_('shop_name') }, 'raw');
  if (!String(msg).trim()) return null;
  try { return sendSms_(tech.phone, msg); } catch (e) { return { ok: false, status: 'failed', response: String(e.message || e) }; }
}
/** SMS to the customer when a technician is given their service job: who is coming and how to reach them. */
function serviceCustomerSms_(r, tech) {
  if (!tech || !smsOn_('service_customer')) return null;
  if (!r.phone) return { ok: false, status: 'skipped', response: 'The customer has no phone number' };
  if (!tech.phone) return { ok: false, status: 'skipped', response: tech.name + ' has no phone number (Users & Roles), so the customer was not told' };
  var shop = getSetting_('shop_name');
  var msg = fillTpl_(getSetting_('sms_service_customer_template') || DEFAULT_SERVICE_CUSTOMER_SMS, { name: r.customer_name, job: r.job_no, service: r.device, details: r.problem,
    address: r.accessories, technician: tech.name, tech_phone: tech.phone, shop: shop, shop_phone: getSetting_('shop_phone') }, 'raw');
  if (!String(msg).trim()) return null;
  try { return sendSms_(r.phone, msg); } catch (e) { return { ok: false, status: 'failed', response: String(e.message || e) }; }
}
/** New service job, or changes to an open one (the customer is fixed once the job exists). */
function serviceSave_(p, user) {
  serviceManager_(user);
  var open = p.id ? serviceRow_(p.id) : null;
  if (open && !repairOpen_(open)) fail_('Service ' + open.job_no + ' is ' + open.status + ' and can no longer be changed');
  var type = serviceTypes_().filter(function (t) { return t.id === p.type_id; })[0];
  if (!type) fail_('Choose the service');
  if (type.active === false && !(open && open.serial === type.id)) fail_('"' + type.name + '" is switched off in the service list');
  var details = String(p.details || '').trim(); if (!details) fail_('Write what work is to be done');
  var address = String(p.address || '').trim();
  var tech = repairTechnician_(p.technician_id, open ? open.technician_id : '', true);
  var charge = round_(p.charge); if (!(charge >= 0)) fail_('The service charge cannot be negative');
  var parts = repairPartsClean_(p.parts, p.id);
  requirePartPricePermission_(parts, open, user);
  var fields = { device: type.name, serial: type.id, problem: details, accessories: address, technician_id: tech ? tech.id : '', technician_name: tech ? tech.name : '',
    charge: charge, estimate: charge, parts: parts, note: String(p.note || '').trim(), updated_at: now_() };
  if (open) {
    var log = repairLog_(open), newTech = tech && open.technician_id !== tech.id;
    log.push({ ts: now_(), status: open.status, note: newTech ? 'Given to ' + tech.name : 'Job updated', user: user.name });
    fields.log = log;
    var upd = update_('Repairs', open.id, fields);
    audit_(user, 'service_update', open.job_no);
    var outU = serviceOut_(upd); outU.tech_sms = newTech && p.send_tech_sms !== false ? serviceTechSms_(upd, tech) : null;
    outU.customer_sms = newTech && p.send_customer_sms !== false ? serviceCustomerSms_(upd, tech) : null;
    return outU;
  }
  var customer = serviceCustomer_(p);
  if (!address) { address = String(customer.addresses || '').split('|')[0].trim(); fields.accessories = address; }
  if (!address) fail_('Write the address where the work is');
  var row = Object.assign({
    job_no: nextNo_('seq_service', SERVICE_PREFIX), date: today_(), customer_id: customer.id, customer_name: customer.name,
    phone: parseList_(customer.phones)[0] || String(p.phone || '').trim(), advance: 0, status: 'Pending',
    sale_id: '', invoice_no: '', ready_date: '', delivered_date: '', cancel_reason: '', user: user.name, created_at: now_(), alert_seen: true
  }, fields);
  row.log = [{ ts: now_(), status: 'Pending', note: 'Service created' + (tech ? ' · Given to ' + tech.name : ''), user: user.name }];
  var ins = insert_('Repairs', row);
  audit_(user, 'service_create', ins.job_no);
  var outN = serviceOut_(ins); outN.tech_sms = tech && p.send_tech_sms !== false ? serviceTechSms_(ins, tech) : null;
  outN.customer_sms = tech && p.send_customer_sms !== false ? serviceCustomerSms_(ins, tech) : null;
  return outN;
}
/** The technician (or an admin / manager) says the work is done; an SMS goes to the numbers in Settings → SMS.
 *  An admin or manager can also send it back to Pending. */
function serviceStatus_(p, user) {
  var r = serviceRow_(p.id, user), to = p.status;
  if (to === 'Progress') {
    if (r.status !== 'Pending') fail_('Only pending jobs can receive updates');
    var kind = p.activity, date = String(p.visit_date || ''), time = String(p.visit_time || '');
    if (['Customer contacted', 'Rescheduled', 'Could not complete'].indexOf(kind) < 0) fail_('Choose an update');
    if (kind === 'Rescheduled' && !date) fail_('Choose the new visit date');
    if (date && (!isDate_(date) || date < today_())) fail_('Choose today or a future date');
    if (time && (!date || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) fail_('Check the visit date and time');
    var text = String(p.note || '').trim();
    if (text.length > 300) fail_('Use up to 300 characters for the note');
    var history = repairLog_(r), stamp = now_();
    history.push({ ts: stamp, user: user.name, user_id: user.id, status: 'Pending', activity: kind, note: text, visit_date: date, visit_time: time });
    var saved = update_('Repairs', r.id, { log: history, updated_at: stamp });
    audit_(user, 'service_progress', { job: r.job_no, activity: kind, visit_date: date, visit_time: time });
    return serviceOut_(saved);
  }
  if (to !== 'Work done' && to !== 'Pending') fail_('Use Complete or Cancel for that');
  if (!repairOpen_(r)) fail_('Service ' + r.job_no + ' is ' + r.status);
  if (r.status === to) fail_('Service ' + r.job_no + ' is already ' + to);
  if (to === 'Pending') serviceManager_(user);
  var note = String(p.note || '').trim().slice(0, 300), log = repairLog_(r);
  log.push({ ts: now_(), status: to, note: note || (to === 'Work done' ? 'Work done' : 'Back to pending'), user: user.name });
  var patch = { status: to, log: log, updated_at: now_() };
  if (to === 'Work done') { patch.ready_date = today_(); patch.result_note = note; patch.result_by = user.name; patch.result_at = now_(); patch.alert_seen = false; patch.alert_seen_by = ''; }
  else { patch.ready_date = ''; patch.result_note = ''; patch.result_by = ''; patch.result_at = ''; patch.alert_seen = true; }
  var upd = update_('Repairs', r.id, patch);
  audit_(user, to === 'Work done' ? 'service_done' : 'service_reopen', r.job_no);
  var out = serviceOut_(upd);
  if (to === 'Work done') out.sms = serviceDoneSms_(upd, note);
  return out;
}
function serviceDoneSms_(r, note) {
  if (!smsOn_('service_done')) return null;
  var numbers = smsAdminNumbers_('sms_service_done_numbers');
  if (!numbers.length) return { ok: false, status: 'skipped', response: 'No number for "service done" SMS in Settings → SMS settings' };
  var msg = fillTpl_(getSetting_('sms_service_done_template') || DEFAULT_SERVICE_DONE_SMS, { job: r.job_no, service: r.device, name: r.customer_name, phone: r.phone,
    address: r.accessories, technician: r.technician_name || r.result_by || '', note: note || '', shop: getSetting_('shop_name') }, 'raw');
  return smsToAll_(numbers, msg);
}
/** Complete: what was used stays on the job (the rest goes back to stock) and becomes a normal sale invoice
 *  together with the service charge. */
function serviceComplete_(p, user) { return inDocumentBranch_('Repairs', p.id, function () { return serviceComplete_In_(p, user); }); }
function serviceComplete_In_(p, user) {
  serviceManager_(user); need_(user, 'pos'); // the invoice can collect money and discount
  var r = serviceRow_(p.id);
  if (!repairOpen_(r)) fail_('Service ' + r.job_no + ' is ' + r.status);
  var cust = all_('Customers').filter(function (c) { return c.id === r.customer_id; })[0]; if (!cust) fail_('Customer of this service not found');
  var taken = repairParts_(r), byId = {}; taken.forEach(function (x) { byId[x.product_id] = x; });
  var used = [], back = [];
  (Array.isArray(p.used) ? p.used : []).forEach(function (u) { if (!byId[u.product_id]) fail_('That product was not taken for this service'); });
  taken.forEach(function (x) {
    var u = (Array.isArray(p.used) ? p.used : []).filter(function (y) { return y.product_id === x.product_id; })[0];
    var qty = u ? num_(u.qty) : num_(x.qty), took = splitSerials_(x.serials), sers = took;
    if (!(qty >= 0) || qty > num_(x.qty) + 1e-9) fail_('Used quantity of ' + x.name + ' must be between 0 and ' + x.qty);
    if (took.length) {
      sers = u && u.serials !== undefined ? splitSerials_(u.serials) : took;
      sers.forEach(function (sn) { if (took.indexOf(sn) < 0) fail_('Serial ' + sn + ' was not taken for ' + x.name); });
      qty = sers.length;
    }
    if (qty > 1e-9) used.push(Object.assign({}, x, { qty: round_(qty, 4), serials: sers.join(',') }));
    if (num_(x.qty) - qty > 1e-9) back.push(round_(num_(x.qty) - qty, 4) + ' ' + (x.unit || 'pcs') + ' ' + x.name);
  });
  var charge = p.charge === undefined || p.charge === '' ? num_(r.charge) : round_(p.charge); if (!(charge >= 0)) fail_('The service charge cannot be negative');
  var items = used.map(function (x) { return { product_id: x.product_id, qty: x.qty, price: x.price, serials: x.serials }; });
  if (charge > 0) items.push({ product_id: serviceProductNamed_(r.device, 'Service charge').id, qty: 1, price: charge });
  var discount = jobDiscount_(p.discount, round_(sum_(items, function (x) { return round_(x.qty * x.price); })));
  var log = repairLog_(r), sale = null;
  update_('Repairs', r.id, { parts: used, charge: charge }); // what came back is no longer reserved
  if (items.length) {
    _mem.__repairDelivery = r.id;
    try { sale = saleCreate_({ customer_id: cust.id, items: items, discount: discount, payments: p.payments || [], credit_used: p.credit_used,
      next_payment_date: p.next_payment_date, note: 'Service ' + r.job_no + ' · ' + r.device, send_sms: false }, user); } finally { delete _mem.__repairDelivery; }
  }
  log.push({ ts: now_(), status: 'Completed', note: (sale ? 'Invoice ' + sale.sale.invoice_no : 'Completed without charge') + (back.length ? ' · Back to stock: ' + back.join(', ') : ''), user: user.name });
  var upd = update_('Repairs', r.id, { status: 'Completed', delivered_date: today_(), sale_id: sale ? sale.sale.id : '', invoice_no: sale ? sale.sale.invoice_no : '', log: log, alert_seen: true, updated_at: now_() });
  audit_(user, 'service_complete', r.job_no);
  var out = serviceOut_(upd, indexBy_(all_('Sales')));
  out.sale = sale ? sale.sale : null; out.invoice = sale; out.returned = back;
  return out;
}
function serviceCancel_(p, user) {
  serviceManager_(user);
  var r = serviceRow_(p.id);
  if (!repairOpen_(r)) fail_('Service ' + r.job_no + ' is ' + r.status);
  var reason = String(p.reason || '').trim(); if (!reason) fail_('Write why the service is cancelled');
  var log = repairLog_(r); log.push({ ts: now_(), status: 'Cancelled', note: reason + (repairParts_(r).length ? ' · Products back to stock' : ''), user: user.name });
  var upd = update_('Repairs', r.id, { status: 'Cancelled', cancel_reason: reason, log: log, alert_seen: true, updated_at: now_() });
  audit_(user, 'service_cancel', { job: r.job_no, reason: reason });
  return serviceOut_(upd);
}

/* ============================================================================
 *  11. BOOTSTRAP  (one call loads everything the UI needs)
 * ========================================================================== */
function bootstrap_(p, user) {
  var settings = settingsGet_({}, user);
  var accounts = ['accounts', 'pos', 'expenses', 'purchase', 'suppliers', 'customers', 'collect'].some(function (perm) { return can_(user, perm); }) ? accountsList_().filter(function (a) { return a.active; }) : [];
  var fixedB = branchFixed_(user), ab = fixedB ? accountBranches_() : {};
  if (fixedB) accounts = accounts.filter(function (a) { return !ab[a.id] || ab[a.id] === fixedB; });
  if (!can_(user, 'accounts')) accounts = accounts.map(function (a) { return { id: a.id, name: a.name, type: a.type, active: a.active }; });
  var cats = all_('Categories').map(function (c) { return { id: c.id, name: c.name, parent_id: c.parent_id }; });
  return {
    user: pubUser_(user), perms: permsForUser_(user), permLabels: PERMS, apiCapabilities: API_CAPABILITIES,
    // What each staff role may do, as the server applies it (so the Role permissions screen starts from the real values).
    rolePerms: can_(user, 'users') ? rolePerms_() : undefined,
    settings: settings,
    accounts: accounts, categories: cats,
    brands: all_('Brands').map(function (b) { return { id: b.id, name: b.name }; }),
    warrantyPeriods: all_('WarrantyPeriods').map(function (w) { return { id: w.id, label: w.label, days: w.days }; }),
    units: units_().map(function (u) { return { id: u.id, name: u.name, label: u.label, decimal: u.decimal }; }),
    products: productsList_(user),
    customers: visibleCustomers_(user).filter(function (c) { return c.active; }),
    suppliers: can_(user, 'purchase') || can_(user, 'suppliers') ? visibleSuppliers_(user).filter(function (s) { return s.active; }) : [],
    serverTime: now_(), serverToday: today_(), branches: branchesInfo_(user)
  };
}
/* ============================================================================
 *  12. PURCHASES
 * ========================================================================== */
function splitSerials_(v) {
  return (Array.isArray(v) ? v : String(v || '').split(/[\n,]+/)).map(function (s) { return String(s).trim(); }).filter(Boolean);
}
function serialCaseMatch_(productId, serial) {
  var key = String(serial).trim().toLowerCase();
  var hits = all_('SerialItems').filter(function (s) { return s.product_id === productId && s.status !== 'cancelled' && String(s.serial).toLowerCase() === key; });
  // An old supplier return must not hide a later live copy of the same serial.
  return hits.filter(function (s) { return !serialGone_(s); }).pop() || hits.pop() || null;
}
/** Name of another product that already holds this serial (live, sold or faulty), so a scan can never mean two products. */
function serialOnOtherProduct_(productId, serial) {
  var key = String(serial).trim().toLowerCase();
  var hit = all_('SerialItems').filter(function (s) { return s.product_id !== productId && s.status !== 'cancelled' && !serialGone_(s) && String(s.serial).trim().toLowerCase() === key; })[0];
  if (!hit) return '';
  var pr = indexBy_(all_('Products'))[hit.product_id];
  return pr ? pr.name : 'another product';
}
function isSerialProduct_(pr) { return !pr.service && pr.has_warranty && pr.warranty_type === 'serial'; }

/* ---- IMEI (Settings → Shop → Shop type → "Mobile phone shop — use IMEI", setting imei_on) ----
 * A phone is a serial product whose serial number is its IMEI 1, so stock, sales, returns, exchanges and claims
 * work exactly as for any serial. The products set to "IMEI (mobile)" are listed in Settings 'imei_products', and
 * each phone's IMEI 2 is kept in Settings 'imei2_<product id>' = { IMEI 1: IMEI 2 }. Either IMEI finds the phone.
 * Turning imei_on off later keeps every IMEI already saved; only new products can no longer be set to IMEI. */
function imeiOn_() { return getSetting_('imei_on', '') === 'true'; }
function imeiProductIds_() {
  var out = {}, list = jsonSetting_('imei_products', []);
  (Array.isArray(list) ? list : []).forEach(function (id) { out[String(id)] = 1; });
  return out;
}
function isImeiProduct_(pr) { return !!pr && isSerialProduct_(pr) && !!imeiProductIds_()[pr.id]; }
function setImeiProduct_(id, on) {
  var ids = imeiProductIds_(), had = !!ids[id];
  if (had === !!on) return;
  if (on) ids[id] = 1; else delete ids[id];
  setSetting_('imei_products', JSON.stringify(Object.keys(ids)));
}
/** 15 digits whose last digit is the Luhn check digit (a single typing mistake never passes). */
function imeiValid_(v) {
  var s = String(v || ''); if (!/^\d{15}$/.test(s)) return false;
  var t = 0; for (var i = 0; i < 15; i++) { var d = Number(s[i]); if (i % 2) { d *= 2; if (d > 9) d -= 9; } t += d; }
  return t % 10 === 0;
}
/** Every saved pair: one = { IMEI 1: IMEI 2 }, two = { IMEI 2: IMEI 1 }. */
function imeiAll_() {
  if (_mem.__imei) return _mem.__imei;
  var one = {}, two = {}, m = settingsMap_();
  Object.keys(m).forEach(function (k) {
    if (k.indexOf('imei2_') !== 0) return;
    var x = {}; try { x = JSON.parse(m[k] || '{}') || {}; } catch (e) {}
    Object.keys(x).forEach(function (a) { if (x[a]) { one[a] = x[a]; two[x[a]] = a; } });
  });
  return (_mem.__imei = { one: one, two: two });
}
/** A scanned or typed IMEI 2 becomes the phone's IMEI 1 (its serial number); anything else is returned as given. */
function imeiResolve_(code) { var c = String(code || '').trim(); return imeiAll_().two[c] || c; }
/** { IMEI 1: IMEI 2 } for the serials given (only those that have an IMEI 2). */
function imeiPairs_(serials) {
  var one = imeiAll_().one, out = {};
  (serials || []).forEach(function (s) { s = String(s || '').trim(); if (one[s]) out[s] = one[s]; });
  return out;
}
/** A serial number still in use somewhere (anything but a cancelled purchase or a unit sent back to the supplier). */
function serialLive_(code) {
  var k = String(code || '').trim().toLowerCase();
  return all_('SerialItems').some(function (s) { return s.status !== 'cancelled' && !serialGone_(s) && String(s.serial).trim().toLowerCase() === k; });
}
/** Save the IMEI 2 of the phones of one product (an empty IMEI 2 removes it). Any older pair that used the same IMEI 2
 *  for another phone no longer in use is dropped, so either IMEI always finds one phone. */
function imeiSave_(productId, pairs) {
  var keys = Object.keys(pairs || {}); if (!keys.length) return;
  var m = settingsMap_(), taken = {};
  keys.forEach(function (a) { if (pairs[a]) taken[pairs[a]] = a; });
  Object.keys(m).forEach(function (k) {
    if (k.indexOf('imei2_') !== 0 || k === 'imei2_' + productId) return;
    var x = {}; try { x = JSON.parse(m[k] || '{}') || {}; } catch (e) { return; }
    var changed = false;
    Object.keys(x).forEach(function (a) { if ((taken[x[a]] && taken[x[a]] !== a) || pairs.hasOwnProperty(a)) { delete x[a]; changed = true; } });
    if (changed) setSetting_(k, JSON.stringify(x));
  });
  var own = jsonSetting_('imei2_' + productId, {});
  Object.keys(own).forEach(function (a) { if (taken[own[a]] && taken[own[a]] !== a) delete own[a]; });
  keys.forEach(function (a) { if (pairs[a]) own[a] = pairs[a]; else delete own[a]; });
  setSetting_('imei2_' + productId, JSON.stringify(own));
  delete _mem.__imei;
}
/** Make Purchase checks typed IMEIs as they are entered: which are already a phone in the shop (IMEI 1 or IMEI 2). */
function imeiCheck_(p) {
  var list = (Array.isArray(p.imeis) ? p.imeis : []).map(function (x) { return String(x || '').trim(); }).filter(Boolean).slice(0, 2000);
  var want = {}; list.forEach(function (x) { want[x] = 1; });
  var used = {}, names = indexBy_(all_('Products')), all = imeiAll_(), live = {};
  all_('SerialItems').forEach(function (sn) {
    if (sn.status === 'cancelled' || serialGone_(sn)) return;
    var k = String(sn.serial).trim(), pr = names[sn.product_id], label = pr ? pr.name : 'another product';
    live[k] = label;
    if (want[k]) used[k] = label;
  });
  Object.keys(want).forEach(function (x) { var a = all.two[x]; if (a && live[a] && !used[x]) used[x] = live[a] + ' (IMEI 2 of ' + a + ')'; });
  return { used: used };
}
/** Purchase of an IMEI phone: every IMEI 1 (the serial) and IMEI 2 is a real IMEI, none is entered twice, and none
 *  belongs to another phone in the shop. it.imei2 = { IMEI 1: IMEI 2 } (IMEI 2 may be empty for a single-SIM phone). */
function imeiCheckLine_(pr, sers, given, seen) {
  var all = imeiAll_(), pairs = {}, map = given && typeof given === 'object' && !Array.isArray(given) ? given : {};
  sers.forEach(function (a) {
    if (!imeiValid_(a)) fail_('IMEI ' + a + ' of ' + pr.name + ' is not a valid IMEI (15 digits; check for a typing mistake)');
    // Not sent (an older screen, or an edit that left the phone as it was): keep the IMEI 2 already saved for it.
    var b = String(map.hasOwnProperty(a) ? (map[a] == null ? '' : map[a]) : all.one[a] || '').trim();
    if (all.two[a] && all.two[a] !== a && serialLive_(all.two[a])) fail_('IMEI ' + a + ' is already the IMEI 2 of another phone in the shop (' + all.two[a] + ')');
    if (seen['imei|' + a]) fail_('IMEI ' + a + ' is entered twice in this purchase');
    seen['imei|' + a] = 1;
    if (b) {
      if (!imeiValid_(b)) fail_('IMEI 2 ' + b + ' of ' + pr.name + ' is not a valid IMEI (15 digits; check for a typing mistake)');
      if (b === a) fail_('IMEI 1 and IMEI 2 of a phone cannot be the same (' + a + ')');
      if (seen['imei|' + b]) fail_('IMEI ' + b + ' is entered twice in this purchase');
      seen['imei|' + b] = 1;
      if (serialLive_(b)) fail_('IMEI ' + b + ' is already in the shop as the IMEI 1 of another phone');
      var owner = all.two[b];
      if (owner && owner !== a && serialLive_(owner)) fail_('IMEI ' + b + ' is already the IMEI 2 of another phone in the shop (' + owner + ')');
    }
    pairs[a] = b;
  });
  return pairs;
}
/* ---- Buy back: the shop buys a used phone or serial item from a customer ----
 * The old sale stays as it was. The unit comes in as a purchase from the customer (number BB-…), into the
 * "<product> (Used)" product, at the price paid, which is its new cost; it can be sold again like any stock.
 * The row of the unit as it was sold becomes 'bought_back' (history only) and a new in-stock row starts.
 * Money: the customer's account gets the whole price (CustomerLedger credit). Cash paid now is a debit + an
 * AccountTxn out; whatever is not paid lowers their due first, then stays as their advance (used at the POS).
 * Details are kept in Settings 'bb_<purchase id>' (seller's address and NID, the cut, how it was paid). */
function bbGet_(id) { var o = jsonSetting_('bb_' + String(id || ''), null); return o && o.id ? o : null; }
function bbPut_(o) { setSetting_('bb_' + o.id, JSON.stringify(o)); return o; }
function bbAll_() {
  var m = settingsMap_(), out = [];
  Object.keys(m).forEach(function (k) { if (k.indexOf('bb_') === 0) { try { var o = JSON.parse(m[k]); if (o && o.id) out.push(o); } catch (e) {} } });
  return out;
}
function isBuyback_(pur) { return !!pur && (/^BB-/.test(String(pur.invoice_no || '')) || !!bbGet_(pur.id)); }
var BB_MODES = { cash: 1, due: 1, credit: 1, exchange: 1 };
/** "<name> (Used)": made the first time from the product, with its group, brand, unit, warranty and IMEI setting. */
function usedProduct_(pr, user) {
  if (/\(used\)\s*$/i.test(pr.name)) return pr;
  var name = pr.name + ' (Used)', found = all_('Products').filter(function (x) { return nameKey_(x.name) === nameKey_(name); })[0];
  if (found) {
    if (!isSerialProduct_(found)) fail_('"' + found.name + '" exists but has no serial tracking; turn on serial-based warranty for it first');
    return found;
  }
  var made = productSave_({ name: name, sku: pr.sku || '', barcode: '', category_id: pr.category_id || '', subcategory_id: pr.subcategory_id || '', brand_id: pr.brand_id || '',
    unit: pr.unit || 'pcs', has_warranty: true, warranty_type: 'serial', warranty_days: pr.warranty_days || 0, low_stock: 0,
    description: String(pr.description || '').slice(0, 480) }, user);
  if (isImeiProduct_(pr)) setImeiProduct_(made.id, true);
  return made;
}
/** What the shop knows of a scanned IMEI / serial: sold by this shop (who, when, for how much), in stock, or not known. */
function bbFind_(p, user) {
  var code = imeiResolve_(p.code), k = code.toLowerCase();
  if (!code) fail_('Scan or type the IMEI / serial number');
  var rows = all_('SerialItems').filter(function (s) { return s.status !== 'cancelled' && !serialGone_(s) && String(s.serial).trim().toLowerCase() === k; });
  var pmap = indexBy_(all_('Products')), two = imeiAll_().one;
  var live = rows.filter(function (s) { return s.status !== 'sold'; })[0];
  if (live) {
    var lp = pmap[live.product_id] || {};
    return { state: live.status === 'in_stock' ? 'in_stock' : 'busy', serial: live.serial, imei2: two[live.serial] || '', product: { id: lp.id, name: lp.name || '' }, status: live.status };
  }
  var rec = rows[rows.length - 1];
  if (!rec) return { state: 'outside', serial: code, imei2: '' };
  var pr = pmap[rec.product_id] || {}, sale = all_('Sales').filter(function (x) { return x.id === rec.sale_id; })[0];
  var si = sale ? all_('SaleItems').filter(function (i) { return i.sale_id === sale.id && i.product_id === rec.product_id && parseList_(i.serials).indexOf(rec.serial) >= 0; })[0] : null;
  var ratio = sale && num_(sale.subtotal) > 0 ? num_(sale.total) / num_(sale.subtotal) : 1;
  var cust = sale && sale.customer_id ? all_('Customers').filter(function (c) { return c.id === sale.customer_id; })[0] : null;
  return {
    state: 'sold', serial: rec.serial, imei2: two[rec.serial] || '', product: { id: pr.id, name: pr.name || '', imei: isImeiProduct_(pr), used: /\(used\)\s*$/i.test(pr.name || '') },
    used_name: /\(used\)\s*$/i.test(pr.name || '') ? pr.name : (pr.name || '') + ' (Used)',
    sale: sale ? { id: sale.id, invoice_no: sale.invoice_no, date: sale.date, customer_id: sale.customer_id || '', customer_name: sale.customer_name || '' } : null,
    customer: cust ? { id: cust.id, name: cust.name, phones: cust.phones, addresses: cust.addresses, balance: round_(customerBalances_()[cust.id] || 0) } : null,
    price: si ? round_(num_(si.price) * ratio) : 0, warranty_expiry: si ? si.warranty_expiry : '', lifetime: si ? warrantyLifetime_(si.warranty_days, si.warranty_expiry) : false,
    retail: pmap[rec.product_id] ? num_(pmap[rec.product_id].sale_price) : 0
  };
}
/** The seller: an existing customer, or a new one (name and mobile needed; address and NID can stay empty). */
function bbSeller_(p, user) {
  var nid = String(p.nid || '').replace(/\s+/g, ' ').trim().slice(0, 30), addr = String(p.address || '').trim().slice(0, 200);
  var cust = null;
  if (p.customer_id) {
    cust = all_('Customers').filter(function (c) { return c.id === p.customer_id; })[0];
    if (!cust) fail_('Customer not found');
  } else {
    var name = String(p.name || '').trim(), phone = String(p.phone || '').replace(/[^\d+]/g, '');
    if (!name) fail_("Enter the seller's name");
    if (phone.replace(/\D/g, '').length < 10) fail_("Enter the seller's mobile number");
    cust = customerByPhone_(phone) || insert_('Customers', { name: name, phones: phone, addresses: addr, note: '', opening_balance: 0, active: true, created_at: now_() });
  }
  // Fill what the customer card is missing: the address, and the NID in the note.
  var patch = {};
  if (addr && !String(cust.addresses || '').trim()) patch.addresses = addr;
  if (nid && String(cust.note || '').indexOf(nid) < 0) patch.note = (String(cust.note || '').trim() + (cust.note ? '\n' : '') + 'NID: ' + nid).slice(0, 500);
  if (Object.keys(patch).length) cust = update_('Customers', cust.id, patch);
  return { cust: cust, nid: nid, address: addr || String(cust.addresses || '').split('|')[0] || '' };
}
function bbCreate_(p, user) {
  var found = bbFind_({ code: p.serial }, user);
  if (found.state === 'in_stock') fail_(found.serial + ' is in stock now (' + found.product.name + '); it cannot be bought back');
  if (found.state === 'busy') fail_(found.serial + ' is ' + String(found.status).replace('_', ' ') + ' right now; finish that first');
  var pmap = indexBy_(all_('Products')), shopSold = found.state === 'sold';
  var pr = shopSold ? pmap[found.product.id] : pmap[p.product_id];
  if (!pr) fail_(shopSold ? 'Product not found' : 'Select the product');
  if (isService_(pr) || !isSerialProduct_(pr)) fail_(pr.name + ' has no serial number / IMEI tracking; buy back is for phones and serial items');
  var price = round_(num_(p.price)), retail = round_(num_(p.retail));
  if (!(price > 0)) fail_('Enter the amount you pay the customer');
  if (!(retail > 0)) fail_('Enter the retail price of the used item');
  var mode = String(p.mode || 'cash'); if (!BB_MODES[mode]) fail_('Choose how the customer gets the money');
  var cutPct = shopSold && found.price > 0 ? round_(Math.max(0, (found.price - price) / found.price * 100), 2) : null;
  var seller = bbSeller_(shopSold && !p.customer_id && !p.name && found.sale && found.sale.customer_id ? { customer_id: found.sale.customer_id, nid: p.nid, address: p.address } : p, user);
  var cust = seller.cust, balance = round_(customerBalances_()[cust.id] || 0);
  var cash = mode === 'cash' ? price : mode === 'due' ? round_(Math.max(price - Math.max(balance, 0), 0)) : 0;
  var pays = cash > 0 ? payList_([{ account_id: p.account_id, amount: cash }]) : [];
  if (cash > 0 && !pays.length) fail_('Choose the account the money is paid from');
  var used = usedProduct_(pr, user);
  var date = bookDate_(p.date, 'purchase'), no = nextNo_('seq_bb', 'BB-');
  // The unit as it was sold becomes history; the purchase below starts its new in-stock row.
  var old = null;
  if (shopSold) {
    old = all_('SerialItems').filter(function (s) { return s.status === 'sold' && String(s.serial).trim().toLowerCase() === found.serial.toLowerCase(); }).pop();
    if (!old) fail_('This item is no longer sold on ' + (found.sale ? found.sale.invoice_no : 'its invoice'));
    update_('SerialItems', old.id, { status: 'bought_back' });
    delete _mem.__serialIdx;
  }
  var cutText = cutPct !== null ? cutPct + '% cut · ' + round_(found.price - price) : '';
  var how = mode === 'exchange' ? 'for an exchange' : mode === 'credit' ? 'kept as advance' : mode === 'due' ? 'due taken first' : 'cash';
  var det = purchaseCreate_({ date: date, note: String(p.note || '').trim().slice(0, 300),
    items: [{ product_id: used.id, qty: 1, cost: price, sale_price: retail, serials: [found.serial], imei2: shopSold ? undefined : (p.imei2 ? (function (m) { m[found.serial] = String(p.imei2).trim(); return m; })({}) : {}) }] },
    user, { invoice_no: no, buyback: { party: cust.name, note: 'Bought back' + (cutText ? ' · ' + cutText : '') + ' · ' + how } });
  var pur = det.purchase;
  pays.forEach(function (x) { acctTxn_(x.account_id, 'out', x.amount, 'buyback', pur.id, 'Buy back ' + no + ' · ' + cust.name, user, date); });
  insert_('CustomerLedger', { date: date, customer_id: cust.id, type: 'buyback', ref_id: pur.id, ref_no: no, debit: cash, credit: price, note: 'Buy back ' + no + ' · ' + used.name + ' · ' + found.serial, voided: false });
  var offDue = round_(Math.min(Math.max(balance, 0), price - cash)), credit = round_(price - cash - offDue);
  var meta = bbPut_({ id: pur.id, no: no, date: date, status: 'active', serial: found.serial, imei2: shopSold ? found.imei2 : String(p.imei2 || '').trim(),
    product_id: pr.id, product_name: pr.name, used_id: used.id, used_name: used.name, shop_sold: shopSold, old_serial_id: old ? old.id : '',
    sale_id: found.sale ? found.sale.id : '', invoice_no: found.sale ? found.sale.invoice_no : '', sold_to: found.sale ? found.sale.customer_name : '', sold_price: shopSold ? found.price : 0,
    price: price, cut_pct: cutPct, cut: cutPct !== null ? round_(found.price - price) : 0, retail: retail,
    customer_id: cust.id, customer_name: cust.name, phone: String(cust.phones || '').split(',')[0] || '', address: seller.address, nid: seller.nid,
    mode: mode, cash: cash, account_id: pays[0] ? pays[0].account_id : '', off_due: offDue, credit: credit, balance_before: balance,
    note: String(p.note || '').trim().slice(0, 300), user: user.name, created_at: now_() });
  audit_(user, 'buyback_create', no + ' · ' + found.serial + ' · ' + cust.name + ' · ' + price);
  return Object.assign(det, { buyback: bbOut_(meta) });
}
function bbOut_(o) {
  var accs = indexBy_(all_('Accounts'));
  return Object.assign({}, o, { account: o.account_id && accs[o.account_id] ? accs[o.account_id].name : '', imei2: o.imei2 || imeiAll_().one[o.serial] || '' });
}
function bbList_(p) {
  var q = String(p.q || '').trim().toLowerCase(), from = String(p.from || ''), to = String(p.to || '');
  var purs = indexBy_(all_('Purchases').filter(function (d) { return branchSees_('Purchases', d.id); }));
  return bbAll_().filter(function (o) {
    if (!purs[o.id]) return false;
    if (from && o.date < from) return false; if (to && o.date > to) return false;
    if (p.status && o.status !== p.status) return false;
    if (q && [o.no, o.serial, o.imei2, o.customer_name, o.phone, o.nid, o.used_name, o.invoice_no].join(' ').toLowerCase().indexOf(q) < 0) return false;
    return true;
  }).sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)) || String(b.no).localeCompare(String(a.no)); }).slice(0, 1000).map(bbOut_);
}
function bbDetail_(p) {
  var o = bbGet_(p.id) || bbAll_().filter(function (x) { return x.no === p.id; })[0];
  if (!o) fail_('Buy back not found');
  branchRequire_('Purchases', o.id);
  var out = bbOut_(o), cust = all_('Customers').filter(function (c) { return c.id === o.customer_id; })[0];
  out.customer = cust ? { id: cust.id, name: cust.name, phones: cust.phones, addresses: cust.addresses } : null;
  return out;
}
/** Cancel: the unit leaves stock again (it must still be in stock), the money and the customer's credit are voided,
 *  and the unit is again sold on its old invoice. Needs the cancel permission and the admin password, like any reversal. */
function bbCancel_(p, user) {
  var o = bbGet_(p.id); if (!o) fail_('Buy back not found');
  if (o.status !== 'active') fail_(o.no + ' is already cancelled');
  var reason = String(p.reason || '').trim();
  reverse_({ type: 'purchase', id: o.id, reason: reason, password: p.password, _buyback: true }, user);
  voidRefs_('AccountTxns', o.id, 'buyback'); voidRefs_('CustomerLedger', o.id);
  if (o.old_serial_id) {
    var old = all_('SerialItems').filter(function (s) { return s.id === o.old_serial_id; })[0];
    if (old && old.status === 'bought_back') update_('SerialItems', old.id, { status: 'sold' });
    delete _mem.__serialIdx;
  }
  o.status = 'cancelled'; o.cancel_reason = reason; o.cancelled_at = now_(); o.cancelled_by = user.name;
  bbPut_(o);
  audit_(user, 'buyback_cancel', o.no + ' · ' + reason);
  return bbOut_(o);
}
/** The whole life of one unit from its events: sales, buy backs (with the cut) and where it is now. */
function bbLifecycle_(serial) {
  var k = String(serial || '').toLowerCase(), sales = 0, backs = 0, cut = 0;
  all_('ItemEvents').forEach(function (e) {
    if (String(e.serial || '').toLowerCase() !== k) return;
    if (e.event === 'sale') sales++;
  });
  bbAll_().forEach(function (o) { if (o.status === 'active' && String(o.serial).toLowerCase() === k) { backs++; cut = round_(cut + num_(o.cut)); } });
  return { times_sold: sales, times_bought_back: backs, cut_kept: cut };
}
/**
 * Serial-tracked products: the product's cost is the average of the purchase costs of the units now in stock.
 * Each unit still sells at its own cost (profit stays exact); this keeps the shown cost and stock value right
 * when units were bought at different prices. With nothing in stock the last cost is kept.
 */
function syncSerialCost_(ids) {
  var want = ids ? {} : null; (ids || []).forEach(function (id) { want[id] = 1; });
  var acc = {};
  all_('SerialItems').forEach(function (s) {
    if (s.status !== 'in_stock' || (want && !want[s.product_id])) return;
    var a = acc[s.product_id] = acc[s.product_id] || { n: 0, sum: 0 }; a.n++; a.sum += num_(s.cost);
  });
  all_('Products').forEach(function (pr) {
    if (!isSerialProduct_(pr) || (want && !want[pr.id]) || !acc[pr.id]) return;
    var avg = round_(acc[pr.id].sum / acc[pr.id].n, 4);
    if (Math.abs(avg - num_(pr.cost_price)) > 0.00005) update_('Products', pr.id, { cost_price: avg });
  });
}
function serialIds_(lines) { return lines.filter(function (l) { return l.pr && isSerialProduct_(l.pr); }).map(function (l) { return l.pr.id; }); }
// Service items (Inventory unticked: software install, Windows setup, repair charge) have no stock and no cost.
function isService_(pr) { return !!pr && (pr.service === true || pr.service === 'true'); }
function nameKey_(s) { return String(s || '').trim().replace(/\s+/g, ' ').toLowerCase(); }

function valuation_(value) {
  if (value && typeof value === 'object') return value;
  try { return JSON.parse(value || 'null') || null; } catch (e) { return null; }
}
/** Older purchases booked gross cost. Never silently revalue existing stock after an upgrade. */
function purchaseInventoryCost_(item) {
  var v = valuation_(item.valuation);
  return v && v.cost_version === 1 ? num_(v.inventory_cost) : round_(item.qty * item.cost, 4);
}
/** Rounded line allocations sum exactly to the invoice total, including old invoices. */
function invoiceLineNet_(item, items, invoice) {
  var gross = 0, allocated = 0, answer = 0;
  items.forEach(function (line) {
    gross += num_(line.total);
    var through = invoice.subtotal > 0 ? round_(invoice.total * gross / invoice.subtotal) : 0;
    if (line.id === item.id) answer = round_(through - allocated);
    allocated = through;
  });
  return answer;
}
function returnLineValue_(lineTotal, originalQty, returnedQty, returnedValue, qty) {
  if (returnedValue > lineTotal + 0.005) fail_('Earlier returns exceed the invoice value; reconcile them before another return');
  return Math.max(0, round_(Math.min(lineTotal - returnedValue, round_(lineTotal * (returnedQty + qty) / originalQty) - returnedValue)));
}
function addInventoryValue_(pr, qty, value) {
  var stock = round_(pr.stock + qty, 4);
  if (pr.stock < -1e-9) fail_('Repair the negative stock of ' + pr.name + ' before changing its valuation');
  return { stock: stock, cost_price: stock > 0 ? round_((pr.stock * pr.cost_price + value) / stock, 4) : pr.cost_price };
}
/** Removing a historical layer must not leave negative value or value with no units. */
function removeInventoryValue_(pr, qty, value) {
  var stock = round_(pr.stock - qty, 4), left = round_(pr.stock * pr.cost_price - value, 4);
  // A four-decimal unit cost can accumulate a few fractional cents on long cable rolls.
  var tolerance = Math.max(0.005, Math.abs(pr.stock) * 0.000051);
  if (stock < -1e-9) fail_('Insufficient stock for ' + pr.name);
  if (left < -tolerance || (stock <= 1e-9 && Math.abs(left) > tolerance))
    fail_('Cannot change the cost layer of ' + pr.name + ': reverse later inventory changes first');
  return { stock: Math.max(0, stock), cost_price: stock > 1e-9 ? round_(Math.max(0, left) / stock, 4) : pr.cost_price };
}
function laterInventoryChange_(productId, refType, refId, serial) {
  var events = all_('ItemEvents'), marker = 0;
  events.forEach(function (e) { if (e.product_id === productId && e.ref_type === refType && e.ref_id === refId) marker = Math.max(marker, e._row); });
  if (!marker) return true; // Cannot safely infer the cost of a legacy return without its history.
  var active = { purchase: indexBy_(all_('Purchases')), sale: indexBy_(all_('Sales')), sreturn: indexBy_(all_('SalesReturns')), preturn: indexBy_(all_('PurchaseReturns')) };
  return events.some(function (e) {
    if (e.product_id !== productId || e._row <= marker || (serial && e.serial !== serial)) return false;
    if (e.event === 'stock_adjust') return true;
    var row = active[e.ref_type] && active[e.ref_type][e.ref_id];
    return row && row.status === 'active' && ['purchase', 'sale', 'sale_return', 'purchase_return'].indexOf(e.event) >= 0;
  });
}

function purchaseSerialKey_(productId, serial) {
  return productId + '|' + String(serial).trim().toLowerCase();
}

function purchaseSerialCheck_(productId, serial) {
  var existing = serialCaseMatch_(productId, serial);
  if (existing && !serialGone_(existing))
    return { serial: serial, error: 'Serial already exists in Karvio for this product: ' + serial };
  var other = serialOnOtherProduct_(productId, serial);
  if (other) return { serial: serial, error: 'Serial ' + serial + ' already belongs to ' + other + '. A serial number can belong to only one product' };
  return { serial: existing ? existing.serial : serial, error: '' };
}

function purchaseCheckSerials_(p) {
  return splitSerials_(p.serials).map(function (serial) {
    return purchaseSerialCheck_(p.product_id, serial);
  });
}

function purchaseCreate_(p, user, keep) {
  keep = keep || {}; // an edit keeps the purchase number, entry user and time
  var pmap = indexBy_(all_('Products')), items = p.items || [];
  if (!items.length) fail_('Add at least one item');
  var supplier = p.supplier_id ? all_('Suppliers').filter(function (s) { return s.id === p.supplier_id; })[0] : null;
  if (p.supplier_id && !supplier) fail_('Supplier not found');
  if (p.po_id && !keep.invoice_no) { var po = poGet_(p.po_id); if (!po) fail_('Purchase order not found'); if (po.status !== 'open') fail_(po.po_no + ' is already ' + po.status + '; open a new purchase without it'); }
  var date = bookDate_(p.date, 'purchase'), sidx = serialIndex_(), seen = {}, lines = [], subtotal = 0;

  items.forEach(function (it) {
    var pr = pmap[it.product_id]; if (!pr) fail_('Product not found');
    if (isService_(pr)) fail_(pr.name + ' is a service (no inventory) and does not need to be purchased');
    var qty = inventoryQuantity_(it.qty, pr.name); if (qty <= 0) fail_('Invalid quantity for ' + pr.name);
    var cost = Number(it.cost);
    if (!isFinite(cost) || cost <= 0) fail_('Enter the unit cost for ' + pr.name);
    if (Math.abs(cost - round_(cost, 4)) > Number.EPSILON * Math.max(1, Math.abs(cost)) * 4 || round_(cost, 4) <= 0)
      fail_('Unit cost for ' + pr.name + ' supports at most 4 decimal places (minimum 0.0001). Correct the cost before saving');
    var newSale = it.sale_price === '' || it.sale_price == null ? 0 : num_(it.sale_price);
    var newWhole = it.wholesale_price === '' || it.wholesale_price == null ? null : num_(it.wholesale_price);
    if (newSale < 0 || (newWhole !== null && newWhole < 0)) fail_('Invalid selling price for ' + pr.name);
    if (newSale <= 0 && !(pr.sale_price > 0)) fail_('Set the retail price for ' + pr.name + ' — it has no selling price yet');
    var sers = [], imeiPairs = null;
    if (isSerialProduct_(pr)) {
      if (qty % 1 !== 0) fail_('Quantity for ' + pr.name + ' must be a whole number');
      sers = splitSerials_(it.serials);
      if (sers.length !== qty) fail_('Enter exactly ' + qty + ' serial number(s) for ' + pr.name + ' (got ' + sers.length + ')');
      sers = sers.map(function (serial) {
        var checked = purchaseSerialCheck_(pr.id, serial);
        if (checked.error) fail_(checked.error);
        return checked.serial;
      });
      sers.forEach(function (s) {
        var folded = purchaseSerialKey_(pr.id, s);
        if (seen[folded]) fail_('Duplicate serial in list: ' + s);
        seen[folded] = 1;
        var anyKey = 'any|' + s.toLowerCase();
        if (seen[anyKey] && seen[anyKey] !== pr.id) fail_('Serial ' + s + ' is entered for two different products in this purchase');
        seen[anyKey] = pr.id;
      });
      if (isImeiProduct_(pr)) imeiPairs = imeiCheckLine_(pr, sers, it.imei2, seen);
    } else if (!isDecimalUnit_(pr.unit) && qty % 1 !== 0) fail_('Quantity for ' + pr.name + ' must be a whole number');
    var total = round_(qty * cost);
    lines.push({ pr: pr, qty: qty, cost: cost, total: total, serials: sers, imei: imeiPairs, sale: newSale, whole: newWhole, supplierExpiry: supplierWarrantyDate_(it.supplier_warranty_expiry), supplierStart: supplierWarrantyStart_(it.supplier_warranty_start, it.supplier_warranty_expiry) });
    subtotal += total;
  });

  subtotal = round_(subtotal);
  var discount = Number(p.discount == null || p.discount === '' ? 0 : p.discount);
  if (!isFinite(discount) || discount < 0 || discount > subtotal) fail_('Purchase discount must be between 0 and the subtotal');
  var total = round_(subtotal - discount);
  // Allocate the invoice discount cumulatively, so line values add to the exact payable.
  var grossAllocated = 0, netAllocated = 0;
  lines.forEach(function (l) {
    grossAllocated += l.total;
    var through = subtotal > 0 ? round_(total * grossAllocated / subtotal) : 0;
    l.inventoryCost = round_(through - netAllocated); netAllocated = through;
  });
  // A buy back (keep.buyback) is settled with the customer (cash and / or their account), never as a supplier due.
  var pays = keep.buyback ? [] : payList_(p.payments), paid = keep.buyback ? total : round_(sum_(pays, function (x) { return x.amount; }));
  if (paid > total + 0.005) fail_('Paid amount (' + paid + ') exceeds the purchase total (' + total + ')');
  var due = round_(total - paid);
  if (due > 0.005 && !supplier) fail_('Select a supplier to buy on credit');
  // the supplier's own invoice / bill number (separate from the note)
  var supInv = String(p.supplier_invoice == null ? '' : p.supplier_invoice).replace(/\s+/g, ' ').trim();
  if (supInv.length > 60) fail_('Supplier invoice number is too long (60 characters at most)');
  if (supInv && !p.allow_duplicate_invoice) {
    var dup = all_('Purchases').filter(function (x) {
      return x.status === 'active' && x.supplier_invoice && x.supplier_invoice.toLowerCase() === supInv.toLowerCase() && x.supplier_id === (supplier ? supplier.id : '');
    })[0];
    if (dup) fail_('DUPLICATE_SUPPLIER_INVOICE: Supplier invoice ' + supInv + ' is already entered on purchase ' + dup.invoice_no + ' (' + dup.date + ')' + (dup.supplier_name ? ' from ' + dup.supplier_name : '') + '.');
  }

  // Settle old debt separately from this invoice, in the same atomic request.
  var previousPays = p.previous_due_payments === undefined ? [] : p.previous_due_payments;
  if (!Array.isArray(previousPays) || previousPays.length > 20) fail_('Invalid previous due payments');
  previousPays.forEach(function(x) {
    if (!x || !isFinite(Number(x.amount)) || Number(x.amount) < 0) fail_('Previous due payment must be a valid non-negative amount');
  });
  previousPays = payList_(previousPays);
  var previousPaid = round_(sum_(previousPays, function(x) { return x.amount; }));
  var previousBalance = supplier ? round_(supplierBalances_()[supplier.id] || 0) : 0;
  if (previousPaid > 0) {
    need_(user, 'suppliers');
    if (!supplier) fail_('Select a supplier for previous due payment');
    if (!isFinite(Number(p.expected_previous_due)) || Math.abs(Number(p.expected_previous_due) - previousBalance) > 0.005)
      fail_('Supplier balance changed. Refresh the supplier balance and check the previous due payment before saving');
    if (previousBalance <= 0 || previousPaid > previousBalance + 0.005) fail_('Previous due payment cannot exceed the current previous due (' + Math.max(previousBalance, 0) + ')');
  }
  var inv = keep.invoice_no || nextNo_('seq_purchase', 'PUR-');
  var pur = insert_('Purchases', {
    invoice_no: inv, date: date, supplier_id: supplier ? supplier.id : '', supplier_name: supplier ? supplier.name : keep.buyback ? keep.buyback.party : '',
    subtotal: subtotal, discount: discount, total: total, paid: paid, due: due, note: p.note || '', status: 'active',
    user: keep.user || user.name, created_at: keep.created_at || now_(), payments: pays, supplier_invoice: supInv
  });
  var rows = insertMany_('PurchaseItems', lines.map(function (l) {
    return { purchase_id: pur.id, product_id: l.pr.id, name: l.pr.name, unit: l.pr.unit, qty: l.qty, cost: l.cost, total: l.total, serials: l.serials.join(',') };
  }));
  var events = [], newSerials = [];
  lines.forEach(function (l, index) {
    var pr = l.pr, oldStock = pr.stock;
    // weighted-average cost for non-serial items; latest cost otherwise
    // Weighted average of what is in stock and what arrives now. Serial items: average of the in-stock units' own costs.
    var unitCost = l.inventoryCost / l.qty, newCost = round_(unitCost, 4);
    if (isSerialProduct_(pr)) {
      var held = all_('SerialItems').filter(function (s) { return s.product_id === pr.id && s.status === 'in_stock'; });
      var arriving = newSerials.filter(function (s) { return s.product_id === pr.id; });
      newCost = round_((sum_(held.concat(arriving), function (s) { return num_(s.cost); }) + l.inventoryCost) / (held.length + arriving.length + l.qty), 4);
    } else if (oldStock > 0) newCost = round_((oldStock * pr.cost_price + l.inventoryCost) / (oldStock + l.qty), 4);
    update_('PurchaseItems', rows[index].id, { valuation: { stock: oldStock, cost: pr.cost_price, after_stock: round_(oldStock + l.qty, 4), after_cost: newCost, cost_version: 1, inventory_cost: l.inventoryCost, supplier_warranty_expiry: l.supplierExpiry, supplier_warranty_start: l.supplierStart } });
    var patch = { stock: round_(oldStock + l.qty, 4), cost_price: newCost };
    if (l.sale > 0) patch.sale_price = l.sale;
    if (l.whole !== null) patch.wholesale_price = l.whole;
    update_('Products', pr.id, patch);
    l.serials.forEach(function (s, serialNo) {
      var serialCost = round_(l.inventoryCost * (serialNo + 1) / l.qty, 4) - round_(l.inventoryCost * serialNo / l.qty, 4);
      newSerials.push({ product_id: pr.id, serial: s, purchase_id: pur.id, sale_id: '', status: 'in_stock', cost: round_(serialCost, 4), created_at: now_() });
      events.push({ serial: s, product_id: pr.id, product_name: pr.name, event: keep.buyback ? 'buyback' : 'purchase', ref_type: 'purchase', ref_id: pur.id, ref_no: inv, party: pur.supplier_name, qty: 1, amount: l.cost, note: keep.buyback ? keep.buyback.note : 'Stock received' });
    });
    if (!l.serials.length) events.push({ serial: '', product_id: pr.id, product_name: pr.name, event: 'purchase', ref_type: 'purchase', ref_id: pur.id, ref_no: inv, party: pur.supplier_name, qty: l.qty, amount: l.total, note: 'Stock received' });
  });
  insertMany_('SerialItems', newSerials).forEach(function (s) { serialIndex_()[s.product_id + '|' + s.serial] = s; });
  lines.forEach(function (l) { if (l.imei) imeiSave_(l.pr.id, l.imei); });
  pays.forEach(function (x) { acctTxn_(x.account_id, 'out', x.amount, 'purchase', pur.id, 'Purchase ' + inv, user, date); });
  if (supplier) insert_('SupplierLedger', { date: date, supplier_id: supplier.id, type: 'purchase', ref_id: pur.id, ref_no: inv, debit: paid, credit: total, note: 'Purchase ' + inv + (supInv ? ' · Supplier invoice ' + supInv : ''), voided: false });
  evBatch_(user, events);
  syncSerialCost_(serialIds_(lines));
  var previousReceipts = previousPays.map(function(x) {
    return supplierPayment_({supplier_id:supplier.id,account_id:x.account_id,amount:x.amount,date:date,note:'Previous due paid while entering purchase ' + inv},user);
  });
  if (!keep.invoice_no) audit_(user, 'purchase_create', inv);
  if (p.po_id && !keep.invoice_no) poReceived_(p.po_id, pur, user); // received from a purchase order: that order is done
  var detail = purchaseDetail_({ id: pur.id });
  if (previousPaid > 0) detail.previous_due_payment = {amount:previousPaid,previous_balance:previousBalance,receipts:previousReceipts};
  return detail;
}

/* ---- Purchase orders: what the shop asks a supplier to send ----
 * Kept in Settings as 'po_<id>' (like notes): an order changes no stock, money or ledger. When the goods arrive the
 * order opens in Make Purchase; saving that purchase marks the order Received (in the same save).
 * { id, po_no, date, supplier_id, supplier_name, items: [{product_id, name, unit, qty, cost}], note, status: open|received|cancelled,
 *   purchase_id, purchase_no, user, created_at, updated_at, received_at, cancel_reason } */
var PO_MAX_ITEMS = 200;
function poGet_(id) { var o = jsonSetting_('po_' + String(id || ''), null); return o && o.id ? o : null; }
function poPut_(o) { setSetting_('po_' + o.id, JSON.stringify(o)); return o; }
function poAll_() {
  var m = settingsMap_(), out = [];
  Object.keys(m).forEach(function (k) { if (k.indexOf('po_') === 0) { try { var o = JSON.parse(m[k]); if (o && o.id) out.push(o); } catch (e) {} } });
  return out;
}
function poOut_(o) {
  var pmap = indexBy_(all_('Products'));
  var items = (o.items || []).map(function (i) { var pr = pmap[i.product_id]; return Object.assign({}, i, { stock: pr ? num_(pr.stock) : 0, low_stock: pr ? num_(pr.low_stock) : 0, exists: !!pr }); });
  return Object.assign({}, o, { items: items, total: round_(sum_(items, function (i) { return num_(i.qty) * num_(i.cost); })), lines: items.length,
    items_text: items.map(function (i) { return i.name + ' × ' + i.qty; }).join(', ') });
}
function poList_(p) {
  var st = String(p.status || ''), q = String(p.q || '').trim().toLowerCase();
  return poAll_().filter(function (o) {
    if (st && o.status !== st) return false;
    if (p.supplier_id && o.supplier_id !== p.supplier_id) return false;
    if (q && (o.po_no + ' ' + o.supplier_name + ' ' + (o.items || []).map(function (i) { return i.name; }).join(' ')).toLowerCase().indexOf(q) < 0) return false;
    return true;
  }).sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); }).slice(0, 500).map(poOut_);
}
function poDetail_(p) { var o = poGet_(p.id); if (!o) fail_('Purchase order not found'); return poOut_(o); }
function poSave_(p, user) {
  var cur = p.id ? poGet_(p.id) : null;
  if (p.id && !cur) fail_('Purchase order not found');
  if (cur && cur.status !== 'open') fail_('Only an open order can be changed');
  var supplier = all_('Suppliers').filter(function (x) { return x.id === p.supplier_id; })[0];
  if (!supplier) fail_('Select the supplier');
  var pmap = indexBy_(all_('Products')), seen = {}, items = [];
  (Array.isArray(p.items) ? p.items : []).forEach(function (it) {
    var pr = pmap[it.product_id]; if (!pr) fail_('Product not found');
    if (isService_(pr)) fail_(pr.name + ' is a service, so it cannot be ordered');
    if (seen[pr.id]) fail_(pr.name + ' is in the order twice'); seen[pr.id] = true;
    var qty = num_(it.qty), cost = it.cost === '' || it.cost === undefined || it.cost === null ? 0 : num_(it.cost);
    if (!(qty > 0)) fail_('Enter the quantity for ' + pr.name);
    if (!isDecimalUnit_(pr.unit) && Math.round(qty) !== qty) fail_(pr.name + ' is ordered in whole ' + (pr.unit || 'pcs'));
    if (!(cost >= 0)) fail_('The expected cost of ' + pr.name + ' cannot be negative');
    items.push({ product_id: pr.id, name: pr.name, unit: pr.unit || 'pcs', qty: round_(qty, 4), cost: round_(cost, 4) });
  });
  if (!items.length) fail_('Add at least one product');
  if (items.length > PO_MAX_ITEMS) fail_('An order can have at most ' + PO_MAX_ITEMS + ' products');
  var o = cur ? Object.assign({}, cur) : { id: uid_(), po_no: nextNo_('seq_po', 'PO-'), date: today_(), status: 'open', user: user.name, created_at: now_() };
  o.supplier_id = supplier.id; o.supplier_name = supplier.name; o.items = items; o.note = String(p.note || '').trim().slice(0, 500);
  if (p.date) { var d = String(p.date).slice(0, 10); if (!isDate_(d)) fail_('The order date is not a valid date (use YYYY-MM-DD)'); if (d > today_()) fail_('The order date cannot be in the future'); o.date = d; }
  o.updated_at = now_();
  poPut_(o);
  audit_(user, cur ? 'po_update' : 'po_create', o.po_no + ' · ' + supplier.name);
  return poOut_(o);
}
function poCancel_(p, user) {
  var o = poGet_(p.id); if (!o) fail_('Purchase order not found');
  if (o.status !== 'open') fail_('Only an open order can be cancelled');
  o.status = 'cancelled'; o.cancel_reason = String(p.reason || '').trim().slice(0, 300); o.updated_at = now_();
  poPut_(o); audit_(user, 'po_cancel', o.po_no);
  return poOut_(o);
}
/** Called inside purchase.create: the order the goods came from is now Received. */
function poReceived_(id, pur, user) {
  var o = poGet_(id); if (!o) fail_('Purchase order not found');
  if (o.status !== 'open') fail_(o.po_no + ' is already ' + o.status + '; open a new purchase without it');
  o.status = 'received'; o.purchase_id = pur.id; o.purchase_no = pur.invoice_no; o.received_at = now_(); o.updated_at = now_();
  poPut_(o); audit_(user, 'po_received', o.po_no + ' → ' + pur.invoice_no);
}

/* Lifetime warranty: kept as 36500 days (customer side, end date about 100 years after the sale) and as the date
 * 9999-12-31 (supplier side), so it never ends, never shows days left and never gets the "ending soon" SMS. */
var WARRANTY_LIFETIME_DAYS = 36500, WARRANTY_LIFETIME_DATE = '9999-12-31';
function warrantyLifetime_(days, expiry) { return num_(days) >= WARRANTY_LIFETIME_DAYS || String(expiry || '') >= '2100'; }
function supplierWarrantyDate_(value) {
  if (value === undefined || value === null || value === '') return '';
  var s = String(value), d = new Date(s + 'T12:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== s) fail_('Enter a valid supplier warranty expiry date');
  return s;
}
function supplierWarrantyStart_(start, expiry) {
  if (!start || !expiry) return '';
  if (!isDate_(start) || start > expiry) fail_('Check the supplier warranty start date');
  return start;
}
function purchaseWarranty_(p, user) {
  var line = all_('PurchaseItems').filter(function(i) { return i.id === p.item_id; })[0];
  if (!line) fail_('Purchase line not found');
  var pur = all_('Purchases').filter(function(x) { return x.id === line.purchase_id; })[0];
  if (!pur || pur.status !== 'active') fail_('Only active purchases can have supplier warranty dates updated');
  branchRequire_('Purchases', pur.id);
  var v = {}; try { v = JSON.parse(line.valuation || '{}'); } catch (e) { fail_('Purchase valuation metadata is invalid'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail_('Purchase valuation metadata is invalid');
  v.supplier_warranty_expiry = supplierWarrantyDate_(p.expiry);
  v.supplier_warranty_start = supplierWarrantyStart_(p.start, v.supplier_warranty_expiry);
  update_('PurchaseItems', line.id, { valuation: v });
  audit_(user, 'supplier_warranty_date', { item_id: line.id, expiry: v.supplier_warranty_expiry });
  return { item_id: line.id, expiry: v.supplier_warranty_expiry };
}
function purchaseDetail_(p) {
  var pur = all_('Purchases').filter(function (x) { return x.id === p.id || x.invoice_no === p.id; })[0];
  if (!pur) fail_('Purchase not found');
  branchRequire_('Purchases', pur.id);
  var returns = all_('PurchaseReturns').filter(function (r) { return r.purchase_id === pur.id; });
  var prods = indexBy_(all_('Products')), retIds = {}, retQty = {}, retValue = {};
  returns.forEach(function(r) { if (r.status === 'active') retIds[r.id] = true; });
  all_('PurchaseReturnItems').forEach(function(i) { if (retIds[i.return_id]) { retQty[i.purchase_item_id] = (retQty[i.purchase_item_id] || 0) + num_(i.qty); retValue[i.purchase_item_id] = (retValue[i.purchase_item_id] || 0) + num_(i.total); } });
  var items = all_('PurchaseItems').filter(function(i) { return i.purchase_id === pur.id; });
  var sidx = items.some(function (i) { return i.serials; }) ? serialIndex_() : {};
  return {
    purchase: Object.assign({}, pur, { due_now: purchaseOpenDues_()[pur.id] || 0 }),
    items: items.map(function (i) {
      var o = Object.assign({}, i), pr = prods[i.product_id]; delete o._row;
      o.description = pr ? pr.description || '' : ''; o.sku = pr ? pr.sku || '' : '';
      o.has_warranty = !!pr && pr.has_warranty === true;
      try {
        var warranty = JSON.parse(i.valuation || '{}');
        o.supplier_warranty_expiry = warranty.supplier_warranty_expiry || '';
        o.supplier_warranty_start = warranty.supplier_warranty_start || '';
      } catch(e) { o.supplier_warranty_expiry = ''; }
      o.returned_qty = retQty[i.id] || 0; o.returned_value = retValue[i.id] || 0; o.net_total = invoiceLineNet_(i, items, pur);
      // Serials that can still go back to the supplier: in stock and from this purchase (not sold or already returned).
      if (i.serials) o.serials_left = parseList_(i.serials).filter(function (sn) { var rec = sidx[i.product_id + '|' + sn]; return rec && rec.status === 'in_stock' && rec.purchase_id === pur.id; });
      return o;
    }),
    supplier: pur.supplier_id ? all_('Suppliers').filter(function (s) { return s.id === pur.supplier_id; })[0] || null : null,
    returns: returns,
    rebates: rebateRows_().filter(function (r) { return r.purchase_id === pur.id; }),
    imei2: imeiPairs_([].concat.apply([], items.map(function (i) { return parseList_(i.serials); })))
  };
}
/** Full details of several purchases at once (for exporting / printing the selected invoices). */
function purchasesDetails_(p) {
  var ids = Array.isArray(p.ids) ? p.ids : [];
  if (ids.length > 200) fail_('Export at most 200 purchases per request; use batched export');
  if (!ids.length) fail_('Select at least one purchase');
  return ids.map(function (id) { return purchaseDetail_({ id: id }); });
}
function purchasesList_(p) {
  var q = String(p.q || '').toLowerCase(), items = {};
  all_('PurchaseItems').forEach(function (i) { (items[i.purchase_id] = items[i.purchase_id] || []).push(i.name + ' x' + i.qty); });
  var rows = all_('Purchases').filter(function (x) {
    if (!branchSees_('Purchases', x.id)) return false;
    // the old copy of an edited purchase (<number>-E1) stays out of the list, like edited invoices
    if (!p.include_edited && x.status === 'cancelled' && /^Edited — /.test(String(x.cancel_reason || ''))) return false;
    if (!inRange_(x.date, p.from, p.to)) return false;
    if (p.status && x.status !== p.status) return false;
    if (p.supplier_id && x.supplier_id !== p.supplier_id) return false;
    if (q && (x.invoice_no + ' ' + (x.supplier_invoice || '') + ' ' + x.supplier_name + ' ' + (x.note || '') + ' ' + (items[x.id] || []).join(' ')).toLowerCase().indexOf(q) < 0) return false;
    return true;
  }).sort(function (a, b) { return b._row - a._row; });
  var dueNow = purchaseOpenDues_();
  var clean = function (x) { var o = Object.assign({}, x); delete o._row; o.items_text = (items[x.id] || []).join(', '); o.due_now = dueNow[x.id] || 0; return o; };
  if (p.page) { // paged: newest first, `per` rows per page, with grand totals of everything that matches
    var per = Math.min(Math.max(Math.round(num_(p.per)) || 10, 1), 1000), page = Math.max(Math.round(num_(p.page)), 1);
    var active = rows.filter(function (x) { return x.status === 'active'; });
    return {
      rows: rows.slice((page - 1) * per, page * per).map(clean), total: rows.length, page: page, per: per,
      sums: { total: round_(sum_(active, function (x) { return x.total; })), paid: round_(sum_(active, function (x) { return x.paid; })), due: round_(sum_(active, function (x) { return x.due; })), due_now: round_(sum_(active, function(x) { return dueNow[x.id] || 0; })) }
    };
  }
  return rows.slice(0, num_(p.limit) || 500).map(clean);
}

/* ============================================================================
 *  13. SALES
 * ========================================================================== */
function saleCreate_(p, user, edit) {
  // edit (from saleEdit_ only, never from the browser): keep the invoice number, date and seller of the invoice being corrected
  var pmap = indexBy_(all_('Products')), items = p.items || [];
  if (!items.length) fail_('Cart is empty');
  var customer = p.customer_id ? all_('Customers').filter(function (c) { return c.id === p.customer_id; })[0] : null;
  if (p.customer_id && !customer) fail_('Customer not found');
  var date = edit ? edit.date : today_(), sidx = serialIndex_(), used = {}, need = {}, lines = [], subtotal = 0, costTotal = 0;

  items.forEach(function (it) {
    var pr = pmap[it.product_id]; if (!pr || !pr.active) fail_('Product is not available');
    var qty = inventoryQuantity_(it.qty, pr.name); if (qty <= 0) fail_('Invalid quantity for ' + pr.name);
    if (!isDecimalUnit_(pr.unit) && qty % 1 !== 0) fail_('Quantity for ' + pr.name + ' must be a whole number');
    need[pr.id] = (need[pr.id] || 0) + qty;
  });
  Object.keys(need).forEach(function (id) {
    if (!isService_(pmap[id]) && pmap[id].stock < need[id] - 1e-9) fail_('Insufficient stock for ' + pmap[id].name + ' (available ' + pmap[id].stock + ' ' + pmap[id].unit + ')');
  });

  items.forEach(function (it) {
    var pr = pmap[it.product_id], qty = inventoryQuantity_(it.qty, pr.name), price = num_(it.price), sers = [], cost = 0;
    if (!isFinite(Number(it.price)) || price < 0) fail_('Invalid price for ' + pr.name);
    if (Math.abs(price-round_(price,4)) > Number.EPSILON*Math.max(1,Math.abs(price))*4) fail_('Selling price for ' + pr.name + ' supports at most 4 decimal places. Correct the price before saving');
    if (isSerialProduct_(pr)) {
      sers = splitSerials_(it.serials);
      if (sers.length !== qty) fail_('Select ' + qty + ' serial number(s) for ' + pr.name);
      sers.forEach(function (s) {
        var k = pr.id + '|' + s, rec = sidx[k];
        if (!rec || rec.status !== 'in_stock') fail_('Serial ' + s + ' is not in stock for ' + pr.name);
        if (used[k]) fail_('Duplicate serial ' + s);
        used[k] = 1; cost += rec.cost;
      });
    } else cost = isService_(pr) ? 0 : pr.cost_price * qty;
    var wDays = 0, wExp = '';
    if (pr.has_warranty || num_(it.warranty_days) > 0) {
      wDays = (it.warranty_days !== undefined && it.warranty_days !== null && it.warranty_days !== '') ? Math.min(Math.max(Math.round(num_(it.warranty_days)), 0), 36500) : pr.warranty_days;
      if (wDays > 0) wExp = addDays_(date, wDays);
    }
    var total = round_(qty * price);
    lines.push({ pr: pr, qty: qty, price: price, cost: round_(cost, 4), total: total, serials: sers, wType: pr.has_warranty ? pr.warranty_type : wDays > 0 ? 'invoice' : '', wDays: wDays, wExp: wExp });
    subtotal += total; costTotal = round_(costTotal + round_(cost, 4), 4);
  });

  subtotal = round_(subtotal);
  var discount = Math.min(Math.max(num_(p.discount), 0), subtotal), total = round_(subtotal - discount);
  var pays = payList_(p.payments), cashPaid = round_(sum_(pays, function (x) { return x.amount; }));
  var creditUsed = round_(Math.max(num_(p.credit_used), 0));
  if (creditUsed > 0) {
    if (!customer) fail_('Select a customer to use credit');
    var avail = Math.max(-(customerBalances_()[customer.id] || 0), 0);
    if (creditUsed > avail + 0.005) fail_('Customer credit available is only ' + avail);
  }
  var paid = round_(cashPaid + creditUsed);
  if (paid > total + 0.005) fail_('Paid amount (' + paid + ') exceeds the invoice total (' + total + ')');
  var due = round_(total - paid);
  if (due > 0.005 && !customer) fail_('Attach a customer profile to sell on credit (cash sales must be fully paid)');
  var nextPay = due > 0.005 ? promiseDate_(p.next_payment_date, date) : '';

  var oldPays = p.previous_due_payments === undefined ? [] : p.previous_due_payments;
  if (!Array.isArray(oldPays) || oldPays.length > 20) fail_('Invalid previous due payments');
  oldPays.forEach(function(x) { if (!x || !isFinite(Number(x.amount)) || Number(x.amount) < 0) fail_('Previous due payment must be a valid non-negative amount'); });
  oldPays = payList_(oldPays);
  var oldPaid = round_(sum_(oldPays, function(x) { return x.amount; }));
  var oldBalance = customer ? round_(customerBalances_()[customer.id] || 0) : 0;
  if (oldPaid > 0) {
    need_(user, 'customers');
    if (!customer) fail_('Select a customer for previous due payment');
    if (!isFinite(Number(p.expected_previous_due)) || Math.abs(Number(p.expected_previous_due) - oldBalance) > 0.005) fail_('Customer balance changed. Refresh the customer balance and check the previous due payment before saving');
    if (oldBalance <= 0 || oldPaid > oldBalance + 0.005) fail_('Previous due payment cannot exceed the current previous due (' + Math.max(oldBalance, 0) + ')');
  }
  // An edit is measured from the due with the old invoice still on it: an edit that lowers the due is never refused.
  if (customer) creditGate_(user, customer, round_(Math.max(oldBalance - oldPaid, edit && edit.credit_before !== undefined && edit.credit_before !== null ? edit.credit_before : -Infinity)), round_(oldBalance - oldPaid + total - cashPaid));
  var inv = edit ? edit.invoice_no : nextNo_('seq_sale', getSetting_('invoice_prefix', 'INV-'));
  // Separate CP receipts precede the sale: cancellation/return of the sale never voids them.
  var oldReceipts = oldPays.map(function(x) { return customerPayment_({customer_id:customer.id,account_id:x.account_id,amount:x.amount,date:date,note:'Previous due collected while entering sale ' + inv},user); });
  var previousBalance = customer ? (customerBalances_()[customer.id] || 0) : 0;
  var profit = round_(total - round_(costTotal));
  var sale = insert_('Sales', {
    invoice_no: inv, date: date, customer_id: customer ? customer.id : '', customer_name: customer ? customer.name : CASH_SALE_NAME,
    subtotal: subtotal, discount: discount, total: total, paid: paid, credit_used: creditUsed, due: due, cost: round_(costTotal), profit: profit,
    note: p.note || '', status: 'active', user_id: edit ? edit.user_id : user.id, user_name: edit ? edit.user_name : user.name, created_at: edit ? edit.created_at : now_(), payments: pays, next_payment_date: nextPay,
    balance_snapshot: { previous: round_(previousBalance), outstanding: round_(previousBalance + total - cashPaid) }
  });
  var rows = insertMany_('SaleItems', lines.map(function (l) {
    return { sale_id: sale.id, product_id: l.pr.id, name: l.pr.name, unit: l.pr.unit, qty: l.qty, price: l.price, cost: l.cost, total: l.total, serials: l.serials.join(','), warranty_type: l.wType, warranty_days: l.wDays, warranty_expiry: l.wExp };
  }));
  var events = [];
  lines.forEach(function (l) {
    if (!isService_(l.pr)) update_('Products', l.pr.id, { stock: round_(l.pr.stock - l.qty, 4) });
    l.serials.forEach(function (s) {
      var rec = sidx[l.pr.id + '|' + s];
      update_('SerialItems', rec.id, { status: 'sold', sale_id: sale.id });
      events.push({ serial: s, product_id: l.pr.id, product_name: l.pr.name, event: 'sale', ref_type: 'sale', ref_id: sale.id, ref_no: inv, party: sale.customer_name, qty: 1, amount: l.price, note: l.wExp ? 'Warranty until ' + l.wExp : '' });
    });
    if (!l.serials.length) events.push({ serial: '', product_id: l.pr.id, product_name: l.pr.name, event: 'sale', ref_type: 'sale', ref_id: sale.id, ref_no: inv, party: sale.customer_name, qty: l.qty, amount: l.total, note: l.wExp ? 'Warranty until ' + l.wExp : '' });
  });
  pays.forEach(function (x) { acctTxn_(x.account_id, 'in', x.amount, 'sale', sale.id, 'Sale ' + inv, user, date); });
  if (customer) insert_('CustomerLedger', { date: date, customer_id: customer.id, type: 'sale', ref_id: sale.id, ref_no: inv, debit: total, credit: cashPaid, note: 'Invoice ' + inv, voided: false });
  evBatch_(user, events);
  syncSerialCost_(serialIds_(lines));
  audit_(user, 'sale_create', inv);
  if (p.vat === true) setSaleVat_(sale, true); // POS "VAT invoice" tick

  var detail = saleDetail_({ id: sale.id }, user), sms = null;
  if (customer && p.send_sms !== false && !edit) {
    try { sms = sendSaleSms_(sale, lines.map(function (l) { return { name: l.pr.name, qty: l.qty }; }), customer); } catch (e) { sms = { ok: false, status: 'failed', response: String(e.message || e) }; }
  }
  detail.sms = sms;
  if (oldPaid > 0) detail.previous_due_payment = {amount:oldPaid,previous_balance:oldBalance,receipts:oldReceipts};
  return detail;
}
function addDays_(dateStr, days) {
  var d = new Date(dateStr + 'T12:00:00'); d.setDate(d.getDate() + days);
  return Utilities.formatDate(d, TZ_(), 'yyyy-MM-dd');
}

/* VAT invoice mark (Settings → Invoice → VAT, "only when I tick"): kept per sale in Settings 'svat_<YYYY-MM of the sale date>'
 * = { sale id: 1 }, so reprints, PDFs and invoice links show VAT by themselves. Totals, payments and profit never change. */
function saleVat_(s) { return !!(s && jsonSetting_('svat_' + String(s.date).slice(0, 7), {})[s.id]); }
function setSaleVat_(s, on) {
  var k = 'svat_' + String(s.date).slice(0, 7), m = jsonSetting_(k, {});
  if (on) m[s.id] = 1; else delete m[s.id];
  setSetting_(k, JSON.stringify(m));
}
function saleVatIds_() { var out = {}, m = settingsMap_(); Object.keys(m).forEach(function (k) { if (k.indexOf('svat_') === 0) { try { Object.keys(JSON.parse(m[k] || '{}') || {}).forEach(function (id) { out[id] = 1; }); } catch (e) {} } }); return out; }
/** Invoice page: an admin turns the VAT mark of a sale on or off afterwards (written in the Activity log). */
function saleVatSet_(p, user) {
  if (user.role !== 'admin') fail_('Only an admin can change the VAT mark of an invoice');
  var s = all_('Sales').filter(function (x) { return x.id === p.id; })[0]; if (!s) fail_('Invoice not found');
  branchRequire_('Sales', s.id);
  var on = p.vat === true; setSaleVat_(s, on);
  audit_(user, 'sale_vat', { invoice: s.invoice_no, vat: on });
  return saleDetail_({ id: s.id }, user);
}

function saleDetail_(p, user) {
  var s = all_('Sales').filter(function (x) { return x.id === p.id || x.invoice_no === p.id; })[0];
  if (!s) fail_('Invoice not found');
  branchRequire_('Sales', s.id);
  if (user && !can_(user, 'sales.all') && s.user_id !== user.id) fail_('Permission denied: this invoice belongs to another user');
  var items = all_('SaleItems').filter(function (i) { return i.sale_id === s.id; });
  var customer = s.customer_id ? all_('Customers').filter(function (c) { return c.id === s.customer_id; })[0] || null : null;
  var returns = all_('SalesReturns').filter(function (r) { return r.sale_id === s.id; });
  var retQty = {}, retValue = {};
  var retIds = {}; returns.forEach(function (r) { if (r.status === 'active') retIds[r.id] = 1; });
  all_('SalesReturnItems').forEach(function (x) { if (retIds[x.return_id]) { retQty[x.sale_item_id] = (retQty[x.sale_item_id] || 0) + x.qty; retValue[x.sale_item_id] = (retValue[x.sale_item_id] || 0) + x.total; } });
  // serials already taken back by an active return (from the rows this screen loads anyway; no serial table read)
  var retSers = {};
  all_('SalesReturnItems').forEach(function (x) { if (retIds[x.return_id] && x.serials) parseList_(x.serials).forEach(function (sn) { retSers[x.sale_item_id + '|' + String(sn).toLowerCase()] = 1; }); });
  var itemsOut = items.map(function (i) {
    var o = Object.assign({}, i); delete o._row; o.returned_qty = retQty[i.id] || 0; o.returned_value = round_(retValue[i.id] || 0); o.net_total = invoiceLineNet_(i, items, s);
    // serials still with the customer on this invoice (the ones a return can take back)
    if (i.serials) o.serials_left = parseList_(i.serials).filter(function (sn) { return !retSers[i.id + '|' + String(sn).toLowerCase()]; });
    return o;
  });
  // The seller's sign-in name (e.g. "roni") is what invoices print as Sold by / Served by.
  var seller = s.user_id ? all_('Users').filter(function (u) { return u.id === s.user_id; })[0] : null;
  s = Object.assign({}, s, { due_now: saleOpenDues_()[s.id] || 0, user_username: seller ? String(seller.username || '') : '' }); // copy: rows come from the shared per-request cache
  var out = { sale: s, items: itemsOut, customer: customer, returns: returns, vat: saleVat_(s) };
  var sold = []; items.forEach(function (i) { if (i.serials) sold = sold.concat(parseList_(i.serials)); });
  var pairs = sold.length ? imeiPairs_(sold) : {}; if (Object.keys(pairs).length) out.imei2 = pairs; // IMEI 2 of the phones on this invoice
  if (customer) { out.customer = Object.assign({}, customer); out.customer.balance = customerBalances_()[customer.id] || 0; }
  if (!user || !can_(user, 'cost')) out = stripCost_(out, user || { role: 'sales' });
  return out;
}

function salesList_(p, user) {
  if (p.invoice_search) need_(user, 'pos.invoice_search');
  var q = String(p.q || '').toLowerCase(), items = {}, matches = {};
  var invoiceQuery = p.invoice_search ? String(p.q || '').trim().toLowerCase().slice(0, 120) : '';
  var words = invoiceQuery ? invoiceQuery.split(/\s+/) : [], digits = invoiceQuery.replace(/\D/g, '');
  var customers = digits.length >= 3 ? indexBy_(all_('Customers')) : {};
  var products = p.group_id || p.category_id || p.brand_id ? indexBy_(all_('Products')) : null;
  if (!p.invoice_search) all_('SaleItems').forEach(function (i) {
    (items[i.sale_id] = items[i.sale_id] || []).push(i.name + ' x' + i.qty + (i.serials ? ' [' + i.serials + ']' : ''));
    var product = products && products[i.product_id];
    if (product && (!p.group_id || product.category_id === p.group_id) &&
      (!p.category_id || product.subcategory_id === p.category_id) && (!p.brand_id || product.brand_id === p.brand_id)) {
      matches[i.sale_id] = true;
    }
  });
  var own = !can_(user, 'sales.all'), dueNow = saleOpenDues_(), vatIds = saleVatIds_();
  var rows = all_('Sales').filter(function (x) {
    if (p.vat_only && !vatIds[x.id]) return false;
    if (own && x.user_id !== user.id) return false;
    if (!branchSees_('Sales', x.id)) return false;
    if (!p.include_edited && x.status === 'cancelled' && /^Edited — /.test(String(x.cancel_reason || ''))) return false;
    if (!inRange_(x.date, p.from, p.to)) return false;
    if (p.status && x.status !== p.status) return false;
    if (p.customer_id && x.customer_id !== p.customer_id) return false;
    if (p.user_id && x.user_id !== p.user_id) return false;
    if (products && !matches[x.id]) return false;
    if (p.only_due && !(dueNow[x.id] > 0.005)) return false;
    if (p.invoice_search) {
      var hay = (x.invoice_no + ' ' + (x.customer_name || '') + ' ' + (x.user_name || '')).toLowerCase();
      var party = customers[x.customer_id];
      var numberMatch = digits.length >= 3 && (String(x.invoice_no).replace(/\D/g, '').indexOf(digits) >= 0 ||
        (party && parseList_(party.phones).some(function (phone) { return phone.replace(/\D/g, '').indexOf(digits) >= 0; })));
      if (!numberMatch && !words.every(function (word) { return hay.indexOf(word) >= 0; })) return false;
    } else if (q && (x.invoice_no + ' ' + x.customer_name + ' ' + x.user_name + ' ' + (items[x.id] || []).join(' ')).toLowerCase().indexOf(q) < 0) return false;
    return true;
  }).sort(function (a, b) { return b._row - a._row; });
  if (p.invoice_search) rows = rows.slice(0, 300);
  if (p.limit !== undefined) { if (!Number.isInteger(Number(p.limit)) || Number(p.limit) < 1) fail_('Invalid invoice limit'); rows = rows.slice(0, Number(p.limit)); }
  var back = p.invoice_search ? {} : saleReturnStates_();
  var out = rows.map(function (x) { var o = Object.assign({}, x); delete o._row; o.items_text = (items[x.id] || []).join(', '); o.due_now = dueNow[x.id] || 0; if (vatIds[x.id]) o.vat = true; if (back[x.id]) o.return_state = back[x.id]; return o; });
  return stripCost_(out, user);
}

/* ============================================================================
 *  14. SALES RETURN / EXCHANGE
 * ========================================================================== */
/** Replay customer-held nonserial value, including replacements and return reversals. */
function customerHeldReturnCost_(si, quantity) {
  var claims = {}, lineItems = all_('SaleItems').filter(function(i) { return i.sale_id === si.sale_id && i.product_id === si.product_id; });
  all_('WarrantyClaims').forEach(function(c) {
    var replacement = valuation_(c.replacement);
    if (c.sale_id !== si.sale_id || c.product_id !== si.product_id || !replacement || replacement.kind !== 'unit') return;
    var log = repairLog_(c), lineId = replacement.sale_item_id || (log[0] && log[0].sale_item_id);
    if (!lineId) { if (lineItems.length !== 1) fail_('Legacy replacement invoice line is ambiguous; review it before returning stock'); lineId = lineItems[0].id; }
    if (lineId === si.id) claims[c.id] = replacement;
  });
  if (!Object.keys(claims).length) return null;
  var returns = {}, returnItems = {};
  all_('SalesReturns').forEach(function(r) { if (r.sale_id === si.sale_id) returns[r.id] = r; });
  all_('SalesReturnItems').forEach(function(i) { if (returns[i.return_id] && i.sale_item_id === si.id) returnItems[i.return_id] = i; });
  var heldQty = num_(si.qty), heldCost = num_(si.cost), seen = {}, replaced = {};
  all_('ItemEvents').forEach(function(e) {
    if (e.product_id !== si.product_id) return;
    if (e.event === 'warranty_replacement_out' && e.ref_type === 'claim' && claims[e.ref_id] && !replaced[e.ref_id]) {
      if (heldQty < 1 - 1e-9) fail_('Replacement/return history is inconsistent; review this invoice before returning stock');
      heldCost = round_(heldCost - heldCost / heldQty + num_(claims[e.ref_id].cost), 4); replaced[e.ref_id] = true;
    }
    var item = returnItems[e.ref_id], kind = e.event;
    if (e.ref_type !== 'sreturn' || !item || (kind !== 'sale_return' && kind !== 'return_cancelled') || seen[kind + '|' + e.ref_id]) return;
    seen[kind + '|' + e.ref_id] = true;
    var direction = kind === 'sale_return' ? -1 : 1;
    heldQty = round_(heldQty + direction * num_(item.qty), 4); heldCost = round_(heldCost + direction * num_(item.cost), 4);
  });
  var remaining = num_(si.qty);
  Object.keys(returnItems).forEach(function(id) { if (returns[id].status === 'active') remaining -= num_(returnItems[id].qty); });
  if (Object.keys(claims).some(function(id) { return !replaced[id]; }) || Math.abs(heldQty - remaining) > 0.00001 || heldQty <= 0 || heldCost < -0.0001)
    fail_('Replacement cost history is incomplete; review this invoice before returning stock');
  return round_(Math.max(heldCost, 0) * quantity / heldQty, 4);
}
function sreturnCreate_(p, user) {
  var sale = all_('Sales').filter(function (s) { return s.id === p.sale_id; })[0];
  if (!sale || sale.status !== 'active') fail_('Invoice not found or already cancelled');
  branchRequire_('Sales', sale.id);
  if (!can_(user, 'sales.all') && sale.user_id !== user.id) fail_('Permission denied: this invoice belongs to another user');
  var pmap = indexBy_(all_('Products')), sidx = serialIndex_();
  var sitems = all_('SaleItems').filter(function (i) { return i.sale_id === sale.id; });
  var retIds = {}; all_('SalesReturns').forEach(function (r) { if (r.sale_id === sale.id && r.status === 'active') retIds[r.id] = 1; });
  var retQty = {}, retValue = {}; all_('SalesReturnItems').forEach(function (x) { if (retIds[x.return_id]) { retQty[x.sale_item_id] = (retQty[x.sale_item_id] || 0) + x.qty; retValue[x.sale_item_id] = (retValue[x.sale_item_id] || 0) + x.total; } });
  var ratio = sale.subtotal > 0 ? sale.total / sale.subtotal : 1, lines = [], total = 0, costTotal = 0, seenLines = {}, seenSerials = {};

  (p.items || []).forEach(function (it) {
    var qty = num_(it.qty); if (qty <= 0) return;
    qty = inventoryQuantity_(it.qty, 'return');
    var si = sitems.filter(function (x) { return x.id === it.sale_item_id; })[0]; if (!si) fail_('Invoice line not found');
    if (seenLines[si.id]) fail_('Duplicate return line for ' + si.name);
    seenLines[si.id] = true;
    if ((!isDecimalUnit_(si.unit) || si.serials) && qty % 1 !== 0) fail_('Return quantity for ' + si.name + ' must be a whole number');
    var remaining = si.qty - (retQty[si.id] || 0);
    if (qty > remaining + 1e-9) fail_('Return quantity for ' + si.name + ' exceeds what is returnable (' + remaining + ')');
    var sers = [], cost = 0;
    if (si.serials) {
      var sold = parseList_(si.serials); sers = splitSerials_(it.serials);
      if (sers.length !== qty) fail_('Select ' + qty + ' serial number(s) being returned for ' + si.name);
      sers.forEach(function (s) {
        var key = si.product_id + '|' + s, rec = sidx[key];
        if (seenSerials[key]) fail_('Duplicate serial ' + s + ' in return');
        seenSerials[key] = true;
        if (sold.indexOf(s) < 0 || !rec || rec.status !== 'sold' || rec.sale_id !== sale.id) fail_('Serial ' + s + ' cannot be returned on this invoice');
        cost += rec.cost;
      });
    } else {
      var replacementCost = customerHeldReturnCost_(si, qty);
      cost = replacementCost === null ? round_(si.cost * ((retQty[si.id] || 0) + qty) / si.qty, 4) - round_(si.cost * (retQty[si.id] || 0) / si.qty, 4) : replacementCost;
    }
    var value = returnLineValue_(invoiceLineNet_(si, sitems, sale), si.qty, retQty[si.id] || 0, retValue[si.id] || 0, qty);
    lines.push({ si: si, pr: pmap[si.product_id], qty: qty, value: value, cost: round_(cost, 4), serials: sers });
    total += value; costTotal = round_(costTotal + round_(cost, 4), 4);
  });
  if (!lines.length) fail_('Select at least one item to return');
  total = round_(total);

  // The returned value first clears what is still owed on this invoice; only the rest can go back as cash.
  var maxCash = sale.customer_id ? round_(Math.max(total - (saleOpenDues_()[sale.id] || 0), 0)) : total;
  var rf = p.refund || {}, refund = 0, accId = '';
  if (rf.mode === 'adjust') {
    if (!sale.customer_id) fail_('Cash-sale invoices must be refunded from an account');
  } else {
    accId = rf.account_id; refund = round_(rf.amount === undefined ? maxCash : rf.amount);
    if (refund > 0.005 && !all_('Accounts').some(function (a) { return a.id === accId && a.active; })) fail_('Select the account used for the refund');
    if (refund < 0 || refund > total + 0.005) fail_('Refund must be between 0 and ' + total);
    if (refund > maxCash + 0.005) fail_('Cash refund can be at most ' + maxCash + ': ' + round_(total - maxCash) + ' of this return only clears the unpaid due on invoice ' + sale.invoice_no);
    if (!sale.customer_id && Math.abs(refund - total) > 0.005) fail_('Cash-sale returns must be refunded in full');
    if (refund <= 0.005) accId = '';
  }

  var no = nextNo_('seq_sreturn', 'SR-'), date = today_();
  var ret = insert_('SalesReturns', {
    return_no: no, date: date, sale_id: sale.id, invoice_no: sale.invoice_no, customer_id: sale.customer_id, customer_name: sale.customer_name,
    type: p.type === 'exchange' ? 'exchange' : 'return', total: total, cost: round_(costTotal, 4), refund: refund, refund_account_id: accId,
    note: p.note || '', status: 'active', user: user.name, created_at: now_()
  });
  insertMany_('SalesReturnItems', lines.map(function (l) {
    return { return_id: ret.id, sale_item_id: l.si.id, product_id: l.si.product_id, name: l.si.name, qty: l.qty, price: l.si.price, cost: l.cost, total: l.value, serials: l.serials.join(',') };
  }));
  var events = [], retRows = all_('SalesReturnItems').filter(function (x) { return x.return_id === ret.id; });
  lines.forEach(function (l, li) {
    if (!isService_(l.pr)) {
      // Returned goods go back at what they cost when they were sold (the supplier's purchase price),
      // never at the selling price. Non-serial items blend that cost into the weighted average.
      var cur = pmap[l.pr.id], oldStock = cur.stock, oldCost = cur.cost_price, newStock = round_(oldStock + l.qty, 4), newCost = oldCost;
      if (!isSerialProduct_(cur)) newCost = newStock > 0 ? round_((Math.max(oldStock, 0) * oldCost + l.cost) / (Math.max(oldStock, 0) + l.qty), 4) : oldCost;
      update_('Products', cur.id, { stock: newStock, cost_price: newCost });
      cur.stock = newStock; cur.cost_price = newCost;
      if (retRows[li]) update_('SalesReturnItems', retRows[li].id, { valuation: { stock: oldStock, cost: oldCost, after_stock: newStock, after_cost: newCost, serial_ids: l.serials.map(function (s) { return sidx[l.pr.id + '|' + s].id; }) } });
    }
    l.serials.forEach(function (s) {
      update_('SerialItems', sidx[l.pr.id + '|' + s].id, { status: 'in_stock', sale_id: '' });
      events.push({ serial: s, product_id: l.pr.id, product_name: l.pr.name, event: 'sale_return', ref_type: 'sreturn', ref_id: ret.id, ref_no: no, party: sale.customer_name, qty: 1, amount: l.si.price, note: 'Returned from ' + sale.invoice_no });
    });
    if (!l.serials.length) events.push({ serial: '', product_id: l.pr.id, product_name: l.pr.name, event: 'sale_return', ref_type: 'sreturn', ref_id: ret.id, ref_no: no, party: sale.customer_name, qty: l.qty, amount: l.value, note: 'Returned from ' + sale.invoice_no });
  });
  if (refund > 0) acctTxn_(accId, 'out', refund, 'sreturn', ret.id, 'Refund ' + no, user, date);
  if (sale.customer_id) insert_('CustomerLedger', { date: date, customer_id: sale.customer_id, type: 'sreturn', ref_id: ret.id, ref_no: no, debit: refund, credit: total, note: (ret.type === 'exchange' ? 'Exchange ' : 'Return ') + no + ' (' + sale.invoice_no + ')', voided: false });
  evBatch_(user, events);
  syncSerialCost_(serialIds_(lines));
  audit_(user, 'sreturn_create', no);
  return { return: ret, items: lines.map(function (l) { return { name: l.si.name, qty: l.qty, total: l.value }; }) };
}

/**
 * Exchange in one atomic request: the returned items go back to stock at their original cost (an
 * ordinary exchange return), and the replacement is sold on a new invoice at its own cost, so profit,
 * stock and serials follow both products. The return value pays for the replacement first:
 *  - customer profile: the return is credited to the customer and used on the new invoice; the
 *    difference is paid now (or left due), and any surplus stays as credit or is refunded now;
 *  - walk-in: the return is refunded through one account and the new invoice is paid through the same
 *    account, so only the difference actually changes hands; walk-ins must settle in full.
 */
/** Sales list status: 'exchange' (an active exchange on the invoice), 'returned' (every item came back) or
 *  'part_returned'. Cancelled returns do not count, so cancelling the return makes the invoice plain active again. */
function saleReturnStates_() {
  // Return values only (no item rows): every item back = the active returns are worth the whole invoice.
  var out = {}, value = {}, sales = null;
  all_('SalesReturns').forEach(function (r) {
    if (r.status !== 'active') return;
    if (r.type === 'exchange') out[r.sale_id] = 'exchange';
    value[r.sale_id] = (value[r.sale_id] || 0) + num_(r.total);
  });
  Object.keys(value).forEach(function (sid) {
    if (out[sid]) return;
    if (!sales) sales = indexBy_(all_('Sales'));
    var sale = sales[sid];
    out[sid] = sale && value[sid] >= num_(sale.total) - 0.005 ? 'returned' : 'part_returned';
  });
  return out;
}
function saleExchange_(p, user) {
  need_(user, 'pos'); // the replacement is a new sale
  var sale = all_('Sales').filter(function (s) { return s.id === p.sale_id; })[0];
  if (!sale || sale.status !== 'active') fail_('Invoice not found or already cancelled');
  var repl = Array.isArray(p.replacement) ? p.replacement.filter(function (x) { return x && num_(x.qty) > 0; }) : [];
  if (!repl.length) fail_('Add the replacement product(s). To take items back without a replacement, use Return');
  var replTotal = round_(sum_(repl, function (x) { return round_(num_(x.qty) * num_(x.price)); }));
  var diffPays = Array.isArray(p.payments) ? p.payments : [];
  var refundIn = p.refund || {}, refundWanted = round_(Math.max(num_(refundIn.amount), 0));
  var ret, detail, refundReceipt = null, creditUsed = 0, returnTotal;
  if (sale.customer_id) {
    ret = sreturnCreate_({ sale_id: sale.id, items: p.items, type: 'exchange', refund: { mode: 'adjust' }, note: p.note || '' }, user).return;
    returnTotal = round_(ret.total);
    if (p.expected_return_value !== undefined && Math.abs(num_(p.expected_return_value) - returnTotal) > 0.005) fail_('The return value changed. Reopen the exchange and check it again');
    var avail = Math.max(-(customerBalances_()[sale.customer_id] || 0), 0);
    creditUsed = round_(Math.min(returnTotal, replTotal, avail));
    if (p.expected_credit !== undefined && (!isFinite(Number(p.expected_credit)) || Math.abs(Number(p.expected_credit) - creditUsed) > 0.005))
      fail_('Customer balance changed. Reopen the exchange and check the available credit and payment');
    detail = saleCreate_({ customer_id: sale.customer_id, items: repl, payments: diffPays, credit_used: creditUsed, next_payment_date: p.next_payment_date,
      note: 'Exchange ' + ret.return_no + ' for ' + sale.invoice_no + (p.note ? ' · ' + p.note : ''), send_sms: false }, user);
    if (refundWanted > 0) {
      need_(user, 'customers'); // money handed back to the customer
      var surplus = round_(Math.max(returnTotal - replTotal, 0));
      var holding = round_(Math.max(-(customerBalances_()[sale.customer_id] || 0), 0));
      if (refundWanted > surplus + 0.005) fail_('Refund can be at most the exchange surplus of ' + surplus);
      if (refundWanted > holding + 0.005) fail_('Refund can be at most ' + holding + ': the rest of the surplus clears what the customer still owes');
      refundReceipt = customerPayment_({ customer_id: sale.customer_id, amount: refundWanted, account_id: refundIn.account_id, direction: 'pay', note: 'Exchange refund ' + ret.return_no }, user);
    }
  } else {
    var acc = all_('Accounts').filter(function (a) { return a.id === p.account_id && a.active; })[0];
    if (!acc) fail_('Select the account used for the exchange money');
    if (refundWanted > 0) fail_('Cash-sale exchanges settle through the selected account; leave the refund empty');
    ret = sreturnCreate_({ sale_id: sale.id, items: p.items, type: 'exchange', refund: { mode: 'cash', account_id: acc.id }, note: p.note || '' }, user).return;
    returnTotal = round_(ret.total);
    if (p.expected_return_value !== undefined && Math.abs(num_(p.expected_return_value) - returnTotal) > 0.005) fail_('The return value changed. Reopen the exchange and check it again');
    var covered = round_(Math.min(returnTotal, replTotal));
    var pays = (covered > 0 ? [{ account_id: acc.id, amount: covered }] : []).concat(diffPays);
    detail = saleCreate_({ items: repl, payments: pays, note: 'Exchange ' + ret.return_no + ' for ' + sale.invoice_no + (p.note ? ' · ' + p.note : ''), send_sms: false }, user);
  }
  if (Math.abs(num_(detail.sale.total) - replTotal) > 0.005) fail_('Replacement total mismatch; nothing was saved');
  if (saleVat_(sale)) setSaleVat_(detail.sale, true); // the exchange invoice is a VAT invoice when the first one was
  if (p.expected_total !== undefined && Math.abs(num_(p.expected_total) - replTotal) > 0.005) fail_('The replacement total changed. Reopen the exchange and check it again');
  update_('SalesReturns', ret.id, { note: 'Exchanged for ' + detail.sale.invoice_no + (p.note ? ' · ' + p.note : '') });
  audit_(user, 'sale_exchange', { from_invoice: sale.invoice_no, return_no: ret.return_no, new_invoice: detail.sale.invoice_no, return_value: returnTotal, replacement_total: replTotal, refund: refundWanted });
  return {
    return: { id: ret.id, return_no: ret.return_no, total: returnTotal },
    sale: detail,
    refund: refundReceipt ? { amount: refundReceipt.amount, account: refundReceipt.account, receipt_no: refundReceipt.receipt_no } : null,
    summary: { return_value: returnTotal, replacement_total: replTotal, difference: round_(replTotal - returnTotal), credit_used: creditUsed,
      paid_now: round_(num_(detail.sale.paid) - creditUsed - (sale.customer_id ? 0 : Math.min(returnTotal, replTotal))), refund: refundWanted, due: round_(num_(detail.sale.due)) }
  };
}
function sreturnsList_(p, user, allRows) {
  var q = String(p.q || '').toLowerCase(), items = {}, sales = indexBy_(all_('Sales'));
  all_('SalesReturnItems').forEach(function (i) { (items[i.return_id] = items[i.return_id] || []).push(i.name + ' x' + i.qty); });
  return all_('SalesReturns').filter(function (r) {
    if (!branchSees_('SalesReturns', r.id)) return false;
    if (!can_(user, 'sales.all') && (!sales[r.sale_id] || sales[r.sale_id].user_id !== user.id)) return false;
    return inRange_(r.date, p.from, p.to) && (!p.status || r.status === p.status) && (!q || (r.return_no + ' ' + r.invoice_no + ' ' + r.customer_name).toLowerCase().indexOf(q) >= 0);
  }).sort(function (a, b) { return b._row - a._row; }).map(function (r) {
    var o = Object.assign({}, r); delete o._row;
    o.items_text = (items[r.id] || []).join(', ');
    return o;
  });
}

/* ============================================================================
 *  15. PURCHASE RETURN
 * ========================================================================== */
function preturnCreate_(p, user) {
  var pur = all_('Purchases').filter(function (x) { return x.id === p.purchase_id; })[0];
  if (!pur || pur.status !== 'active') fail_('Purchase not found or cancelled');
  if (isBuyback_(pur)) fail_(pur.invoice_no + ' is a buy back from a customer; it cannot be returned to a supplier. Cancel it in Buy back instead');
  branchRequire_('Purchases', pur.id);
  var pmap = indexBy_(all_('Products')), sidx = serialIndex_();
  var pitems = all_('PurchaseItems').filter(function (i) { return i.purchase_id === pur.id; });
  var retIds = {}; all_('PurchaseReturns').forEach(function (r) { if (r.purchase_id === pur.id && r.status === 'active') retIds[r.id] = 1; });
  var retQty = {}, retValue = {}; all_('PurchaseReturnItems').forEach(function (x) { if (retIds[x.return_id]) { retQty[x.purchase_item_id] = (retQty[x.purchase_item_id] || 0) + x.qty; retValue[x.purchase_item_id] = (retValue[x.purchase_item_id] || 0) + x.total; } });
  var ratio = pur.subtotal > 0 ? pur.total / pur.subtotal : 1, lines = [], total = 0, seenLines = {}, seenSerials = {}, planned = {};

  (p.items || []).forEach(function (it) {
    var qty = num_(it.qty); if (qty <= 0) return;
    qty = inventoryQuantity_(it.qty, 'return');
    var pi = pitems.filter(function (x) { return x.id === it.purchase_item_id; })[0]; if (!pi) fail_('Purchase line not found');
    if (seenLines[pi.id]) fail_('Duplicate return line for ' + pi.name);
    seenLines[pi.id] = true;
    if ((!isDecimalUnit_(pi.unit) || pi.serials) && qty % 1 !== 0) fail_('Return quantity for ' + pi.name + ' must be a whole number');
    var remaining = pi.qty - (retQty[pi.id] || 0);
    if (qty > remaining + 1e-9) fail_('Return quantity for ' + pi.name + ' exceeds what is returnable (' + remaining + ')');
    var pr = pmap[pi.product_id]; if (!pr || isService_(pr)) fail_('Inventory product not found for ' + pi.name);
    var cur = planned[pr.id] || Object.assign({}, pr);
    if (cur.stock < qty - 1e-9) fail_('Only ' + cur.stock + ' of ' + pr.name + ' left in stock — cannot return ' + qty);
    var sers = [], inventoryCost = 0;
    if (pi.serials) {
      var bought = parseList_(pi.serials); sers = splitSerials_(it.serials);
      if (sers.length !== qty) fail_('Select ' + qty + ' serial number(s) to return for ' + pi.name);
      sers.forEach(function (s) {
        var key = pi.product_id + '|' + s, rec = sidx[key];
        if (seenSerials[key]) fail_('Duplicate serial ' + s + ' in return');
        seenSerials[key] = true;
        if (bought.indexOf(s) < 0 || !rec || rec.status !== 'in_stock' || rec.purchase_id !== pur.id) fail_('Serial ' + s + ' is not in stock from this purchase — it cannot be returned to the supplier');
        inventoryCost += rec.cost;
      });
    } else inventoryCost = round_(purchaseInventoryCost_(pi) * ((retQty[pi.id] || 0) + qty) / pi.qty, 4) - round_(purchaseInventoryCost_(pi) * (retQty[pi.id] || 0) / pi.qty, 4);
    inventoryCost = round_(inventoryCost, 4);
    var after = pi.serials ? { stock: round_(cur.stock - qty, 4), cost_price: cur.cost_price } : removeInventoryValue_(cur, qty, inventoryCost);
    var snapshot = { stock: cur.stock, cost: cur.cost_price, after_stock: after.stock, after_cost: after.cost_price, inventory_cost: inventoryCost, serial_ids: sers.map(function (s) { return sidx[pr.id + '|' + s].id; }) };
    cur.stock = after.stock; cur.cost_price = after.cost_price; planned[pr.id] = cur;
    var value = returnLineValue_(invoiceLineNet_(pi, pitems, pur), pi.qty, retQty[pi.id] || 0, retValue[pi.id] || 0, qty);
    lines.push({ pi: pi, pr: pr, qty: qty, value: value, serials: sers, valuation: snapshot }); total += value;
  });
  if (!lines.length) fail_('Select at least one item to return');
  total = round_(total);

  var rf = p.refund || {}, received = 0, accId = '';
  if (rf.mode !== 'adjust') {
    accId = rf.account_id; received = round_(rf.amount === undefined ? total : rf.amount);
    if (!all_('Accounts').some(function (a) { return a.id === accId && a.active; })) fail_('Select the account that received the refund');
    if (received < 0 || received > total + 0.005) fail_('Refund must be between 0 and ' + total);
    // Without a supplier ledger, an unrefunded part would be recorded nowhere.
    if (!pur.supplier_id && Math.abs(received - total) > 0.005) fail_('This purchase has no supplier, so the full return value (' + total + ') must be refunded to an account');
  } else if (!pur.supplier_id) fail_('This purchase has no supplier — record the refund against an account');

  var no = nextNo_('seq_preturn', 'PR-'), date = today_();
  var ret = insert_('PurchaseReturns', {
    return_no: no, date: date, purchase_id: pur.id, invoice_no: pur.invoice_no, supplier_id: pur.supplier_id, supplier_name: pur.supplier_name,
    total: total, received: received, account_id: accId, note: p.note || '', status: 'active', user: user.name, created_at: now_()
  });
  insertMany_('PurchaseReturnItems', lines.map(function (l) {
    return { return_id: ret.id, purchase_item_id: l.pi.id, product_id: l.pi.product_id, name: l.pi.name, qty: l.qty, cost: l.pi.cost, total: l.value, serials: l.serials.join(','), valuation: l.valuation };
  }));
  var events = [];
  lines.forEach(function (l) {
    update_('Products', l.pr.id, { stock: l.valuation.after_stock, cost_price: l.valuation.after_cost });
    l.serials.forEach(function (s) {
      update_('SerialItems', sidx[l.pr.id + '|' + s].id, { status: 'returned_supplier' });
      events.push({ serial: s, product_id: l.pr.id, product_name: l.pr.name, event: 'purchase_return', ref_type: 'preturn', ref_id: ret.id, ref_no: no, party: pur.supplier_name, qty: 1, amount: l.pi.cost, note: 'Returned to supplier from ' + pur.invoice_no });
    });
    if (!l.serials.length) events.push({ serial: '', product_id: l.pr.id, product_name: l.pr.name, event: 'purchase_return', ref_type: 'preturn', ref_id: ret.id, ref_no: no, party: pur.supplier_name, qty: l.qty, amount: l.value, note: 'Returned to supplier from ' + pur.invoice_no });
  });
  if (received > 0) acctTxn_(accId, 'in', received, 'preturn', ret.id, 'Supplier refund ' + no, user, date);
  if (pur.supplier_id) insert_('SupplierLedger', { date: date, supplier_id: pur.supplier_id, type: 'preturn', ref_id: ret.id, ref_no: no, debit: total, credit: received, note: 'Purchase return ' + no + ' (' + pur.invoice_no + ')', voided: false });
  evBatch_(user, events);
  syncSerialCost_(serialIds_(lines));
  audit_(user, 'preturn_create', no);
  return { return: ret };
}
function preturnsList_(p, user, allRows) {
  var q = String(p.q || '').toLowerCase(), items = {};
  all_('PurchaseReturnItems').forEach(function (i) { (items[i.return_id] = items[i.return_id] || []).push(i.name + ' x' + i.qty); });
  return all_('PurchaseReturns').filter(function (r) {
    if (!branchSees_('PurchaseReturns', r.id)) return false;
    return inRange_(r.date, p.from, p.to) && (!p.status || r.status === p.status) && (!q || (r.return_no + ' ' + r.invoice_no + ' ' + r.supplier_name).toLowerCase().indexOf(q) >= 0);
  }).sort(function (a, b) { return b._row - a._row; }).map(function (r) {
    var o = Object.assign({}, r); delete o._row;
    o.items_text = (items[r.id] || []).join(', ');
    return o;
  });
}

/* ============================================================================
 *  16. PAYMENTS (customer due collection / supplier payments) & EXPENSES
 * ========================================================================== */
/** _mem.__payForSale (set by the server only, never from the browser): the invoice this money is for — it is
 *  settled first (a courier's cash on delivery pays its own parcel); the rest pays older dues as usual. */
function customerPayment_(p, user) {
  var forSaleId = _mem.__payForSale || '';
  var c = all_('Customers').filter(function (x) { return x.id === p.customer_id; })[0]; if (!c) fail_('Customer not found');
  var amt = round_(p.amount); if (amt <= 0) fail_('Amount must be greater than 0');
  var acc = all_('Accounts').filter(function (a) { return a.id === p.account_id && a.active; })[0]; if (!acc) fail_('Select an account');
  var pay = p.direction === 'pay'; // pay = we hand money to the customer (refund of advance)
  var availableAdvance = round_(Math.max(-(customerBalances_()[c.id] || 0), 0));
  if (pay && amt > availableAdvance + 0.005) fail_('Advance refund cannot exceed available advance (' + availableAdvance + '). Refresh the customer balance');
  var ref = (!pay && forSaleId ? PAY_FOR_PREFIX + forSaleId + '|' : '') + uid_(), date = bookDate_(p.date, 'payment'), no = nextNo_('seq_cpay', 'CP-');
  acctTxn_(acc.id, pay ? 'out' : 'in', amt, 'cpay', ref, (pay ? 'Paid to ' : 'Collection from ') + c.name, user, date);
  var row = insert_('CustomerLedger', { date: date, customer_id: c.id, type: pay ? 'refund' : 'payment', ref_id: ref, ref_no: no, debit: pay ? amt : 0, credit: pay ? 0 : amt, note: (p.note || '') + ' [' + acc.name + ']', voided: false });
  audit_(user, 'customer_payment', { customer: c.name, amount: amt });
  var bal = customerBalances_()[c.id];
  // Part payment with a date for the rest: remind on that day. Any other collection clears an older promise.
  var t = today_(), next = !pay && bal > 0.005 && p.next_payment_date ? promiseDate_(p.next_payment_date, date > t ? date : t) : '';
  if (!pay) customerPromiseSet_(c.id, next);
  return { entry: row, date: date, balance: bal, receipt_no: no, customer: c.name, account: acc.name, amount: amt, next_payment_date: next };
}
/** Collection: the Customers permission (dues, ledger, refunds), or only "Collect due payments" — taking money from a
 *  customer, nothing else: no advance refund, and the reply does not show the customer's balance. */
function customerCollect_(p, user) {
  if (can_(user, 'customers')) return customerPayment_(p, user);
  if (!can_(user, 'collect')) fail_('Permission denied: ' + PERMS.collect);
  if (p.direction === 'pay') fail_('Only a payment from the customer can be taken here');
  var r = customerPayment_(Object.assign({}, p, { direction: 'receive' }), user);
  if (r && typeof r === 'object') { r = Object.assign({}, r); delete r.balance; }
  return r;
}
/* Payment page → Payments and Collection page → Collections: the payment history of suppliers / customers, and
 * fixing one payment in place. A supplier 'payment' is money out (debit), its 'refund' money back in (credit);
 * a customer 'payment' is a collection (credit), its 'refund' an advance paid back (debit). */
var PARTY_PAY = {
  supplier: { ledger: 'SupplierLedger', ref: 'spay', table: 'Suppliers', key: 'supplier_id', name: 'supplier', main: 'debit', label: ['Payment', 'Refund received'], txnNote: ['Paid to ', 'Received from '], what: 'Supplier' },
  customer: { ledger: 'CustomerLedger', ref: 'cpay', table: 'Customers', key: 'customer_id', name: 'customer', main: 'credit', label: ['Collection', 'Advance refund'], txnNote: ['Collection from ', 'Paid to '], what: 'Customer' }
};
/** Every payment in the dates, cancelled ones included with status 'cancelled'. Newest first. */
function partyPaymentsList_(kind, p) {
  var k = PARTY_PAY[kind], from = p.from || '', to = p.to || '', parties = indexBy_(all_(k.table)), accs = indexBy_(all_('Accounts')), txns = {};
  var fixed = _reqUser ? branchFixed_(_reqUser) : '', ab = accountBranches_();
  all_('AccountTxns').forEach(function (t) { if (t.ref_type === k.ref) txns[t.ref_id] = t; });
  var rows = [];
  all_(k.ledger).forEach(function (l) {
    if ((l.type !== 'payment' && l.type !== 'refund') || !inRange_(l.date, from, to)) return;
    var t = txns[l.ref_id] || {}, x = parties[l[k.key]] || {}, main = l.type === 'payment';
    if (fixed && t.account_id && ab[t.account_id] && ab[t.account_id] !== fixed) return;
    var r = { id: l.id, date: String(l.date).slice(0, 10), ref_no: l.ref_no || '', phone: parseList_(x.phones)[0] || '',
      type: k.label[main ? 0 : 1], account_id: t.account_id || '', account: (accs[t.account_id] || {}).name || '', by: t.user || '', note: cleanPayNote_(l.note),
      amount: round_(main ? num_(l[k.main]) : -num_(l[k.main === 'debit' ? 'credit' : 'debit'])), status: l.voided ? 'cancelled' : 'active' };
    r[k.key] = l[k.key]; r[k.name] = x.name || '(deleted)';
    if (kind === 'customer' && String(l.ref_id).indexOf(PAY_FOR_PREFIX) === 0) r.for_invoice = true;
    rows.push(r);
  });
  return rows.sort(function (a, b) { return b.date.localeCompare(a.date) || String(b.ref_no).localeCompare(String(a.ref_no), undefined, { numeric: true }); });
}
function supplierPaymentsList_(p) { return partyPaymentsList_('supplier', p); }
function customerPaymentsList_(p) { return partyPaymentsList_('customer', p); }
/** Fix a payment in place (same receipt no.): note changes freely; the party, amount, account or date move money, so
 *  they need an admin password, and closed days / books stay protected. Every change is audited. */
function partyPaymentEdit_(kind, p, user) {
  var k = PARTY_PAY[kind], other = k.main === 'debit' ? 'credit' : 'debit';
  var l = all_(k.ledger).filter(function (x) { return x.id === p.id; })[0];
  if (!l || (l.type !== 'payment' && l.type !== 'refund')) fail_('Payment not found');
  if (l.voided) fail_('A cancelled payment cannot be edited');
  lockCheck_(l.date, 'a payment');
  var txns = all_('AccountTxns').filter(function (t) { return t.ref_type === k.ref && t.ref_id === l.ref_id && !t.voided; });
  if (txns.length !== 1) fail_('The account entry of this payment is missing or duplicated. Review it before editing');
  var t = txns[0], main = l.type === 'payment';
  var parties = indexBy_(all_(k.table)), x = parties[p[k.key] || l[k.key]]; if (!x) fail_(k.what + ' not found');
  var oldAmt = round_(num_(l[main ? k.main : other]));
  var amt = p.amount === undefined || p.amount === null || p.amount === '' ? oldAmt : round_(p.amount); if (!(amt > 0)) fail_('Amount must be greater than 0');
  var accs = indexBy_(all_('Accounts')), acc = accs[p.account_id || t.account_id];
  if (!acc) fail_('Select an account');
  if (acc.id !== t.account_id && !acc.active) fail_('Select an active account');
  var date = bookDate_(p.date || String(l.date).slice(0, 10), 'payment');
  var oldNote = cleanPayNote_(l.note), note = String(p.note === undefined || p.note === null ? oldNote : p.note).trim().slice(0, 500);
  var moved = x.id !== l[k.key];
  var moneyChanged = Math.abs(amt - oldAmt) > 0.004 || acc.id !== t.account_id || date !== String(l.date).slice(0, 10) || moved;
  if (!moneyChanged && note === oldNote) fail_('No changes to save');
  if (moved && kind === 'customer' && String(l.ref_id).indexOf(PAY_FOR_PREFIX) === 0) fail_('This collection was taken against an invoice, so its customer cannot be changed. Cancel it and collect again');
  if (kind === 'customer' && !main && (moved || amt > oldAmt)) {
    var bal = customerBalances_()[x.id] || 0, avail = round_(Math.max(-(bal - (moved ? 0 : oldAmt)), 0));
    if (amt > avail + 0.005) fail_('Advance refund cannot exceed available advance (' + avail + ')');
  }
  if (moneyChanged) { confirmAdmin_(user, p.password); dayLockCheck_(t.account_id, t.date); dayLockCheck_(acc.id, date); }
  var before = { party: (parties[l[k.key]] || {}).name || '', date: String(l.date).slice(0, 10), amount: oldAmt, account: (accs[t.account_id] || {}).name || '', note: oldNote };
  update_('AccountTxns', t.id, { account_id: acc.id, amount: amt, date: date, note: k.txnNote[main ? 0 : 1] + x.name });
  var ch = { date: date, note: (note ? note + ' ' : '') + '[' + acc.name + ']' };
  ch[k.key] = x.id; ch[main ? k.main : other] = amt; ch[main ? other : k.main] = 0;
  var upd = update_(k.ledger, l.id, ch);
  audit_(user, kind + '_payment_edit', { receipt: l.ref_no, before: before, after: { party: x.name, date: date, amount: amt, account: acc.name, note: note } });
  var o = Object.assign({}, upd); delete o._row;
  return o;
}
function supplierPaymentEdit_(p, user) { return partyPaymentEdit_('supplier', p, user); }
function customerPaymentEdit_(p, user) { return partyPaymentEdit_('customer', p, user); }
function supplierPayment_(p, user) {
  var s = all_('Suppliers').filter(function (x) { return x.id === p.supplier_id; })[0]; if (!s) fail_('Supplier not found');
  var amt = round_(p.amount); if (amt <= 0) fail_('Amount must be greater than 0');
  var acc = all_('Accounts').filter(function (a) { return a.id === p.account_id && a.active; })[0]; if (!acc) fail_('Select an account');
  var recv = p.direction === 'receive';
  var ref = uid_(), date = bookDate_(p.date, 'payment'), no = nextNo_('seq_spay', 'SP-');
  acctTxn_(acc.id, recv ? 'in' : 'out', amt, 'spay', ref, (recv ? 'Received from ' : 'Paid to ') + s.name, user, date);
  var row = insert_('SupplierLedger', { date: date, supplier_id: s.id, type: recv ? 'refund' : 'payment', ref_id: ref, ref_no: no, debit: recv ? 0 : amt, credit: recv ? amt : 0, note: (p.note || '') + ' [' + acc.name + ']', voided: false });
  audit_(user, 'supplier_payment', { supplier: s.name, amount: amt });
  return { entry: row, balance: supplierBalances_()[s.id], receipt_no: no };
}
/* ---- Supplier rebates: a discount the supplier gives after the purchase. It lowers what we owe, moves no money,
 * and counts as other income ("Supplier rebates") — product costs and past profits are not touched.
 * A received rebate is a SupplierLedger row of type 'rebate' (ref_id = the purchase it belongs to, when one was chosen);
 * rebates that were promised but not received yet wait in Settings 'rebates_pending'. */
var REBATE_KINDS = { invoice: 'Invoice rebate', target: 'Target bonus', price: 'Price protection', cash: 'Cash payment discount', other: 'Other rebate' };
function rebateKind_(k) { var key = String(k || 'invoice'); if (!REBATE_KINDS[key]) fail_('Choose the kind of rebate'); return key; }
function rebateReason_(v) { var t = String(v || '').replace(/\s+/g, ' ').trim().slice(0, 200); if (t.length < 3) fail_('Write the reason for the rebate (for example the invoice or offer it is for)'); return t; }
function rebateParse_(l, purchases) {
  var note = String(l.note || ''), kind = 'other', reason = note;
  Object.keys(REBATE_KINDS).forEach(function (k) { if (note.indexOf(REBATE_KINDS[k] + ' — ') === 0) { kind = k; reason = note.slice(REBATE_KINDS[k].length + 3); } });
  var pur = purchases ? purchases[l.ref_id] : null;
  return { id: l.id, date: String(l.date).slice(0, 10), supplier_id: l.supplier_id, ref_no: l.ref_no, amount: round_(num_(l.debit)), kind: kind, kind_label: REBATE_KINDS[kind], reason: reason,
    purchase_id: pur ? pur.id : '', purchase_no: pur ? pur.invoice_no : '' };
}
function rebateRows_() {
  var purchases = indexBy_(all_('Purchases'));
  return all_('SupplierLedger').filter(function (l) { return l.type === 'rebate' && !l.voided; }).map(function (l) { return rebateParse_(l, purchases); });
}
/** Rebates received in a period; with `key` also grouped (for the profit timeline). */
function rebateTotal_(from, to, key, fixed) {
  var total = 0, by = {}, docs = fixed ? indexBy_(all_('Purchases')) : null;
  all_('SupplierLedger').forEach(function (l) {
    if (docs && (!docs[l.ref_id] || !branchSees_('Purchases', l.ref_id))) return;
    if (l.type !== 'rebate' || l.voided || !inRange_(l.date, from, to)) return;
    var a = num_(l.debit); total += a; if (key) by[key(l.date)] = (by[key(l.date)] || 0) + a;
  });
  return key ? by : round_(total);
}
function rebatesPending_() { var v = null; try { v = JSON.parse(getSetting_('rebates_pending', '[]')); } catch (e) {} return Array.isArray(v) ? v : []; }
function rebatePurchase_(supplier, id) {
  if (!id) return null;
  var pur = all_('Purchases').filter(function (x) { return x.id === id; })[0];
  if (!pur || pur.supplier_id !== supplier.id) fail_('That purchase is not from ' + supplier.name);
  if (pur.status !== 'active') fail_('That purchase is cancelled');
  return pur;
}
/** What the rebate window needs: this supplier's purchases (newest first) and the rebates still promised. */
function rebateOptions_(p) {
  var s = all_('Suppliers').filter(function (x) { return x.id === p.supplier_id; })[0]; if (!s) fail_('Supplier not found');
  var got = {}; rebateRows_().forEach(function (r) { if (r.purchase_id) got[r.purchase_id] = round_((got[r.purchase_id] || 0) + r.amount); });
  var purchases = all_('Purchases').filter(function (x) { return x.supplier_id === s.id && x.status === 'active'; })
    .sort(function (a, b) { return String(b.date).localeCompare(String(a.date)) || b._row - a._row; }).slice(0, 60)
    .map(function (x) { return { id: x.id, invoice_no: x.invoice_no, supplier_invoice: x.supplier_invoice || '', date: String(x.date).slice(0, 10), total: x.total, rebated: got[x.id] || 0 }; });
  return { kinds: REBATE_KINDS, purchases: purchases, pending: rebatesPending_().filter(function (r) { return r.supplier_id === s.id; }), balance: supplierBalances_()[s.id] || 0 };
}
function supplierRebate_(p, user) {
  var s = all_('Suppliers').filter(function (x) { return x.id === p.supplier_id; })[0]; if (!s) fail_('Supplier not found');
  var amt = round_(p.amount); if (!(amt > 0)) fail_('Rebate amount must be greater than 0');
  var kind = rebateKind_(p.kind), reason = rebateReason_(p.note), pur = rebatePurchase_(s, p.purchase_id);
  var pending = rebatesPending_(), was = p.pending_id ? pending.filter(function (r) { return r.id === p.pending_id && r.supplier_id === s.id; })[0] : null;
  if (p.pending_id && !was) fail_('That promised rebate is no longer waiting. Refresh and try again');
  var date = bookDate_(p.date, 'rebate'), no = nextNo_('seq_sla', 'SLA-'), ref = adjustRef_(p.ref);
  var row = insert_('SupplierLedger', { date: date, supplier_id: s.id, type: 'rebate', ref_id: pur ? pur.id : uid_(), ref_no: no, debit: amt, credit: 0, note: REBATE_KINDS[kind] + ' — ' + reason + (ref ? ADJ_REF + ref : ''), voided: false });
  if (was) setSetting_('rebates_pending', JSON.stringify(pending.filter(function (r) { return r.id !== was.id; })));
  audit_(user, 'supplier_rebate', { supplier: s.name, ref: no, amount: amt, kind: REBATE_KINDS[kind], purchase: pur ? pur.invoice_no : '', reason: reason, reference: ref });
  return { entry: row, receipt_no: no, balance: supplierBalances_()[s.id] };
}
/** A rebate the supplier promised but has not given yet: only a reminder, the books do not change. */
function rebatePromise_(p, user) {
  var s = all_('Suppliers').filter(function (x) { return x.id === p.supplier_id; })[0]; if (!s) fail_('Supplier not found');
  var amt = round_(p.amount); if (!(amt > 0)) fail_('Rebate amount must be greater than 0');
  var kind = rebateKind_(p.kind), reason = rebateReason_(p.note), pur = rebatePurchase_(s, p.purchase_id);
  var expected = p.expected ? String(p.expected).slice(0, 10) : ''; if (expected && !isDate_(expected)) fail_('Choose a valid expected date');
  var list = rebatesPending_(); if (list.length >= 200) fail_('Too many promised rebates are waiting. Receive or cancel some first');
  var rec = { id: uid_(), supplier_id: s.id, supplier: s.name, kind: kind, amount: amt, purchase_id: pur ? pur.id : '', purchase_no: pur ? pur.invoice_no : '', note: reason, ref: adjustRef_(p.ref), expected: expected, created: today_(), user: user.name };
  list.push(rec); setSetting_('rebates_pending', JSON.stringify(list));
  audit_(user, 'rebate_promised', { supplier: s.name, amount: amt, kind: REBATE_KINDS[kind], reason: reason });
  return { promise: rec, pending: list.filter(function (r) { return r.supplier_id === s.id; }) };
}
function rebatePromiseCancel_(p, user) {
  var list = rebatesPending_(), rec = list.filter(function (r) { return r.id === p.id; })[0]; if (!rec) fail_('That promised rebate is no longer waiting');
  var reason = String(p.reason || '').trim().slice(0, 200); if (!reason) fail_('Write why the promised rebate is dropped');
  setSetting_('rebates_pending', JSON.stringify(list.filter(function (r) { return r.id !== rec.id; })));
  audit_(user, 'rebate_promise_cancelled', { supplier: rec.supplier, amount: rec.amount, reason: reason });
  return { pending: rebatesPending_().filter(function (r) { return r.supplier_id === rec.supplier_id; }) };
}
function statement_(table, key, parties, sign, p) {
  var party = parties.filter(function (x) { return x.id === p[key]; })[0]; if (!party) fail_('Not found');
  var rows = all_(table).filter(function (l) { return l[key] === party.id && !l.voided; }).sort(function (a, b) { return String(a.date).localeCompare(String(b.date)) || a._row - b._row; });
  var run = party.opening_balance, opening = party.opening_balance, out = [];
  rows.forEach(function (l) {
    if (p.from && l.date < p.from) { run += sign * (l.debit - l.credit); opening = run; return; }
    if (p.to && l.date > p.to) return;
    run += sign * (l.debit - l.credit);
    out.push({ id: l.id, date: l.date, type: l.type, ref_no: l.ref_no, note: l.note, debit: l.debit, credit: l.credit, balance: round_(run) });
  });
  return { party: party.name, phones: party.phones, address: party.addresses || party.address || '', opening: round_(opening), closing: round_(run), rows: out };
}
/* ---- Party ledger adjustments (Party Ledger Adjust, admin only): raise or lower what a customer owes us or what we
 * owe a supplier. No money moves. A supplier deduction is a rebate (type 'rebate', counted as other income); every other
 * adjustment is a ledger row of type 'adjust' (ref_id = the invoice it is for, when one was chosen). A customer deduction is
 * a due written off: it lowers profit ("Customer dues written off"). An addition of type Missed charge or Other addition is
 * real income (customer) or cost (supplier) and counts in profit; a Correction only fixes the balance.
 * Notes read '<Type label> — <reason>' plus ' · Ref: <reference no>' when one was given. */
var ADJ_REF = ' · Ref: ';
var ADJUST_TYPES = {
  customer: { add: { charge: 'Missed charge', correction: 'Correction', other: 'Other addition' },
              ded: { leftover: 'Leftover due written off', discount: 'Late discount', baddebt: 'Bad debt (will not pay)', other: 'Other deduction' } },
  supplier: { add: { charge: 'Missed charge', correction: 'Correction', other: 'Other addition' }, ded: REBATE_KINDS }
};
function adminOnly_(user) { if (!user || user.role !== 'admin') fail_('Only an admin can use Party Ledger Adjust'); }
function adjustRef_(v) { return String(v || '').replace(/\s+/g, ' ').trim().slice(0, 60); }
function adjustKind_(k) { if (k !== 'customer' && k !== 'supplier') fail_('Choose customer or supplier'); return k; }
/** Reads an adjustment / rebate ledger row back into its parts. */
function adjustParse_(kind, l, docs) {
  var note = String(l.note || ''), ref = '', at = note.lastIndexOf(ADJ_REF);
  if (at >= 0) { ref = note.slice(at + ADJ_REF.length); note = note.slice(0, at); }
  var dir = kind === 'customer' ? (num_(l.debit) > 0 ? 'add' : 'ded') : (l.type === 'rebate' || num_(l.debit) > 0 ? 'ded' : 'add');
  var types = ADJUST_TYPES[kind][dir], type = 'other', label = types.other || 'Other', reason = note;
  Object.keys(types).forEach(function (k) { if (note.indexOf(types[k] + ' — ') === 0) { type = k; label = types[k]; reason = note.slice(types[k].length + 3); } });
  var doc = docs ? docs[l.ref_id] : null;
  return { id: l.id, date: String(l.date).slice(0, 10), party_id: l[kind + '_id'], ref_no: l.ref_no, dir: dir, type: type, type_label: label, reason: reason, reference: ref,
    amount: round_(num_(l.debit) + num_(l.credit)), invoice_id: doc ? doc.id : '', invoice_no: doc ? doc.invoice_no : '', ledger_type: l.type };
}
function adjustInvoice_(kind, party, id) {
  if (!id) return null;
  var doc = all_(kind === 'customer' ? 'Sales' : 'Purchases').filter(function (x) { return x.id === id; })[0];
  if (!doc || doc[kind + '_id'] !== party.id) fail_('That invoice is not ' + party.name + "'s");
  if (doc.status !== 'active') fail_('That invoice is cancelled');
  return doc;
}
/** What the adjust page needs for one party: balance, recent invoices with what is still due, promised rebates. */
function adjustOptions_(p, user) {
  adminOnly_(user);
  var kind = adjustKind_(p.kind), party = all_(kind === 'customer' ? 'Customers' : 'Suppliers').filter(function (x) { return x.id === p.party_id; })[0];
  var out = { types: ADJUST_TYPES[kind], balance: 0, invoices: [], pending: [] };
  if (!party) return out;
  var open = kind === 'customer' ? saleOpenDues_() : purchaseOpenDues_();
  out.balance = round_((kind === 'customer' ? customerBalances_() : supplierBalances_())[party.id] || 0);
  out.invoices = all_(kind === 'customer' ? 'Sales' : 'Purchases').filter(function (x) { return x[kind + '_id'] === party.id && x.status === 'active'; })
    .sort(function (a, b) { return String(b.date).localeCompare(String(a.date)) || b._row - a._row; }).slice(0, 80)
    .map(function (x) { return { id: x.id, invoice_no: x.invoice_no, supplier_invoice: x.supplier_invoice || '', date: String(x.date).slice(0, 10), total: round_(x.total), due: round_(open[x.id] || 0) }; });
  if (kind === 'supplier') out.pending = rebatesPending_().filter(function (r) { return r.supplier_id === party.id; });
  return out;
}
/** Save an adjustment. Supplier deductions go through the rebate path (also receives / promises rebates). */
function ledgerAdjust_(p, user) {
  adminOnly_(user);
  var kind = adjustKind_(p.kind), dir = p.dir === 'add' ? 'add' : p.dir === 'ded' ? 'ded' : fail_('Choose Addition or Deduction');
  var party = all_(kind === 'customer' ? 'Customers' : 'Suppliers').filter(function (x) { return x.id === p.party_id; })[0];
  if (!party) fail_('Choose the ' + kind);
  var types = ADJUST_TYPES[kind][dir], type = String(p.type || ''); if (!types[type]) fail_('Choose the adjustment type');
  var amt = round_(p.amount); if (!(amt > 0)) fail_('Amount must be greater than 0');
  var reason = String(p.reason || '').replace(/\s+/g, ' ').trim().slice(0, 200); if (reason.length < 3) fail_('Write the reason for the adjustment');
  if (kind === 'supplier' && dir === 'ded') {
    var q = { supplier_id: party.id, kind: type, amount: amt, purchase_id: p.invoice_id || '', note: reason, date: p.date, ref: p.ref, pending_id: p.pending_id, expected: p.expected };
    if (p.promised) return rebatePromise_(q, user);
    var r = supplierRebate_(q, user);
    return { ref_no: r.receipt_no, balance: round_(r.balance || 0) };
  }
  var doc = adjustInvoice_(kind, party, p.invoice_id), ref = adjustRef_(p.ref);
  if (kind === 'customer' && dir === 'ded') {
    var owed = round_(customerBalances_()[party.id] || 0);
    if (amt > owed + 0.005) fail_(party.name + ' owes ' + owed + '. A deduction cannot be more than that');
    if (doc) { var left = round_(saleOpenDues_()[doc.id] || 0); if (amt > left + 0.005) fail_(doc.invoice_no + ' has ' + left + ' still due. A deduction cannot be more than that'); }
  }
  var date = bookDate_(p.date, 'adjustment'), no = nextNo_(kind === 'customer' ? 'seq_cla' : 'seq_sla', kind === 'customer' ? 'CLA-' : 'SLA-');
  var up = kind === 'customer' ? dir === 'add' : dir === 'ded'; // debit side for this ledger
  var row = { date: date, type: 'adjust', ref_id: doc ? doc.id : uid_(), ref_no: no, debit: up ? amt : 0, credit: up ? 0 : amt, note: types[type] + ' — ' + reason + (ref ? ADJ_REF + ref : ''), voided: false };
  row[kind + '_id'] = party.id;
  insert_(kind === 'customer' ? 'CustomerLedger' : 'SupplierLedger', row);
  audit_(user, 'ledger_adjust', { party: party.name, kind: kind, ref: no, direction: dir === 'add' ? 'Addition' : 'Deduction', type: types[type], amount: amt, invoice: doc ? doc.invoice_no : '', reason: reason, reference: ref });
  return { ref_no: no, balance: round_((kind === 'customer' ? customerBalances_() : supplierBalances_())[party.id] || 0) };
}
/** Recent adjustments of one kind (newest first), with who saved them. */
function adjustList_(p, user) {
  adminOnly_(user);
  var kind = adjustKind_(p.kind), table = kind === 'customer' ? 'CustomerLedger' : 'SupplierLedger';
  var parties = indexBy_(all_(kind === 'customer' ? 'Customers' : 'Suppliers')), docs = indexBy_(all_(kind === 'customer' ? 'Sales' : 'Purchases'));
  var by = {};
  all_('AuditLog').forEach(function (a) {
    if (a.action !== 'ledger_adjust' && a.action !== 'supplier_rebate') return;
    try { var d = JSON.parse(a.detail || '{}'); if (d.ref) by[d.ref] = a.user; } catch (e) {}
  });
  var limit = Math.min(Math.max(Number(p.limit) || 100, 1), 500);
  var rows = all_(table).filter(function (l) { return !l.voided && (l.type === 'adjust' || l.type === 'rebate'); })
    .sort(function (a, b) { return String(b.date).localeCompare(String(a.date)) || b._row - a._row; }).slice(0, limit)
    .map(function (l) { var x = adjustParse_(kind, l, docs); x.party = (parties[x.party_id] || {}).name || ''; x.by = by[l.ref_no] || ''; return x; });
  return { rows: rows, pending: kind === 'supplier' ? rebatesPending_() : [] };
}
/** Customer dues written off in a period (customer 'adjust' deductions); with `key` grouped for the profit timeline. */
function writeoffTotal_(from, to, key, fixed) {
  var total = 0, by = {}, docs = fixed ? indexBy_(all_('Sales')) : null;
  all_('CustomerLedger').forEach(function (l) {
    if (docs && (!docs[l.ref_id] || !branchSees_('Sales', l.ref_id))) return;
    if (l.type !== 'adjust' || l.voided || !(num_(l.credit) > 0) || !inRange_(l.date, from, to)) return;
    var a = num_(l.credit); total += a; if (key) by[key(l.date)] = (by[key(l.date)] || 0) + a;
  });
  return key ? by : round_(total);
}
/** Party Ledger Adjust additions that are real income or cost: a missed charge or another addition — not a Correction,
 *  which only fixes a wrong balance. side 'customer' = charges added to customers (other income); 'supplier' = charges
 *  suppliers added to what we owe (a cost). With `key` grouped for the profit timeline. */
function ledgerChargeTotal_(side, from, to, key, fixed) {
  var cust = side === 'customer', table = cust ? 'CustomerLedger' : 'SupplierLedger', correction = ADJUST_TYPES[side].add.correction + ' — ';
  var total = 0, by = {}, docs = fixed ? indexBy_(all_(cust ? 'Sales' : 'Purchases')) : null;
  all_(table).forEach(function (l) {
    if (docs && (!docs[l.ref_id] || !branchSees_(cust ? 'Sales' : 'Purchases', l.ref_id))) return;
    if (l.type !== 'adjust' || l.voided || !inRange_(l.date, from, to)) return;
    var a = num_(cust ? l.debit : l.credit); // an addition raises the balance: customer debit, supplier credit
    if (!(a > 0) || String(l.note || '').indexOf(correction) === 0) return;
    total += a; if (key) by[key(l.date)] = (by[key(l.date)] || 0) + a;
  });
  return key ? by : round_(total);
}
function reverseAdjust_(p, user, reason) {
  adminOnly_(user);
  var table = p.type === 'cadjust' ? 'CustomerLedger' : 'SupplierLedger';
  var row = all_(table).filter(function (x) { return x.id === p.id; })[0];
  if (!row || row.voided) fail_('Adjustment not found or already cancelled');
  if (row.type !== 'adjust' && !(table === 'SupplierLedger' && row.type === 'rebate')) fail_('Only adjustments can be cancelled here');
  update_(table, row.id, { voided: true });
  return true;
}

/* ---- Customer / Supplier Ledger Report (admin only): every party in a period, or one party in full with the items of
 * each invoice, the account money went through, adjustments with their reason, and dues by age. */
var LEDGER_ENTRY = { sale: 'sale', purchase: 'sale', payment: 'payment', refund: 'payment', sreturn: 'return', preturn: 'return', adjust: 'adjust', rebate: 'adjust' };
function ledgerReport_(p, user) {
  adminOnly_(user);
  var kind = adjustKind_(p.kind), cust = kind === 'customer', sign = cust ? 1 : -1, key = kind + '_id';
  var from = p.from ? String(p.from).slice(0, 10) : '', to = p.to ? String(p.to).slice(0, 10) : '';
  if ((from && !isDate_(from)) || (to && !isDate_(to))) fail_('Choose valid dates');
  if (from && to && from > to) fail_('The start date is after the end date');
  var parties = all_(cust ? 'Customers' : 'Suppliers'), docs = indexBy_(all_(cust ? 'Sales' : 'Purchases'));
  var open = cust ? saleOpenDues_() : purchaseOpenDues_(), today = today_();
  var one = p.party_id ? parties.filter(function (x) { return x.id === p.party_id; })[0] : null;
  if (p.party_id && !one) fail_((cust ? 'Customer' : 'Supplier') + ' not found');
  var ledger = all_(cust ? 'CustomerLedger' : 'SupplierLedger').filter(function (l) { return !l.voided && (!one || l[key] === one.id); })
    .sort(function (a, b) { return String(a.date).localeCompare(String(b.date)) || a._row - b._row; });
  // what one ledger row means for the totals: + raises the balance (sale / purchase), − lowers it
  var split = function (l) {
    var up = round_(sign * (num_(l.debit) - num_(l.credit))), t = l.type, o = { sales: 0, returns: 0, paid: 0, adjusted: 0 };
    if (t === 'sale' || t === 'purchase') { o.sales = round_(cust ? num_(l.debit) : num_(l.credit)); o.paid = round_(cust ? num_(l.credit) : num_(l.debit)); }
    else if (t === 'sreturn' || t === 'preturn') { o.returns = round_(cust ? num_(l.credit) : num_(l.debit)); o.paid = round_(-up - o.returns); }
    else if (t === 'adjust' || t === 'rebate') o.adjusted = -up;
    else o.paid = -up;
    return o;
  };
  var age = function (pid) { // invoices still due, oldest first, with how many days old they are
    return Object.keys(docs).filter(function (id) { var d = docs[id]; return d[key] === pid && d.status === 'active' && (open[id] || 0) > 0.004; })
      .map(function (id) { var d = docs[id]; return { id: id, invoice_no: d.invoice_no, date: String(d.date).slice(0, 10), due: round_(open[id]), days: Math.max(daysBetween_(String(d.date).slice(0, 10), today), 0) }; })
      .sort(function (a, b) { return b.days - a.days; });
  };
  var sum = { opening: 0, sales: 0, returns: 0, paid: 0, adjusted: 0, closing: 0, invoices: 0, payments: 0, return_count: 0, adjust_count: 0, add: 0, ded: 0 };
  var add = function (o, l) {
    var x = split(l); o.sales += x.sales; o.returns += x.returns; o.paid += x.paid; o.adjusted += x.adjusted;
    if (LEDGER_ENTRY[l.type] === 'sale') o.invoices++; else if (LEDGER_ENTRY[l.type] === 'return') o.return_count++; else if (LEDGER_ENTRY[l.type] === 'adjust') { o.adjust_count++; if (x.adjusted < 0) o.add -= x.adjusted; else o.ded += x.adjusted; } else o.payments++;
    if (LEDGER_ENTRY[l.type] === 'sale' && x.paid > 0) o.payments++;
  };
  var fin = function (o) { ['opening', 'sales', 'returns', 'paid', 'adjusted', 'add', 'ded'].forEach(function (f) { o[f] = round_(o[f]); }); o.closing = round_(o.opening + o.sales - o.returns - o.paid - o.adjusted); return o; };

  if (!one) {
    var by = {};
    parties.forEach(function (x) { by[x.id] = { party_id: x.id, name: x.name, phone: parseList_(x.phones || '')[0] || '', opening: num_(x.opening_balance), sales: 0, returns: 0, paid: 0, adjusted: 0, invoices: 0, payments: 0, return_count: 0, adjust_count: 0, add: 0, ded: 0 }; });
    ledger.forEach(function (l) {
      var o = by[l[key]]; if (!o) return;
      if (from && String(l.date).slice(0, 10) < from) { o.opening += sign * (num_(l.debit) - num_(l.credit)); return; }
      if (to && String(l.date).slice(0, 10) > to) return;
      add(o, l);
    });
    var rows = parties.map(function (x) {
      var o = fin(by[x.id]), a = age(x.id);
      o.oldest_days = a.length ? a[0].days : null; o.active = x.active !== false;
      ['opening', 'sales', 'returns', 'paid', 'adjusted', 'closing', 'invoices', 'payments', 'return_count', 'adjust_count', 'add', 'ded'].forEach(function (f) { sum[f] += o[f]; });
      return o;
    }).sort(function (a, b) { return b.closing - a.closing || a.name.localeCompare(b.name); });
    return { kind: kind, from: from, to: to, rows: rows, totals: fin(sum) };
  }

  // One party in full
  var itemsBy = {}, acc = indexBy_(all_('Accounts')), txByRef = {}, adjBy = {};
  all_(cust ? 'SaleItems' : 'PurchaseItems').forEach(function (i) { var d = i[cust ? 'sale_id' : 'purchase_id']; if (docs[d] && docs[d][key] === one.id) (itemsBy[d] = itemsBy[d] || []).push(i); });
  all_('AccountTxns').forEach(function (t) { if (!t.voided) (txByRef[t.ref_id] = txByRef[t.ref_id] || []).push((acc[t.account_id] || {}).name || ''); });
  all_('AuditLog').forEach(function (a) { if (a.action !== 'ledger_adjust' && a.action !== 'supplier_rebate') return; try { var d = JSON.parse(a.detail || '{}'); if (d.ref) adjBy[d.ref] = a.user; } catch (e) {} });
  var o = { opening: num_(one.opening_balance), sales: 0, returns: 0, paid: 0, adjusted: 0, invoices: 0, payments: 0, return_count: 0, adjust_count: 0, add: 0, ded: 0 };
  var run = o.opening, out = [], lastPay = null;
  ledger.forEach(function (l) {
    var d = String(l.date).slice(0, 10);
    if (from && d < from) { run += sign * (num_(l.debit) - num_(l.credit)); o.opening = run; return; }
    if (to && d > to) return;
    run = round_(run + sign * (num_(l.debit) - num_(l.credit)));
    add(o, l);
    var r = { id: l.id, date: d, type: l.type, entry: LEDGER_ENTRY[l.type] || 'payment', ref_no: l.ref_no, ref_id: l.ref_id, note: l.note, debit: round_(num_(l.debit)), credit: round_(num_(l.credit)), balance: run,
      accounts: (txByRef[l.ref_id] || []).filter(function (n, i, a) { return n && a.indexOf(n) === i; }) };
    var doc = docs[l.ref_id];
    if ((l.type === 'sale' || l.type === 'purchase') && doc) {
      r.items = (itemsBy[doc.id] || []).map(function (i) { return { name: i.name, qty: round_(i.qty, 4), unit: i.unit || '', price: round_(cust ? i.price : i.cost), total: round_(i.total), serials: parseList_(i.serials) }; });
      r.discount = round_(doc.discount); r.by = cust ? doc.user_name || '' : doc.user || ''; r.supplier_invoice = doc.supplier_invoice || ''; r.next_payment_date = doc.next_payment_date || ''; r.due_now = round_(open[doc.id] || 0);
    }
    if (l.type === 'adjust' || l.type === 'rebate') { var j = adjustParse_(kind, l, docs); r.adjust = { dir: j.dir, type_label: j.type_label, reason: j.reason, reference: j.reference, invoice_no: j.invoice_no, by: adjBy[l.ref_no] || '' }; }
    if (l.type === 'payment' && (cust ? r.credit : r.debit) > 0) lastPay = { date: d, amount: cust ? r.credit : r.debit };
    out.push(r);
  });
  var q = String(p.ref || '').trim().toLowerCase();
  var shown = out.filter(function (r) {
    if (p.entry && p.entry !== 'all' && r.entry !== p.entry) return false;
    if (p.account && r.accounts.indexOf((acc[p.account] || {}).name) < 0) return false;
    if (p.due_only && !(r.due_now > 0.004)) return false;
    if (q && String(r.ref_no || '').toLowerCase().indexOf(q) < 0 && String(r.note || '').toLowerCase().indexOf(q) < 0 && !(r.adjust && r.adjust.invoice_no.toLowerCase().indexOf(q) >= 0)) return false;
    return true;
  });
  var dues = age(one.id), buckets = { d30: 0, d60: 0, d90: 0, over90: 0 };
  dues.forEach(function (x) { buckets[x.days <= 30 ? 'd30' : x.days <= 60 ? 'd60' : x.days <= 90 ? 'd90' : 'over90'] += x.due; });
  Object.keys(buckets).forEach(function (k) { buckets[k] = round_(buckets[k]); });
  var balance = round_((cust ? customerBalances_() : supplierBalances_())[one.id] || 0), onInvoices = round_(sum_(dues, function (x) { return x.due; }));
  return { kind: kind, from: from, to: to, party: { id: one.id, name: one.name, phones: one.phones || '', address: one.addresses || one.address || '', balance: balance, last_payment: lastPay },
    totals: fin(o), rows: shown, all_rows: out.length, aging: { buckets: buckets, invoices: dues, other: round_(Math.max(balance - onInvoices, 0)) } };
}

function customerStatement_(p) { return statement_('CustomerLedger', 'customer_id', all_('Customers'), 1, p); }
function supplierStatement_(p) {
  var st = statement_('SupplierLedger', 'supplier_id', all_('Suppliers'), -1, p);
  st.pending_rebates = rebatesPending_().filter(function (r) { return r.supplier_id === p.supplier_id; });
  return st;
}
/** Statements of several customers / suppliers at once, for exporting the selected parties. */
function partyStatements_(kind, p, user) {
  var ids = Array.isArray(p.ids) ? p.ids : [];
  if (ids.length > 300) fail_('Export at most 300 statements per request; use batched export');
  if (ids.some(function(id, i) { return typeof id !== 'string' || !id || ids.indexOf(id) !== i; })) fail_('Invalid or duplicate statement selection');
  if (!ids.length) fail_('Select at least one ' + kind);
  var parties = kind === 'customer' ? visibleCustomers_(user) : visibleSuppliers_(user), map = indexBy_(parties);
  if (ids.some(function(id) { return !map[id]; })) fail_('A selected party no longer exists. Refresh the list before exporting');
  return ids.map(function (id) {
    var st = kind === 'customer' ? customerStatement_({ customer_id: id }) : supplierStatement_({ supplier_id: id });
    st.info = map[id]; return st;
  });
}
/** A customer / supplier can be deleted only when their ledger balance is exactly 0. Old invoices keep the name. */
function partyDelete_(kind, p, user) {
  var table = kind === 'customer' ? 'Customers' : 'Suppliers';
  var party = all_(table).filter(function (x) { return x.id === p.id; })[0]; if (!party) fail_((kind === 'customer' ? 'Customer' : 'Supplier') + ' not found');
  var bal = round_((kind === 'customer' ? customerBalances_() : supplierBalances_())[party.id] || 0);
  if (Math.abs(bal) > 0.004) fail_(party.name + ' still has a balance of ' + bal + '. Settle it to 0 before deleting');
  if (kind === 'customer' && all_('Repairs').some(function(job) { return job.customer_id === party.id && repairOpen_(job); }))
    fail_('This customer has open repair jobs. Finish or cancel the jobs before deleting');
  if (partyHistory_()[kind][party.id])
    fail_('This ' + kind + ' has transaction or job history. Mark it inactive in Edit details instead of deleting');
  if (party.link_id) { var twinT = kind === 'customer' ? 'Suppliers' : 'Customers'; if (all_(twinT).some(function (x) { return x.id === party.link_id; })) update_(twinT, party.link_id, { link_id: '' }); }
  remove_(table, party.id);
  audit_(user, kind + '_delete', { name: party.name, phones: party.phones });
  return true;
}

/* ---- Salary to staff, and monthly limits. A salary expense can name the staff member it was paid to (kept in
 * Settings 'expense_staff' as { expense id: user id }, so it can be paid in parts). Monthly expenses set the most
 * that can be spent in a month: a salary line for one person limits that person's salary; any other line limits
 * its category. Without a monthly line there is no limit. */
function isSalaryCat_(cat) { return /salary|salaries|wage|বেতন/i.test(String(cat || '')); }
function expenseStaffMap_() { return jsonSetting_('expense_staff', {}); }
function expenseStaffList_() { return all_('Users').filter(function (u) { return u.active; }).map(function (u) { return { id: u.id, name: u.name, role: u.role }; }); }
function expenseLimit_(cat, staffId, date, exceptId) {
  var month = String(date || today_()).slice(0, 7), key = nameKey_(cat), salary = isSalaryCat_(cat), map = expenseStaffMap_();
  var lines = recurringTemplates_().filter(function (t) { return t.active !== false && nameKey_(t.category) === key && (salary ? String(t.staff_id || '') === String(staffId || '') : true); });
  if (!lines.length) return { limit: null, spent: 0, left: null, month: month, lines: [] };
  var limit = round_(sum_(lines, function (t) { return num_(t.amount); })), spent = 0;
  var pays = salary ? hrPays_() : {}, forMonth = expenseForMonthMap_();
  all_('Expenses').forEach(function (e) {
    if (e.status !== 'active' || e.id === exceptId || nameKey_(e.category) !== key) return;
    // Every expense counts in the month it is for (Staff & Salary / Monthly expenses), not the day it was paid;
    // commission and bonus paid from the salary sheet are outside the limit.
    if ((salary ? hrSalaryMonth_(e, pays) : expenseForMonth_(e, forMonth)) !== month) return;
    if (salary && String(map[e.id] || '') !== String(staffId || '')) return;
    spent = round_(spent + num_(e.amount) - (salary && pays[e.id] ? Math.min(num_(e.amount), num_(pays[e.id].free)) : 0));
  });
  return { limit: limit, spent: spent, left: round_(Math.max(limit - spent, 0)), month: month, lines: lines.map(function (t) { return t.name; }) };
}
function expenseLimitCheck_(cat, staffId, date, amount, exceptId) {
  var l = expenseLimit_(cat, staffId, date, exceptId); if (l.limit === null || l.spent + amount <= l.limit + 0.005) return;
  var who = isSalaryCat_(cat) ? (staffId ? 'Salary of ' + ((all_('Users').filter(function (u) { return u.id === staffId; })[0] || {}).name || 'this staff member') : cat + ' (no staff chosen)') : cat;
  fail_(who + ' for ' + l.month + ' is limited to ' + l.limit + ' in Monthly expenses (' + l.lines.join(', ') + '). Already spent ' + l.spent + ', so at most ' + l.left + ' more can be paid this month');
}
function expenseLimitInfo_(p) {
  var staffId = isSalaryCat_(p.category) ? String(p.staff_id || '') : '';
  var out = expenseLimit_(String(p.category || ''), staffId, bookDateSafe_(p.date), p.except_id || '');
  out.salary = isSalaryCat_(p.category); out.staff = out.salary ? expenseStaffList_() : [];
  return out;
}
function bookDateSafe_(d) { d = String(d || '').slice(0, 10); return isDate_(d) ? d : today_(); }
function expenseCreate_(p, user) {
  var amt = round_(p.amount); if (amt <= 0) fail_('Amount must be greater than 0');
  var cat = String(p.category || '').trim().replace(/\s+/g, ' '); if (!cat) fail_('Select an expense category');
  // Same rule as editing: only categories from the list (Expenses → Categories), saved with the list's spelling.
  var cats = []; try { cats = JSON.parse(getSetting_('expense_categories', '[]')); } catch (err) {}
  var listed = (Array.isArray(cats) ? cats : []).filter(function (c) { return nameKey_(c) === nameKey_(cat); })[0];
  if (!listed) fail_('Select a category from the expense category list');
  cat = String(listed).trim();
  var acc = all_('Accounts').filter(function (a) { return a.id === p.account_id && a.active; })[0]; if (!acc) fail_('Select the account used for payment');
  var date = bookDate_(p.date, 'expense');
  var staffId = isSalaryCat_(cat) ? String(p.staff_id || '') : '';
  if (staffId && !all_('Users').some(function (u) { return u.id === staffId; })) fail_('Choose the staff member this salary is paid to');
  if (!_mem.__recurringRecord) expenseLimitCheck_(cat, staffId, date, amt); // a Monthly expenses line may record its own amount for that month
  var e = insert_('Expenses', { date: date, category: cat, amount: amt, account_id: acc.id, note: p.note || '', user: user.name, status: 'active', created_at: now_() });
  if (staffId) { var sm = expenseStaffMap_(); sm[e.id] = staffId; setSetting_('expense_staff', JSON.stringify(sm)); }
  acctTxn_(acc.id, 'out', amt, 'expense', e.id, 'Expense: ' + cat + (p.note ? ' — ' + p.note : ''), user, date);
  return e;
}
/* ---- The month an expense is for. Salary, advances and Monthly expenses lines can be paid in another month
 * (November's rent on 5 December): the account moves on the day paid, but Profit and the monthly limits count
 * the expense in the month it is for. Any other expense is for the month of its date. */
function expenseForMonthMap_() {
  var out = {}, pays = hrPays_();
  recurringTemplates_().forEach(function (t) { var d = recurringDone_(t); Object.keys(d).forEach(function (m) { if (d[m]) out[d[m]] = m; }); });
  Object.keys(pays).forEach(function (id) { if (pays[id] && /^\d{4}-\d{2}$/.test(String(pays[id].month || ''))) out[id] = pays[id].month; });
  return out;
}
function expenseForMonth_(e, map) { return (map || expenseForMonthMap_())[e.id] || String(e.date).slice(0, 7); }
function monthLastDay_(ym) { var n = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate(); return ym + '-' + ('0' + n).slice(-2); }
/** The date Profit books an expense on: its own date, or the last (first) day of the month it is for when paid later (earlier). */
function expenseBookDate_(e, map) {
  var d = String(e.date).slice(0, 10), m = expenseForMonth_(e, map);
  return m === d.slice(0, 7) ? d : m < d.slice(0, 7) ? monthLastDay_(m) : m + '-01';
}
/* ---- Monthly expenses (rent, salary, internet…): templates in Settings 'recurring_expenses' ----
 * Each month a template comes due on its day; "Record" books it as an ordinary expense (editable amount and date).
 * A month counts as done while its recorded expense is active; cancelling that expense makes it due again. */
function recurringTemplates_() { try { var v = JSON.parse(getSetting_('recurring_expenses', '[]')); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
/** Months a template was recorded for: { 'YYYY-MM': expense id } (older lists kept only last_month). */
function recurringDone_(t) { var d = Object.assign({}, t.done && typeof t.done === 'object' ? t.done : {}); if (t.last_month && t.last_expense_id && !d[t.last_month]) d[t.last_month] = t.last_expense_id; return d; }
/** Month the list was first saved (lists saved before 'since' existed): the first "recurring_expenses" activity entry. */
function recurringFirstMonth_() {
  var first = ''; all_('AuditLog').forEach(function (r) { if (r.action === 'recurring_expenses' && r.ts && (!first || String(r.ts) < first)) first = String(r.ts); });
  return first ? first.slice(0, 7) : today_().slice(0, 7);
}
function monthAdd_(ym, n) { var y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)) - 1 + n; y += Math.floor(m / 12); m = ((m % 12) + 12) % 12; return y + '-' + ('0' + (m + 1)).slice(-2); }
var RECURRING_BACKLOG = 12; // months looked back for missed entries
/** "last": the line pays for the month before (November's rent is paid 1–10 December); "this": for the month it is paid in. */
function recurringPaysLast_(t) { return t.pays_for === 'last'; }
/** Each line: the months still to pay (open, oldest first: a month can be paid from its first day, or from the first day
 *  of the next month for a "last month" line; late after its pay-by day), the newest paid month and the next month.
 *  full: salary lines also work out what is left to pay from the salary sheet (after advances and cuts). */
function recurringStatus_(full) {
  var today = today_(), month = today.slice(0, 7), exps = indexBy_(all_('Expenses')), fallback = null, sheets = {};
  var sheetRow = function (m, uid) {
    if (!sheets[m]) { try { sheets[m] = hrSheet_(m); } catch (err) { sheets[m] = { rows: [] }; } }
    return sheets[m].rows.filter(function (r) { return r.id === uid; })[0];
  };
  return recurringTemplates_().map(function (t) {
    var done = recurringDone_(t), dd = ('0' + Math.min(28, Math.max(1, Number(t.day) || 1))).slice(-2), last = recurringPaysLast_(t), on = t.active !== false;
    var paidBy = function (m) { var e = done[m] && exps[done[m]]; return e && e.status === 'active' ? e : null; };
    var payBy = function (m) { return (last ? monthAdd_(m, 1) : m) + '-' + dd; };
    var upto = last ? monthAdd_(month, -1) : month; // the newest month that can be paid now
    // "Starts from": the first month the cost is for (the month the shop opened); without it, the month the line was turned on
    var since = t.since || (fallback = fallback || recurringFirstMonth_()), first = /^\d{4}-\d{2}$/.test(String(t.start || '')) ? t.start : last ? monthAdd_(since, -1) : since;
    var start = first, from = monthAdd_(month, -RECURRING_BACKLOG);
    if (start < from) start = from;
    var open = [], salaryLine = !!(t.staff_id && isSalaryCat_(t.category));
    if (on) for (var m = start; m <= upto; m = monthAdd_(m, 1)) {
      if (paidBy(m)) continue;
      var o = { month: m, pay_by: payBy(m), late: today > payBy(m), amount: num_(t.amount) };
      if (full && salaryLine) { var r = sheetRow(m, t.staff_id); if (r) { o.amount = round_(Math.max(r.due, 0)); o.salary = r.salary_for_days; o.advance = r.advance; o.paid = r.paid; o.cut = round_(r.cut + r.other - r.bonus); } }
      open.push(o);
    }
    var lastPaid = null;
    Object.keys(done).sort().reverse().some(function (k) { var e = k <= upto && paidBy(k); if (e) lastPaid = { month: k, date: e.date, amount: num_(e.amount) }; return !!e; });
    var next = monthAdd_(upto, 1) < first ? first : monthAdd_(upto, 1), rec = !!paidBy(upto);
    var out = Object.assign({}, t, { pays_for: last ? 'last' : 'this', start: t.start || '', open: open, last_paid: lastPaid, next: on ? { month: next, pay_by: payBy(next), first: next === first } : null,
      // older names: the month paid now, whether it is paid, and the earlier months still open
      month: upto, due_date: payBy(upto), recorded: rec, due: on && !rec && upto >= first,
      missed: open.filter(function (o) { return o.month < upto; }).map(function (o) { return { month: o.month, due_date: o.pay_by }; }),
      due_count: open.length, late_count: open.filter(function (o) { return o.late; }).length });
    delete out.done; return out;
  });
}
function recurringList_(p) {
  var list = recurringStatus_(!!p), users = indexBy_(all_('Users'));
  list.forEach(function (t) { if (t.staff_id) t.staff_name = (users[t.staff_id] || {}).name || ''; });
  return { templates: list, due: sum_(list, function (t) { return t.due_count; }), late: sum_(list, function (t) { return t.late_count; }), staff: expenseStaffList_() };
}
function recurringSave_(p, user) {
  var list = Array.isArray(p.templates) ? p.templates : [];
  if (list.length > 50) fail_('Up to 50 monthly expenses');
  var cats = []; try { cats = JSON.parse(getSetting_('expense_categories', '[]')); } catch (e) {}
  var accs = indexBy_(all_('Accounts').filter(function (a) { return a.active; })), old = indexBy_(recurringTemplates_()), names = {}, users = indexBy_(all_('Users')), staffSeen = {};
  var out = list.map(function (t) {
    var name = String(t.name || '').trim().replace(/\s+/g, ' ').slice(0, 60); if (!name) fail_('Each monthly expense needs a name');
    if (names[nameKey_(name)]) fail_('Two monthly expenses are called "' + name + '"'); names[nameKey_(name)] = 1;
    var cat = (Array.isArray(cats) ? cats : []).filter(function (c) { return nameKey_(c) === nameKey_(t.category); })[0];
    if (!cat) fail_(name + ': choose a category from the expense category list');
    var amount = round_(t.amount); if (!(amount > 0)) fail_(name + ': amount must be more than 0');
    if (!accs[t.account_id]) fail_(name + ': choose an active account');
    var day = Math.round(Number(t.day)); if (!(day >= 1 && day <= 28)) fail_(name + ': day of the month must be 1 to 28');
    var staffId = isSalaryCat_(cat) ? String(t.staff_id || '') : '';
    if (staffId && !users[staffId]) fail_(name + ': choose the staff member');
    if (staffId && staffSeen[staffId + '|' + nameKey_(cat)]) fail_(users[staffId].name + ' has two salary lines. Keep one line per person'); if (staffId) staffSeen[staffId + '|' + nameKey_(cat)] = 1;
    var prev = t.id && old[t.id] ? old[t.id] : {}, paysFor = t.pays_for === 'last' ? 'last' : 'this', start = String(t.start || '').slice(0, 7);
    if (start && !/^\d{4}-(0[1-9]|1[0-2])$/.test(start)) fail_(name + ': choose the month it starts from');
    return { id: prev.id || uid_(), name: name, category: String(cat).trim(), amount: amount, account_id: t.account_id, day: day, active: t.active !== false, staff_id: staffId, pays_for: paysFor, start: start,
      // a paused line that is switched back on, or that changes which month it pays for, starts counting again from this month
      since: !prev.id || (prev.active === false && t.active !== false) || (prev.pays_for === 'last' ? 'last' : 'this') !== paysFor ? today_().slice(0, 7) : prev.since || recurringFirstMonth_(), done: recurringDone_(prev),
      last_month: prev.last_month || '', last_expense_id: prev.last_expense_id || '' };
  });
  setSetting_('recurring_expenses', JSON.stringify(out));
  audit_(user, 'recurring_expenses', { count: out.length });
  return recurringList_({});
}
/** Pay a line for one or more of its open months at once (two months of internet together): one expense per month,
 *  each counted in its own month. Payload: id, months [{ month, amount }] (or the older month + amount), date, account_id, note.
 *  A salary line pays through the salary sheet, so advances and cuts of that month are taken off first. */
function recurringRecord_(p, user) {
  var t = recurringTemplates_().filter(function (x) { return x.id === p.id; })[0];
  if (!t) fail_('Monthly expense not found');
  var st = recurringStatus_(true).filter(function (x) { return x.id === t.id; })[0];
  var asked = Array.isArray(p.months) && p.months.length ? p.months : [{ month: p.month || st.month, amount: p.amount }];
  if (asked.length > 24) fail_('Pay up to 24 months at once');
  var seen = {}, done = recurringDone_(t), exps = indexBy_(all_('Expenses'));
  var items = asked.map(function (x) {
    var m = String((x && x.month) || '').slice(0, 7), o = st.open.filter(function (q) { return q.month === m; })[0];
    if (seen[m]) fail_(t.name + ': ' + m + ' is chosen twice'); seen[m] = 1;
    if (!o) fail_(done[m] && exps[done[m]] && exps[done[m]].status === 'active' ? t.name + ' is already recorded for ' + m : t.name + ' is not waiting to be recorded for ' + m);
    var amt = x.amount === undefined || x.amount === null || x.amount === '' ? o.amount : round_(x.amount);
    if (!(amt > 0)) fail_(t.name + ' for ' + hrMonthName_(m) + ': amount must be more than 0');
    return { month: m, amount: amt };
  }).sort(function (a, b) { return a.month < b.month ? -1 : 1; });
  var date = p.date ? String(p.date).slice(0, 10) : today_(), newest = items[items.length - 1].month;
  if (date.slice(0, 7) < newest) fail_('Record ' + t.name + ' for ' + newest + ' with a date in ' + newest + ' or later');
  var account = p.account_id || t.account_id, note = p.note ? String(p.note).slice(0, 200) : '', ids = [];
  var salaryLine = !!(t.staff_id && isSalaryCat_(t.category));
  items.forEach(function (it) {
    if (salaryLine) { // through the salary sheet: slip, advances and cuts of that month
      var row = hrSheet_(it.month).rows.filter(function (r) { return r.id === t.staff_id; })[0];
      if (!row) fail_('Staff member not found');
      ids.push(hrPayOne_(it.month, 'salary', row, it.amount, { account_id: account, date: date, note: note }, user).expense_id);
      return;
    }
    _mem.__recurringRecord = true;
    var e;
    try { e = expenseCreate_({ category: t.category, amount: it.amount, account_id: account, date: date,
      note: 'Monthly: ' + t.name + ' (' + hrMonthName_(it.month) + ')' + (note ? ' — ' + note : '') }, user); }
    finally { delete _mem.__recurringRecord; }
    var list = recurringTemplates_(), x = list.filter(function (y) { return y.id === t.id; })[0];
    x.done = recurringDone_(x); x.done[it.month] = e.id;
    if (!x.since) x.since = recurringFirstMonth_();
    if (!x.last_month || it.month >= x.last_month) { x.last_month = it.month; x.last_expense_id = e.id; }
    setSetting_('recurring_expenses', JSON.stringify(list));
    ids.push(e.id);
  });
  var byId = indexBy_(all_('Expenses')), made = ids.map(function (id) { var o = Object.assign({}, byId[id]); delete o._row; return o; });
  if (items.length > 1 || salaryLine) audit_(user, 'recurring_pay', { name: t.name, months: items.map(function (i) { return i.month; }), amount: round_(sum_(items, function (i) { return i.amount; })) });
  return { expense: made[0], expenses: made, list: recurringList_({}) };
}
/**
 * Edit an active expense and its account entry together. Category and note are ordinary edits;
 * a change of amount, account or date moves money, so it needs an admin password like a cancellation.
 */
function expenseUpdate_(p, user) {
  var e = all_('Expenses').filter(function (x) { return x.id === p.id; })[0];
  if (!e) fail_('Expense not found');
  branchRequire_('Expenses', e.id);
  if (e.status !== 'active') fail_('A cancelled expense cannot be edited');
  lockCheck_(e.date, 'an expense');
  var amt = round_(p.amount); if (!(amt > 0)) fail_('Amount must be greater than 0');
  var cat = String(p.category || '').trim().replace(/\s+/g, ' '); if (!cat) fail_('Select an expense category');
  var cats = []; try { cats = JSON.parse(getSetting_('expense_categories', '[]')); } catch (err) {}
  if (cat !== e.category && !cats.some(function (c) { return nameKey_(c) === nameKey_(cat); })) fail_('Select a category from the expense category list');
  var accs = indexBy_(all_('Accounts')), acc = accs[p.account_id];
  if (!acc) fail_('Select the account used for payment');
  if (acc.id !== e.account_id && !acc.active) fail_('Select an active account');
  var date = bookDate_(p.date, 'expense');
  var note = String(p.note === undefined || p.note === null ? '' : p.note).trim().slice(0, 500);
  var moneyChanged = Math.abs(amt - num_(e.amount)) > 0.004 || acc.id !== e.account_id || date !== e.date;
  if (!moneyChanged && cat === e.category && note === String(e.note || '')) fail_('No changes to save');
  if (moneyChanged) confirmAdmin_(user, p.password);
  if (moneyChanged || cat !== e.category) expenseLimitCheck_(cat, isSalaryCat_(cat) ? String(expenseStaffMap_()[e.id] || '') : '', date, amt, e.id);
  var txns = all_('AccountTxns').filter(function (t) { return t.ref_type === 'expense' && t.ref_id === e.id && !t.voided; });
  if (txns.length !== 1) fail_('The account entry of this expense is missing or duplicated. Review it before editing');
  var before = { date: e.date, category: e.category, amount: e.amount, account: accs[e.account_id] ? accs[e.account_id].name : e.account_id, note: e.note || '' };
  if (moneyChanged) { dayLockCheck_(txns[0].account_id, txns[0].date); dayLockCheck_(acc.id, date); }
  update_('AccountTxns', txns[0].id, { account_id: acc.id, amount: amt, date: date, note: 'Expense: ' + cat + (note ? ' — ' + note : '') });
  var upd = update_('Expenses', e.id, { date: date, category: cat, amount: amt, account_id: acc.id, note: note });
  audit_(user, 'expense_update', { id: e.id, before: before, after: { date: date, category: cat, amount: amt, account: acc.name, note: note } });
  var o = Object.assign({}, upd); delete o._row; o.account_name = acc.name;
  return o;
}
function expensesList_(p, user, allRows) {
  var accs = indexBy_(all_('Accounts')), staff = expenseStaffMap_(), users = indexBy_(all_('Users')), fm = expenseForMonthMap_();
  return all_('Expenses').filter(function (e) { return branchSees_('Expenses', e.id) && inRange_(e.date, p.from, p.to) && (!p.category || e.category === p.category) && (!p.status || e.status === p.status); })
    .sort(function (a, b) { return b._row - a._row; })
    .map(function (e) { var o = Object.assign({}, e); delete o._row; o.for_month = expenseForMonth_(e, fm); o.account_name = accs[e.account_id] ? accs[e.account_id].name : ''; if (staff[e.id]) { o.staff_id = staff[e.id]; o.staff_name = (users[staff[e.id]] || {}).name || ''; } return o; });
}

/* ============================================================================
 *  17. REVERSAL / CANCELLATION  (admin authorised)
 * ========================================================================== */
function reverse_(p, user) {
  need_(user, 'cancel');
  confirmAdmin_(user, p.password);
  var reason = String(p.reason || '').trim(); if (!reason) fail_('Enter a reason for the cancellation');
  if (p.type === 'manual_challan') {
    var cancelled = manualCourierCancel_(p, user, reason);
    audit_(user, 'reverse_manual_challan', { id: p.id, reason: reason });
    return cancelled;
  }
  if (p.type === 'purchase' && !p._buyback) { var bbp = all_('Purchases').filter(function (x) { return x.id === p.id; })[0]; if (isBuyback_(bbp)) fail_(bbp.invoice_no + ' is a buy back: cancel it in Buy back'); }
  var fn = { sale: reverseSale_, purchase: reversePurchase_, sreturn: reverseSreturn_, preturn: reversePreturn_, cpay: reversePayment_, spay: reversePayment_, expense: reverseExpense_, account: reverseAccountEntry_, rebate: reverseRebate_, cadjust: reverseAdjust_, sadjust: reverseAdjust_ }[p.type];
  if (!fn) fail_('Unknown transaction type');
  var docTable = { sale: 'Sales', purchase: 'Purchases', sreturn: 'SalesReturns', preturn: 'PurchaseReturns', cpay: 'CustomerLedger', spay: 'SupplierLedger', rebate: 'SupplierLedger', cadjust: 'CustomerLedger', sadjust: 'SupplierLedger', expense: 'Expenses', account: 'AccountTxns' }[p.type];
  var doc = all_(docTable).filter(function (x) { return x.id === p.id; })[0];
  if (doc) branchRequire_(docTable, doc.id);
  if (doc && (p.type === 'account' || p.type === 'expense')) requireAccountScope_(doc.account_id, user);
  if (doc && doc.date) lockCheck_(doc.date, 'a transaction');
  // Stock, serials and money go back in the branch that made the document, whichever branch the user works in.
  var hereBranch = _branch, r;
  if (_branch && doc && BRANCH_DOC_TABLES.indexOf(docTable) >= 0 && docTable !== 'Repairs') _branch = docBranch_(docTable, doc.id);
  try { r = fn(p, user, reason); } finally { _branch = hereBranch; }
  if (p.type === 'sale') orderSaleCancelled_(p.id, user, reason);
  syncSerialCost_(null);
  audit_(user, 'reverse_' + p.type, { id: p.id, reason: reason });
  return r;
}
function evFor_(rows, event, refType, refId, refNo, party, note, sers) {
  return rows.map(function (x) { return { serial: x.serial || '', product_id: x.product_id, product_name: x.name, event: event, ref_type: refType, ref_id: refId, ref_no: refNo, party: party, qty: x.qty || 1, amount: 0, note: note }; });
}

function reverseSale_(p, user, reason, opts) {
  var s = all_('Sales').filter(function (x) { return x.id === p.id; })[0];
  if (!s) fail_('Invoice not found'); if (s.status !== 'active') fail_('Invoice is already cancelled');
  // Stock goes back to the branch that made the invoice, whichever branch the user works in.
  var hereBranch = _branch; if (_branch) _branch = docBranch_('Sales', s.id);
  try { return reverseSaleIn_(s, p, user, reason, opts || {}); } finally { _branch = hereBranch; }
}
/** Money of a cancelled invoice: taken today after the drawer's open shift began → the entry is voided (as if
 * never taken). Taken on an earlier day, or before the shift began → it stays where it was and a refund is
 * booked today, so today's drawer, the open shift and the day close all see the cash handed back. */
function cancelSaleMoney_(s, user, reason, voidAll) {
  var today = today_(), open = openShifts_();
  all_('AccountTxns').filter(function (t) { return t.ref_id === s.id && t.ref_type === 'sale' && !t.voided; }).forEach(function (t) {
    var earlier = String(t.date).slice(0, 10) < today || open.some(function (sh) { return sh.account_id === t.account_id && t._row <= sh.start_row; });
    if (voidAll || !earlier) { dayLockCheck_(t.account_id, t.date); update_('AccountTxns', t.id, { voided: true }); return; }
    acctTxn_(t.account_id, 'out', num_(t.amount), 'sale_cancel', s.id, 'Refund — invoice ' + s.invoice_no + ' cancelled' + (reason ? ': ' + String(reason).slice(0, 120) : ''), user, today);
  });
}
function reverseSaleIn_(s, p, user, reason, opts) {
  if (all_('SalesReturns').some(function (r) { return r.sale_id === s.id && r.status === 'active'; })) fail_('Cancel the return(s) of this invoice first');
  if (all_('WarrantyClaims').some(function (c) { return c.sale_id === s.id && c.status !== 'Delivered' && c.status !== 'Rejected'; })) fail_('This invoice has open warranty claims');
  if (all_('WarrantyClaims').some(function(c) { var rep = valuation_(c.replacement); return c.sale_id === s.id && rep && (rep.kind === 'unit' || rep.kind === 'serial'); }))
    fail_('Cannot cancel an invoice with stock warranty replacement history. The replacement and vendor recovery must remain in the accounting history');
  var pmap = indexBy_(all_('Products')), sidx = serialIndex_(), events = [];
  var items = all_('SaleItems').filter(function (i) { return i.sale_id === s.id; });
  items.forEach(function (i) {
    parseList_(i.serials).forEach(function (sn) {
      var rec = sidx[i.product_id + '|' + sn];
      if (!rec || rec.status !== 'sold' || rec.sale_id !== s.id) fail_('Cannot cancel: serial ' + sn + ' is no longer sold on this invoice');
    });
  });
  items.forEach(function (i) {
    var pr = pmap[i.product_id];
    if (pr && !isService_(pr)) update_('Products', pr.id, i.serials ? { stock: round_(pr.stock + i.qty, 4) } : addInventoryValue_(pr, i.qty, i.cost));
    parseList_(i.serials).forEach(function (sn) {
      var rec = sidx[i.product_id + '|' + sn]; if (rec && rec.sale_id === s.id) update_('SerialItems', rec.id, { status: 'in_stock', sale_id: '' });
      events.push({ serial: sn, product_id: i.product_id, product_name: i.name, event: 'sale_cancelled', ref_type: 'sale', ref_id: s.id, ref_no: s.invoice_no, party: s.customer_name, qty: 1, amount: 0, note: 'Invoice cancelled: ' + reason });
    });
    if (!i.serials) events.push({ serial: '', product_id: i.product_id, product_name: i.name, event: 'sale_cancelled', ref_type: 'sale', ref_id: s.id, ref_no: s.invoice_no, party: s.customer_name, qty: i.qty, amount: 0, note: 'Invoice cancelled: ' + reason });
  });
  cancelSaleMoney_(s, user, reason, opts.voidAll); voidRefs_('CustomerLedger', s.id);
  update_('Sales', s.id, { status: 'cancelled', cancel_reason: reason });
  all_('Repairs').filter(function (job) { return job.sale_id === s.id && isServiceJob_(job) && job.status === 'Completed'; }).forEach(function (job) {
    var log = repairLog_(job); log.push({ ts: now_(), status: 'Work done', user: user.name, note: 'Service invoice cancelled: ' + reason });
    update_('Repairs', job.id, { status: 'Work done', sale_id: '', invoice_no: '', delivered_date: '', log: log, updated_at: now_() });
  });
  all_('Repairs').filter(function (job) { return job.sale_id === s.id && job.status === 'Delivered'; }).forEach(function (job) {
    var log = repairLog_(job); log.push({ ts: now_(), status: 'Completed', user: user.name, note: 'Delivery invoice cancelled: ' + reason });
    update_('Repairs', job.id, { status: 'Completed', sale_id: '', invoice_no: '', delivered_date: '', log: log, updated_at: now_() });
  });
  evBatch_(user, events);
  return true;
}
/* ---- Edit an invoice: the old version is cancelled (stock, serials, money and the customer ledger all go back)
 * and the corrected one is saved under the same invoice number, date and seller. The old version stays in the
 * history as "<number>-E1" (cancelled, reason "Edited — …") and the activity log keeps both. Same rules as
 * cancelling: the cancel permission and an admin password; no returns, claims or job links on the invoice. */
function saleEdit_(p, user) {
  need_(user, 'cancel');
  confirmAdmin_(user, p.password);
  var s = all_('Sales').filter(function (x) { return x.id === p.id; })[0];
  if (!s || s.status !== 'active') fail_('Invoice not found or already cancelled');
  branchRequire_('Sales', s.id);
  if (!can_(user, 'sales.all') && s.user_id !== user.id) fail_('Permission denied: this invoice belongs to another user');
  lockCheck_(s.date, 'an invoice');
  if (all_('SalesReturns').some(function (r) { return r.sale_id === s.id && r.status === 'active'; })) fail_('This invoice has a return. Cancel the return first, or make another return / exchange');
  if (all_('WarrantyClaims').some(function (c) { return c.sale_id === s.id; })) fail_('This invoice has warranty claims, so it cannot be edited');
  if (all_('Repairs').some(function (j) { return j.sale_id === s.id; })) fail_('This invoice belongs to a repair or service job. Cancel it and complete the job again');
  var linkedOrder = orderRows_().rows.map(orderParse_).filter(function (o) { return o && o.sale_id === s.id; })[0];
  if (linkedOrder && linkedOrder.settlement) fail_('This invoice belongs to online order ' + linkedOrder.no + ', and the courier payment is already settled. Use a return or a customer ledger adjustment instead');
  if (linkedOrder && p.customer_id !== undefined && p.customer_id !== s.customer_id &&
      (!p.customer_id || num_(linkedOrder.advance_booked) > 0)) fail_('Keep the existing customer for an online order with an advance. An online order always needs a customer');
  var reason = String(p.reason || '').trim().slice(0, 200);
  s = Object.assign({}, s); // a copy: the row itself gets the old-copy number below
  var hereBranch = _branch; if (_branch) _branch = docBranch_('Sales', s.id); // the invoice stays in its own branch
  try { return saleEditIn_(s, p, user, reason); } finally { _branch = hereBranch; }
}
function saleEditIn_(s, p, user, reason) {
  var before = saleDetail_({ id: s.id }, user), n = 1;
  while (all_('Sales').some(function (x) { return x.invoice_no === s.invoice_no + '-E' + n; })) n++;
  var creditBefore = s.customer_id ? round_(customerBalances_()[s.customer_id] || 0) : 0; // the due with the invoice as it was
  reverseSale_({ id: s.id }, user, 'Edited — corrected invoice saved as ' + s.invoice_no + (reason ? ': ' + reason : ''), { voidAll: true });
  update_('Sales', s.id, { invoice_no: s.invoice_no + '-E' + n });
  var next = s.next_payment_date && String(s.next_payment_date) >= today_() ? s.next_payment_date : '';
  var customerId = p.customer_id === undefined ? s.customer_id : p.customer_id;
  var detail = saleCreate_({ customer_id: customerId, items: p.items, discount: p.discount, payments: p.payments, credit_used: customerId === s.customer_id ? p.credit_used : 0,
    note: p.note === undefined ? s.note : p.note, next_payment_date: p.next_payment_date === undefined ? next : p.next_payment_date, send_sms: false }, user,
    { invoice_no: s.invoice_no, date: String(s.date).slice(0, 10), user_id: s.user_id, user_name: s.user_name, created_at: s.created_at, credit_before: customerId === s.customer_id ? creditBefore : null });
  var newId = detail.sale.id;
  // The corrected invoice keeps the VAT mark, or takes the POS tick sent with the edit.
  var vatOn = p.vat === undefined ? saleVat_(s) : p.vat === true;
  if (saleVat_(s)) setSaleVat_(s, false);
  if (vatOn) setSaleVat_(detail.sale, true);
  detail.vat = vatOn;
  // Links to the invoice follow the corrected version.
  all_('InvoiceLinks').filter(function (l) { return l.sale_id === s.id; }).forEach(function (l) { update_('InvoiceLinks', l.id, { sale_id: newId }); });
  var orders = orderRows_();
  orders.rows.forEach(function (r) {
    var o = orderParse_(r); if (!o || o.sale_id !== s.id) return;
    // The order follows the corrected invoice: products, delivery charge, discount, total and cash on delivery.
    var dl = detail.items.filter(function (i) { return nameKey_(i.name) === nameKey_(DELIVERY_PRODUCT); });
    o.sale_id = newId; o.customer_id = detail.sale.customer_id;
    o.items = detail.items.filter(function (i) { return dl.indexOf(i) < 0; }).map(function (i) { return { product_id: i.product_id, name: i.name, unit: i.unit || '', qty: i.qty, price: i.price, serial: !!i.serials }; });
    o.delivery_charge = round_(dl.reduce(function (t, i) { return t + num_(i.total); }, 0)); o.discount = num_(detail.sale.discount);
    o.subtotal = round_(o.items.reduce(function (t, i) { return t + i.qty * i.price; }, 0)); o.total = num_(detail.sale.total);
    var appliedCredit = num_(detail.sale.credit_used), oldDues = Math.max(num_(o.advance_booked) - appliedCredit, 0);
    o.advance = round_(num_(detail.sale.paid) + oldDues);
    if (o.credit_used !== undefined) o.credit_used = appliedCredit;
    o.cod = round_(Math.max(o.total - o.advance, 0));
    orderLog_(o, user, o.status, 'Invoice edited: total ' + o.total + ', cash on delivery ' + o.cod);
    orderWrite_(orders, r, o);
  });
  var brief = function (d) { return { customer: d.sale.customer_name, total: d.sale.total, paid: d.sale.paid, due: d.sale.due, items: d.items.map(function (i) { return i.name + ' x' + i.qty + ' @' + i.price + (i.serials ? ' [' + i.serials + ']' : ''); }) }; };
  audit_(user, 'sale_edit', { invoice: s.invoice_no, old_copy: s.invoice_no + '-E' + n, reason: reason, before: brief(before), after: brief(detail) });
  return detail;
}
/* ---- Edit a purchase: like editing an invoice. The old version is cancelled (stock, serials, payments and the
 * supplier ledger go back) and the corrected one is saved under the same number, date and entry user. The old
 * version stays as "<number>-E1" (cancelled). Same rules as cancelling: the cancel permission, an admin password,
 * no returns or rebates, and stock from it not yet sold, returned or adjusted. */
function purchaseEdit_(p, user) {
  need_(user, 'cancel');
  confirmAdmin_(user, p.password);
  var pur = all_('Purchases').filter(function (x) { return x.id === p.id; })[0];
  if (!pur || pur.status !== 'active') fail_('Purchase not found or already cancelled');
  if (isBuyback_(pur)) fail_(pur.invoice_no + ' is a buy back: cancel it in Buy back and enter it again');
  branchRequire_('Purchases', pur.id);
  lockCheck_(pur.date, 'a purchase');
  if (all_('PurchaseReturns').some(function (r) { return r.purchase_id === pur.id && r.status === 'active'; })) fail_('This purchase has a return to the supplier. Cancel the return first');
  var reason = String(p.reason || '').trim().slice(0, 200);
  pur = Object.assign({}, pur);
  var hereBranch = _branch; if (_branch) _branch = docBranch_('Purchases', pur.id); // the purchase stays in its own branch
  try { return purchaseEditIn_(pur, p, user, reason); } finally { _branch = hereBranch; }
}
function purchaseEditIn_(pur, p, user, reason) {
  var before = purchaseDetail_({ id: pur.id }), n = 1;
  while (all_('Purchases').some(function (x) { return x.invoice_no === pur.invoice_no + '-E' + n; })) n++;
  try { reversePurchase_({ id: pur.id }, user, 'Edited — corrected purchase saved as ' + pur.invoice_no + (reason ? ': ' + reason : '')); }
  catch (e) { throw new Error(String(e && e.message || e).replace(/^Cannot cancel/, 'Cannot edit')); }
  update_('Purchases', pur.id, { invoice_no: pur.invoice_no + '-E' + n });
  var detail = purchaseCreate_({ supplier_id: p.supplier_id === undefined ? pur.supplier_id : p.supplier_id, items: p.items, discount: p.discount, payments: p.payments,
    note: p.note === undefined ? pur.note : p.note, supplier_invoice: p.supplier_invoice === undefined ? pur.supplier_invoice : p.supplier_invoice, allow_duplicate_invoice: p.allow_duplicate_invoice,
    date: String(pur.date).slice(0, 10) }, user, { invoice_no: pur.invoice_no, user: pur.user, created_at: pur.created_at });
  var brief = function (d) { return { supplier: d.purchase.supplier_name, total: d.purchase.total, paid: d.purchase.paid, due: d.purchase.due, items: d.items.map(function (i) { return i.name + ' x' + i.qty + ' @' + i.cost + (i.serials ? ' [' + i.serials + ']' : ''); }) }; };
  audit_(user, 'purchase_edit', { purchase: pur.invoice_no, old_copy: pur.invoice_no + '-E' + n, reason: reason, before: brief(before), after: brief(detail) });
  return detail;
}
function reversePurchase_(p, user, reason) {
  var pur = all_('Purchases').filter(function (x) { return x.id === p.id; })[0];
  if (!pur) fail_('Purchase not found'); if (pur.status !== 'active') fail_('Purchase is already cancelled');
  if (all_('PurchaseReturns').some(function (r) { return r.purchase_id === pur.id && r.status === 'active'; })) fail_('Cancel the return(s) of this purchase first');
  var linked = all_('SupplierLedger').filter(function (l) { return l.type === 'rebate' && !l.voided && l.ref_id === pur.id; })[0];
  if (linked) fail_('This purchase has a supplier rebate (' + linked.ref_no + '). Void the rebate first');
  var pmap = indexBy_(all_('Products')), sidx = serialIndex_(), items = all_('PurchaseItems').filter(function (i) { return i.purchase_id === pur.id; });
  var purchaseEvent = 0;
  all_('ItemEvents').forEach(function (e) { if (e.ref_type === 'purchase' && e.ref_id === pur.id && (e.event === 'purchase' || e.event === 'buyback')) purchaseEvent = Math.max(purchaseEvent, e._row); });
  var activeSales = indexBy_(all_('Sales').filter(function (s) { return s.status === 'active'; }));
  var activeReturns = indexBy_(all_('PurchaseReturns').filter(function (r) { return r.status === 'active'; }));
  var affected = {}; items.forEach(function (i) { affected[i.product_id] = true; });
  // Removing an earlier cost layer after a sale would also change recorded profit.
  // Require those dependent operations to be reversed before changing that layer.
  if (purchaseEvent && all_('ItemEvents').some(function (e) {
    return affected[e.product_id] && e._row > purchaseEvent &&
      ((e.event === 'sale' && activeSales[e.ref_id]) ||
       (e.event === 'purchase_return' && activeReturns[e.ref_id]) || e.event === 'stock_adjust');
  })) fail_('Cannot cancel: stock has already been sold, returned or adjusted. Reverse those later operations first');
  var planned = {};
  items.slice().reverse().forEach(function (i) {
    var pr = planned[i.product_id] || Object.assign({}, pmap[i.product_id]);
    if (!pr.id || pr.stock < i.qty - 1e-9) fail_('Cannot cancel: insufficient stock for ' + i.name);
    var before = valuation_(i.valuation);
    var remaining = round_(pr.stock - i.qty, 4), cost = pr.cost_price;
    if (before && Math.abs(pr.stock - before.after_stock) < 1e-9 && Math.abs(cost - before.after_cost) < 0.00005) cost = before.cost;
    else if (!i.serials) {
      cost = remaining > 0 ? round_((pr.stock * cost - purchaseInventoryCost_(i)) / remaining, 4) : 0;
      if (cost < -0.0001) fail_('Cannot cancel: later inventory changes must be reversed first');
      cost = Math.max(0, cost);
    }
    pr.stock = remaining; pr.cost_price = cost; planned[i.product_id] = pr;
  });
  items.forEach(function (i) {
    var pr = pmap[i.product_id];
    if (pr && pr.stock < i.qty - 1e-9) fail_('Cannot cancel: ' + i.name + ' has already been sold (only ' + pr.stock + ' in stock)');
    parseList_(i.serials).forEach(function (sn) {
      var rec = sidx[i.product_id + '|' + sn];
      if (!rec || rec.status !== 'in_stock' || rec.purchase_id !== pur.id) fail_('Cannot cancel: serial ' + sn + ' is no longer in stock');
    });
  });
  var events = [];
  Object.keys(planned).forEach(function (id) { update_('Products', id, { stock: planned[id].stock, cost_price: planned[id].cost_price }); });
  items.forEach(function (i) {
    parseList_(i.serials).forEach(function (sn) {
      update_('SerialItems', sidx[i.product_id + '|' + sn].id, { status: 'cancelled' });
      events.push({ serial: sn, product_id: i.product_id, product_name: i.name, event: 'purchase_cancelled', ref_type: 'purchase', ref_id: pur.id, ref_no: pur.invoice_no, party: pur.supplier_name, qty: 1, amount: 0, note: 'Purchase cancelled: ' + reason });
    });
    if (!i.serials) events.push({ serial: '', product_id: i.product_id, product_name: i.name, event: 'purchase_cancelled', ref_type: 'purchase', ref_id: pur.id, ref_no: pur.invoice_no, party: pur.supplier_name, qty: i.qty, amount: 0, note: 'Purchase cancelled: ' + reason });
  });
  delete _mem.__serialIdx;
  voidRefs_('AccountTxns', pur.id, 'purchase'); voidRefs_('SupplierLedger', pur.id);
  update_('Purchases', pur.id, { status: 'cancelled', cancel_reason: reason });
  evBatch_(user, events);
  return true;
}
function reverseSreturn_(p, user, reason) {
  var r = all_('SalesReturns').filter(function (x) { return x.id === p.id; })[0];
  if (!r) fail_('Return not found'); if (r.status !== 'active') fail_('Return is already cancelled');
  var pmap = indexBy_(all_('Products')), sidx = serialIndex_(), items = all_('SalesReturnItems').filter(function (i) { return i.return_id === r.id; }), planned = {};
  items.slice().reverse().forEach(function (i) {
    var original = pmap[i.product_id]; if (!original) fail_('Product not found: ' + i.name); if (isService_(original)) return;
    var pr = planned[original.id] || Object.assign({}, original), before = valuation_(i.valuation);
    if (pr.stock < i.qty - 1e-9) fail_('Cannot cancel: ' + i.name + ' returned stock has already been sold again');
    var serials = parseList_(i.serials);
    serials.forEach(function (sn, n) {
      var rec = sidx[i.product_id + '|' + sn];
      if (!rec || rec.status !== 'in_stock' || (before && before.serial_ids && rec.id !== before.serial_ids[n]) || laterInventoryChange_(i.product_id, 'sreturn', r.id, sn))
        fail_('Cannot cancel: serial ' + sn + ' has later inventory changes; reverse them first');
    });
    var after;
    if (before && Math.abs(pr.stock - before.after_stock) < 1e-9 && Math.abs(pr.cost_price - before.after_cost) < 0.00005)
      after = { stock: round_(pr.stock - i.qty, 4), cost_price: before.cost };
    else after = serials.length ? { stock: round_(pr.stock - i.qty, 4), cost_price: pr.cost_price } : removeInventoryValue_(pr, i.qty, i.cost);
    pr.stock = after.stock; pr.cost_price = after.cost_price; planned[pr.id] = pr;
  });
  Object.keys(planned).forEach(function (id) { update_('Products', id, { stock: planned[id].stock, cost_price: planned[id].cost_price }); });
  var events = [];
  items.forEach(function (i) {
    parseList_(i.serials).forEach(function (sn) {
      update_('SerialItems', sidx[i.product_id + '|' + sn].id, { status: 'sold', sale_id: r.sale_id });
      events.push({ serial: sn, product_id: i.product_id, product_name: i.name, event: 'return_cancelled', ref_type: 'sreturn', ref_id: r.id, ref_no: r.return_no, party: r.customer_name, qty: 1, amount: 0, note: 'Sales return cancelled: ' + reason });
    });
    if (!i.serials) events.push({ serial: '', product_id: i.product_id, product_name: i.name, event: 'return_cancelled', ref_type: 'sreturn', ref_id: r.id, ref_no: r.return_no, party: r.customer_name, qty: i.qty, amount: 0, note: 'Sales return cancelled: ' + reason });
  });
  voidRefs_('AccountTxns', r.id, 'sreturn'); voidRefs_('CustomerLedger', r.id);
  update_('SalesReturns', r.id, { status: 'cancelled', cancel_reason: reason });
  evBatch_(user, events);
  return true;
}
function reversePreturn_(p, user, reason) {
  var r = all_('PurchaseReturns').filter(function (x) { return x.id === p.id; })[0];
  if (!r) fail_('Return not found'); if (r.status !== 'active') fail_('Return is already cancelled');
  var pmap = indexBy_(all_('Products')), sidx = serialIndex_(), events = [], planned = {}, items = all_('PurchaseReturnItems').filter(function (i) { return i.return_id === r.id; });
  items.slice().reverse().forEach(function (i) {
    var original = pmap[i.product_id]; if (!original || isService_(original)) fail_('Inventory product not found: ' + i.name);
    var pr = planned[original.id] || Object.assign({}, original), before = valuation_(i.valuation), serials = parseList_(i.serials);
    serials.forEach(function (sn, n) {
      var rec = sidx[i.product_id + '|' + sn];
      if (!rec || rec.status !== 'returned_supplier' || rec.purchase_id !== r.purchase_id || (before && before.serial_ids && rec.id !== before.serial_ids[n]))
        fail_('Cannot cancel: serial ' + sn + ' has been purchased or moved again; reverse those later operations first');
    });
    var after;
    if (before && Math.abs(pr.stock - before.after_stock) < 1e-9 && Math.abs(pr.cost_price - before.after_cost) < 0.00005)
      after = { stock: round_(pr.stock + i.qty, 4), cost_price: before.cost };
    else if (serials.length) after = { stock: round_(pr.stock + i.qty, 4), cost_price: pr.cost_price };
    else if (before && Object.prototype.hasOwnProperty.call(before, 'inventory_cost')) after = addInventoryValue_(pr, i.qty, num_(before.inventory_cost));
    else {
      if (laterInventoryChange_(pr.id, 'preturn', r.id)) fail_('Cannot cancel this legacy return: reverse later inventory changes first');
      // Pre-1.0.6 purchase returns changed quantity only. Restore their actual old bookkeeping.
      after = { stock: round_(pr.stock + i.qty, 4), cost_price: pr.cost_price };
    }
    pr.stock = after.stock; pr.cost_price = after.cost_price; planned[pr.id] = pr;
  });
  Object.keys(planned).forEach(function (id) { update_('Products', id, { stock: planned[id].stock, cost_price: planned[id].cost_price }); });
  items.forEach(function (i) {
    parseList_(i.serials).forEach(function (sn) {
      var rec = sidx[i.product_id + '|' + sn]; update_('SerialItems', rec.id, { status: 'in_stock', sale_id: '' });
      events.push({ serial: sn, product_id: i.product_id, product_name: i.name, event: 'return_cancelled', ref_type: 'preturn', ref_id: r.id, ref_no: r.return_no, party: r.supplier_name, qty: 1, amount: 0, note: 'Purchase return cancelled: ' + reason });
    });
    if (!i.serials) events.push({ serial: '', product_id: i.product_id, product_name: i.name, event: 'return_cancelled', ref_type: 'preturn', ref_id: r.id, ref_no: r.return_no, party: r.supplier_name, qty: i.qty, amount: 0, note: 'Purchase return cancelled: ' + reason });
  });
  voidRefs_('AccountTxns', r.id, 'preturn'); voidRefs_('SupplierLedger', r.id);
  update_('PurchaseReturns', r.id, { status: 'cancelled', cancel_reason: reason });
  evBatch_(user, events);
  return true;
}
function reversePayment_(p, user, reason) {
  var table = p.type === 'cpay' ? 'CustomerLedger' : 'SupplierLedger', refType = p.type;
  var row = all_(table).filter(function (x) { return x.id === p.id; })[0];
  if (!row || row.voided) fail_('Payment not found or already cancelled');
  if (row.type !== 'payment' && row.type !== 'refund') fail_('Only payment entries can be cancelled here');
  var parties = p.type === 'cpay' ? 'Customers' : 'Suppliers', key = p.type === 'cpay' ? 'customer_id' : 'supplier_id';
  if (!all_(parties).some(function(party) { return party.id === row[key]; })) fail_('The customer or supplier record is missing. Restore that party before cancelling this payment');
  voidRefs_('AccountTxns', row.ref_id, refType); voidRefs_(table, row.ref_id);
  return true;
}
function reverseRebate_(p, user, reason) {
  var row = all_('SupplierLedger').filter(function (x) { return x.id === p.id; })[0];
  if (!row || row.voided) fail_('Rebate not found or already cancelled');
  if (row.type !== 'rebate') fail_('Only rebate entries can be cancelled here');
  update_('SupplierLedger', row.id, { voided: true });
  return true;
}
/** Owner deposit / withdrawal / transfer between accounts (a transfer is cancelled on both sides). */
function reverseAccountEntry_(p, user, reason) {
  var t = all_('AccountTxns').filter(function (x) { return x.id === p.id; })[0];
  if (!t || t.voided) fail_('Account entry not found or already cancelled');
  if (t.ref_type !== 'manual' && t.ref_type !== 'transfer') fail_('Only deposits, withdrawals and transfers can be cancelled here; cancel the sale, purchase, payment or expense itself');
  var allowed = accountScope_(user);
  if (all_('AccountTxns').some(function (entry) {
    return !entry.voided && entry.ref_id === t.ref_id && entry.ref_type === t.ref_type && !allowed(entry.account_id);
  })) fail_('Permission denied: this transfer includes an account from another branch');
  voidRefs_('AccountTxns', t.ref_id, t.ref_type);
  return true;
}
function reverseExpense_(p, user, reason) {
  var e = all_('Expenses').filter(function (x) { return x.id === p.id; })[0];
  if (!e) fail_('Expense not found'); if (e.status !== 'active') fail_('Expense already cancelled');
  voidRefs_('AccountTxns', e.id, 'expense');
  update_('Expenses', e.id, { status: 'cancelled', cancel_reason: reason });
  return true;
}

/* ============================================================================
 *  18. WARRANTY CLAIMS & LOOKUP
 * ========================================================================== */
var CLAIM_STATUSES = ['Pending', 'Sent to Vendor', 'Repaired', 'Replaced', 'Delivered', 'Rejected'];

function daysBetween_(a, b) { return Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000); }

/** Find sold items (with warranty info) by serial / invoice / product barcode. */
/** Claims without a historical line reference remain conservative. */
function claimMatchesLine_(c, sale, si, serial) {
  if (c.sale_id !== sale.id || c.product_id !== si.product_id || (serial && c.serial !== serial)) return false;
  var log; try { log = JSON.parse(c.log || '[]'); } catch (e) { log = []; }
  var ref = log.filter(function(x) { return x.sale_item_id; })[0];
  return !ref || ref.sale_item_id === si.id;
}
function warrantyLookup_(p) {
  var q = imeiResolve_(p.q); if (!q) fail_('Enter a serial number or invoice number');
  var today = today_(), sales = indexBy_(all_('Sales')), out = [];
  var claims = all_('WarrantyClaims');
  function build(si, sale, serial) {
    if (!branchSees_('Sales', sale.id)) return;
    var exp = si.warranty_expiry, left = exp ? daysBetween_(today, exp) : null;
    out.push({
      sale_id: sale.id, sale_item_id: si.id, invoice_no: sale.invoice_no, sale_date: sale.date, customer_id: sale.customer_id, customer_name: sale.customer_name,
      product_id: si.product_id, product_name: si.name, serial: serial || '', warranty_type: si.warranty_type, warranty_days: si.warranty_days,
      expiry: exp, in_warranty: !!exp && left >= 0, days_left: left, lifetime: warrantyLifetime_(si.warranty_days, exp), sale_status: sale.status, imei2: serial ? imeiAll_().one[serial] || '' : '',
      claims: claims.filter(function (c) { return claimMatchesLine_(c, sale, si, serial); }).map(function (c) { return { id: c.id, claim_no: c.claim_no, status: c.status, date: c.date }; })
    });
  }
  var sidx = all_('SerialItems').filter(function (s) { return s.serial.toLowerCase() === q.toLowerCase() && s.status === 'sold'; });
  if (sidx.length) {
    sidx.forEach(function (s) {
      var sale = sales[s.sale_id]; if (!sale) return;
      all_('SaleItems').filter(function (i) { return i.sale_id === sale.id && i.product_id === s.product_id && parseList_(i.serials).indexOf(s.serial) >= 0; }).forEach(function (si) { build(si, sale, s.serial); });
    });
    return out;
  }
  var sale = all_('Sales').filter(function (s) { return s.invoice_no.toLowerCase() === q.toLowerCase() || s.id === q; })[0];
  if (sale) {
    all_('SaleItems').filter(function (i) { return i.sale_id === sale.id && i.warranty_type; }).forEach(function (si) {
      var sers = parseList_(si.serials);
      if (sers.length) sers.forEach(function (sn) { build(si, sale, sn); }); else build(si, sale, '');
    });
  }
  return out;
}

function claimCreate_(p, user) {
  var sale = all_('Sales').filter(function (s) { return s.id === p.sale_id; })[0]; if (!sale) fail_('Invoice not found');
  branchRequire_('Sales', sale.id);
  var si = all_('SaleItems').filter(function (i) { return i.id === p.sale_item_id && i.sale_id === sale.id; })[0]; if (!si) fail_('Invoice line not found');
  if (sale.status !== 'active') fail_('Invoice ' + sale.invoice_no + ' is cancelled, so its items have no warranty');
  var serial = String(p.serial || '').trim();
  if (parseList_(si.serials).length && parseList_(si.serials).indexOf(serial) < 0) fail_('Select the serial number being claimed');
  if (serial) {
    var unit = serialIndex_()[si.product_id + '|' + serial];
    if (!unit || unit.status !== 'sold' || unit.sale_id !== sale.id) fail_('Serial ' + serial + ' was returned or is no longer sold on this invoice');
  } else {
    var actRet = {}; all_('SalesReturns').forEach(function (r) { if (r.sale_id === sale.id && r.status === 'active') actRet[r.id] = 1; });
    var back = sum_(all_('SalesReturnItems').filter(function (x) { return actRet[x.return_id] && x.sale_item_id === si.id; }), function (x) { return x.qty; });
    if (back >= si.qty - 1e-9) fail_(si.name + ' on invoice ' + sale.invoice_no + ' was returned, so it has no warranty');
  }
  if (all_('WarrantyClaims').some(function (c) { return claimMatchesLine_(c, sale, si, serial) && c.serial === serial && c.status !== 'Delivered' && c.status !== 'Rejected'; }))
    fail_('An open claim already exists for this item');
  var cust = sale.customer_id ? all_('Customers').filter(function (c) { return c.id === sale.customer_id; })[0] : null;
  var inW = !!si.warranty_expiry && si.warranty_expiry >= today_();
  var no = nextNo_('seq_claim', 'WC-');
  var log = [{ ts: now_(), status: 'Pending', sale_item_id: si.id, note: (p.issue || 'Item received for warranty') + (inW ? '' : ' (OUT OF WARRANTY)'), user: user.name }];
  var c = insert_('WarrantyClaims', {
    claim_no: no, date: today_(), serial: serial, sale_id: sale.id, invoice_no: sale.invoice_no, product_id: si.product_id, product_name: si.name,
    customer_id: sale.customer_id, customer_name: sale.customer_name, phone: p.phone || (cust ? parseList_(cust.phones)[0] || '' : ''),
    issue: p.issue || '', expiry: si.warranty_expiry, in_warranty: inW, status: 'Pending', vendor: '', log: log, delivered_date: '', updated_at: now_()
  });
  evBatch_(user, [{ serial: serial, product_id: si.product_id, product_name: si.name, event: 'warranty_in', ref_type: 'claim', ref_id: c.id, ref_no: no, party: sale.customer_name, qty: 1, amount: 0, note: p.issue || 'Warranty claim received' }]);
  var two = serial ? imeiAll_().one[serial] : '';
  return two ? Object.assign({}, c, { imei2: two }) : c; // a phone: its IMEI 2 prints on the receiving slip
}
function claimUpdate_(p, user) {
  var c = all_('WarrantyClaims').filter(function (x) { return x.id === p.id; })[0]; if (!c) fail_('Claim not found');
  branchRequire_('Sales', c.sale_id);
  if (CLAIM_STATUSES.indexOf(p.status) < 0) fail_('Invalid status');
  if ((c.status === 'Delivered' || c.status === 'Rejected') && p.status !== c.status) fail_('This claim is already ' + c.status + ' and closed');
  if (c.status === 'Replaced' && p.status !== 'Replaced' && p.status !== 'Delivered') fail_('The item was already replaced; the claim can only be delivered now');
  var log = []; try { log = JSON.parse(c.log || '[]'); } catch (e) {}
  var patch = { status: p.status, updated_at: now_() }, note = p.note || '', events = [];
  if (p.status === 'Replaced' && c.status !== 'Replaced') {
    var rep = claimReplace_(c, p, user);
    patch.replacement = rep.record; events = rep.events;
    note = (note ? note + ' · ' : '') + rep.text;
  }
  log.push({ ts: now_(), status: p.status, note: note, user: user.name });
  patch.log = log;
  if (p.vendor !== undefined && p.vendor !== null) patch.vendor = p.vendor;
  // Only the move to Delivered sets the date; a later note keeps the original delivery date.
  if (p.status === 'Delivered' && (c.status !== 'Delivered' || !c.delivered_date)) patch.delivered_date = today_();
  var r = update_('WarrantyClaims', c.id, patch);
  evBatch_(user, [{ serial: c.serial, product_id: c.product_id, product_name: c.product_name, event: 'warranty_' + p.status.toLowerCase().replace(/\s+/g, '_'), ref_type: 'claim', ref_id: c.id, ref_no: c.claim_no, party: p.vendor || c.vendor || c.customer_name, qty: 1, amount: 0, note: note || p.status }].concat(events));
  return r;
}
/**
 * The customer gets a new unit from stock. Serial items: the chosen in-stock serial is sold on the original
 * invoice in place of the faulty one (which is kept as "faulty" for the vendor). Other items: one unit leaves stock.
 * The stock value goes down by the new unit's cost until the vendor's unit is put back with claim.restock.
 */
function claimReplace_(c, p, user) {
  if (!c.in_warranty || !c.expiry || c.expiry < c.date) fail_('Warranty had expired when this claim was received; a free stock replacement is not allowed');
  var pr = all_('Products').filter(function (x) { return x.id === c.product_id; })[0]; if (!pr) fail_('Product not found');
  var sale = all_('Sales').filter(function (s) { return s.id === c.sale_id; })[0];
  if (!sale || sale.status !== 'active') fail_('The invoice of this claim is cancelled');
  var invoiceItems = all_('SaleItems').filter(function(i) { return i.sale_id === sale.id && i.product_id === pr.id; });
  var claimLog = []; try { claimLog = typeof c.log === 'string' ? JSON.parse(c.log || '[]') : c.log || []; } catch(e) {}
  var lineId = claimLog.length && claimLog[0].sale_item_id;
  var candidates = invoiceItems.filter(function(i) {
    if (lineId) return i.id === lineId;
    return c.serial ? parseList_(i.serials).indexOf(c.serial) >= 0 : i.warranty_expiry === c.expiry;
  });
  if (candidates.length !== 1) fail_('The original warranty invoice line cannot be identified uniquely. Review this legacy claim before giving a replacement');
  var claimedLine = candidates[0], returns = {}, returned = 0;
  all_('SalesReturns').forEach(function(r) { if (r.sale_id === sale.id && r.status === 'active') returns[r.id] = true; });
  all_('SalesReturnItems').forEach(function(i) { if (returns[i.return_id] && i.sale_item_id === claimedLine.id) returned += num_(i.qty); });
  if (!c.serial && num_(claimedLine.qty) - returned < 1 - 1e-9) fail_('This invoice line was returned; a warranty replacement is no longer allowed');
  if (isService_(pr)) return { record: { kind: 'service' }, events: [], text: 'Service repeated (no stock)' };
  if (isSerialProduct_(pr) && c.serial) {
    var sidx = serialIndex_(), want = String(p.replacement_serial || '').trim();
    if (!want) fail_('Choose the serial number of the replacement unit given to the customer');
    var nu = sidx[pr.id + '|' + want], old = sidx[pr.id + '|' + c.serial];
    if (!nu || nu.status !== 'in_stock') fail_('Serial ' + want + ' is not in stock for ' + pr.name);
    if (!old || old.status !== 'sold' || old.sale_id !== sale.id) fail_('The claimed serial ' + c.serial + ' is no longer sold on invoice ' + sale.invoice_no);
    var si = all_('SaleItems').filter(function (i) { return i.sale_id === sale.id && i.product_id === pr.id && parseList_(i.serials).indexOf(c.serial) >= 0; })[0];
    if (!si) fail_('Invoice line of serial ' + c.serial + ' not found');
    update_('SaleItems', si.id, { serials: parseList_(si.serials).map(function (s) { return s === c.serial ? want : s; }).join(',') });
    update_('SerialItems', nu.id, { status: 'sold', sale_id: sale.id });
    update_('SerialItems', old.id, { status: 'faulty', sale_id: sale.id });
    update_('Products', pr.id, { stock: round_(pr.stock - 1, 4) });
    syncSerialCost_([pr.id]);
    return {
      record: { kind: 'serial', given: want, faulty: c.serial, cost: num_(nu.cost), restocked: false },
      events: [{ serial: want, product_id: pr.id, product_name: pr.name, event: 'warranty_replacement_out', ref_type: 'claim', ref_id: c.id, ref_no: c.claim_no, party: c.customer_name, qty: 1, amount: 0, note: 'Given in place of ' + c.serial + ' (' + sale.invoice_no + ')' }],
      text: 'Replacement ' + want + ' given; faulty ' + c.serial + ' kept for the vendor'
    };
  }
  if (pr.stock < 1 - 1e-9) fail_('No ' + pr.name + ' in stock to give as a replacement');
  var cost = num_(pr.cost_price);
  update_('Products', pr.id, { stock: round_(pr.stock - 1, 4) });
  return {
    record: { kind: 'unit', cost: cost, sale_item_id: claimedLine.id, restocked: false },
    events: [{ serial: '', product_id: pr.id, product_name: pr.name, event: 'warranty_replacement_out', ref_type: 'claim', ref_id: c.id, ref_no: c.claim_no, party: c.customer_name, qty: -1, amount: 0, note: 'Replacement unit given from stock' }],
    text: 'Replacement unit given from stock'
  };
}
/** The vendor sent a working unit for a replaced claim: it goes back into stock at the cost of the unit given away. */
function claimRestock_(p, user) {
  var c = all_('WarrantyClaims').filter(function (x) { return x.id === p.id; })[0]; if (!c) fail_('Claim not found');
  branchRequire_('Sales', c.sale_id);
  var rep = valuation_(c.replacement);
  if (!rep || (rep.kind !== 'serial' && rep.kind !== 'unit')) fail_('This claim has no replacement given from stock');
  if (rep.restocked) fail_('The vendor unit for this claim is already back in stock');
  var pr = all_('Products').filter(function (x) { return x.id === c.product_id; })[0]; if (!pr) fail_('Product not found');
  var serial = '';
  if (rep.kind === 'serial') {
    serial = String(p.serial || '').trim(); if (!serial) fail_('Enter the serial number of the unit the vendor sent');
    var sidx = serialIndex_(), ex = serialCaseMatch_(pr.id, serial);
    if (ex && ex.serial !== serial) fail_('Serial already exists with different capitalization: ' + ex.serial);
    if (ex && ex.id && serial !== rep.faulty && ex.status !== 'returned_supplier') fail_('Serial already exists: ' + serial);
    var otherProduct = serialOnOtherProduct_(pr.id, serial);
    if (otherProduct) fail_('Serial ' + serial + ' already belongs to ' + otherProduct + '. A serial number can belong to only one product');
    if (serial === rep.faulty) update_('SerialItems', ex.id, { status: 'in_stock', sale_id: '', cost: rep.cost }); // repaired and returned
    else insert_('SerialItems', { product_id: pr.id, serial: serial, purchase_id: '', sale_id: '', status: 'in_stock', cost: rep.cost, created_at: now_() });
    delete _mem.__serialIdx;
  }
  var stock = round_(pr.stock + 1, 4);
  update_('Products', pr.id, { stock: stock, cost_price: rep.kind === 'unit' && stock > 0 ? round_((Math.max(pr.stock, 0) * num_(pr.cost_price) + rep.cost) / (Math.max(pr.stock, 0) + 1), 4) : pr.cost_price });
  if (rep.kind === 'serial') syncSerialCost_([pr.id]);
  rep.restocked = true; rep.restock_serial = serial; rep.restocked_at = now_();
  var log = []; try { log = JSON.parse(c.log || '[]'); } catch (e) {}
  log.push({ ts: now_(), status: c.status, note: 'Vendor unit back in stock' + (serial ? ' (' + serial + ')' : ''), user: user.name });
  var r = update_('WarrantyClaims', c.id, { replacement: rep, log: log, updated_at: now_() });
  evBatch_(user, [{ serial: serial, product_id: pr.id, product_name: pr.name, event: 'warranty_restock', ref_type: 'claim', ref_id: c.id, ref_no: c.claim_no, party: c.vendor || '', qty: 1, amount: 0, note: 'Unit from vendor put back in stock' }]);
  audit_(user, 'claim_restock', c.claim_no);
  return r;
}
function claimsList_(p, user, allRows) {
  var one = imeiAll_().one, q = imeiResolve_(p.q).toLowerCase();
  return all_('WarrantyClaims').filter(function (c) {
    // Claims carry no branch of their own: staff fixed to a branch see the claims on that branch's invoices.
    if (c.sale_id && !branchSees_('Sales', c.sale_id)) return false;
    if (!inRange_(c.date, p.from, p.to)) return false;
    if (p.status === 'open') { if (c.status === 'Delivered' || c.status === 'Rejected') return false; }
    else if (p.status && c.status !== p.status) return false;
    return !q || (c.claim_no + ' ' + c.serial + ' ' + c.invoice_no + ' ' + c.product_name + ' ' + c.customer_name + ' ' + c.phone).toLowerCase().indexOf(q) >= 0;
  }).sort(function (a, b) { return b._row - a._row; }).map(function (c) { var o = Object.assign({}, c); delete o._row; try { o.log = JSON.parse(c.log || '[]'); } catch (e) { o.log = []; } return o; })
    .map(claimSupplier_()).map(function (o) { if (o.serial && one[o.serial]) o.imei2 = one[o.serial]; return o; });
}
/** Supplier RMA: who sold us the unit (the purchase of that serial, else the last purchase of the product) and when it went to the vendor. */
function claimSupplier_() {
  var pur = indexBy_(all_('Purchases')), bySerial = {}, lastBuy = {};
  all_('SerialItems').forEach(function (sn) { if (sn.purchase_id) bySerial[sn.product_id + '|' + String(sn.serial).toUpperCase()] = sn.purchase_id; });
  all_('PurchaseItems').forEach(function (i) {
    var pu = pur[i.purchase_id]; if (!pu || pu.status !== 'active') return;
    var cur = lastBuy[i.product_id]; if (!cur || String(pu.date) > String(cur.date) || (String(pu.date) === String(cur.date) && pu._row > cur._row)) lastBuy[i.product_id] = pu;
  });
  return function (o) {
    var pid = o.serial ? bySerial[o.product_id + '|' + String(o.serial).toUpperCase()] : '', pu = pid ? pur[pid] : lastBuy[o.product_id];
    o.supplier_name = pu ? pu.supplier_name || '' : '';
    o.supplier_from = pid ? 'serial' : pu ? 'last_purchase' : '';
    var sent = (o.log || []).filter(function (l) { return l.status === 'Sent to Vendor'; }).pop();
    o.sent_date = o.status === 'Sent to Vendor' && sent ? String(sent.ts).slice(0, 10) : '';
    o.days_at_vendor = o.sent_date ? daysBetween_(o.sent_date, today_()) : '';
    return o;
  };
}

/* ============================================================================
 *  19. ITEM HISTORY EXPLORER (serial / barcode / invoice life-cycle)
 * ========================================================================== */
function itemHistory_(p, user) {
  // a product picked from the "which product?" list
  if (p.product_id) {
    var picked = all_('Products').filter(function (x) { return x.id === p.product_id; })[0];
    if (!picked) fail_('Product not found');
    p = { q: picked.name, exact_product: picked.id };
  }
  var q = String(p.q || '').trim(); if (!q) fail_('Enter a serial number, barcode or invoice number');
  if (!p.exact_product) q = imeiResolve_(q); // IMEI 2 of a phone → its IMEI 1 (the serial number)
  var ql = q.toLowerCase(), events = all_('ItemEvents'), res = { query: q, kind: 'none', summary: null, items: [], timeline: [], claims: [], returns: [], cards: null };
  var pmap = indexBy_(all_('Products')), sales = indexBy_(all_('Sales')), purs = indexBy_(all_('Purchases').filter(function(d){return branchSees_('Purchases',d.id);}));
  var returnsById = indexBy_(all_('SalesReturns')), claimsById = indexBy_(all_('WarrantyClaims')), fixed = branchFixed_(user);
  function visibleSerial(s) {
    return !fixed || (serialBranch_(s.id) === fixed && (!s.sale_id || (!!sales[s.sale_id] && branchSees_('Sales', s.sale_id))));
  }
  function stockHere(pr) { return fixed ? branchQty_(pr.id, fixed) : pr.stock; }
  function ownSale(s) { return !s || (branchSees_('Sales', s.id) && (can_(user, 'sales.all') || s.user_id === user.id)); }
  function visibleEv(e) {
    var table = {sale:'Sales',purchase:'Purchases',sreturn:'SalesReturns',preturn:'PurchaseReturns'}[e.ref_type];
    if (table && !branchSees_(table,e.ref_id)) return false;
    if (e.ref_type === 'sale') return !!sales[e.ref_id] && ownSale(sales[e.ref_id]);
    if (e.ref_type === 'sreturn' || e.ref_type === 'claim') {
      var doc = (e.ref_type === 'sreturn' ? returnsById : claimsById)[e.ref_id];
      return !!doc && !!sales[doc.sale_id] && ownSale(sales[doc.sale_id]);
    }
    return !fixed || !!table || (e.ref_type === 'repair' && branchSees_('Repairs', e.ref_id));
  }
  function cleanEv(e) {
    var costEvent = e.ref_type === 'purchase' || e.ref_type === 'preturn' || e.event === 'purchase' || e.event === 'purchase_return' || e.event === 'stock_adjust';
    return { id: e.id, ts: e.ts, event: e.event, serial: e.serial, product_name: e.product_name, ref_no: e.ref_no, ref_type: e.ref_type, ref_id: e.ref_id, party: e.party, qty: e.qty, amount: !costEvent || can_(user, 'cost') ? e.amount : undefined, note: e.note, user: e.user };
  }
  function sortEv(list) { return list.filter(visibleEv).sort(function (a, b) { return a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0; }).map(cleanEv); }

  // 1) Serial number
  var serialRecs = p.exact_product ? [] : all_('SerialItems').filter(function (s) { return s.serial.toLowerCase() === ql && s.status !== 'cancelled' && visibleSerial(s); });
  if (serialRecs.length) {
    res.kind = 'serial';
    // the unit as it is now (a bought-back row is only its past)
    var rec = serialRecs.filter(function (x) { return !serialGone_(x); }).pop() || serialRecs[serialRecs.length - 1], pr = pmap[rec.product_id] || {};
    var pur = purs[rec.purchase_id], sale = rec.sale_id ? sales[rec.sale_id] : null, si = null;
    if (sale) si = all_('SaleItems').filter(function (i) { return i.sale_id === sale.id && i.product_id === rec.product_id && parseList_(i.serials).indexOf(rec.serial) >= 0; })[0];
    var inDate = pur ? pur.date : fixed ? '' : String(rec.created_at).slice(0, 10), outDate = sale ? sale.date : today_();
    var exp = si ? si.warranty_expiry : '';
    var visibleSale = ownSale(sale) ? sale : null;
    res.summary = {
      serial: rec.serial, imei2: imeiAll_().one[rec.serial] || '', product: pr.name || '', status: rec.status, purchase_invoice: pur ? pur.invoice_no : '', supplier: pur ? pur.supplier_name : '',
      purchase_date: inDate, cost: can_(user, 'cost') && (!fixed || pur) ? rec.cost : undefined, sale_invoice: visibleSale ? visibleSale.invoice_no : '', customer: visibleSale ? visibleSale.customer_name : '',
      sale_date: visibleSale ? visibleSale.date : '', sale_price: visibleSale && si ? si.price : undefined, warranty_expiry: exp, in_warranty: !!exp && exp >= today_(), days_left: exp ? daysBetween_(today_(), exp) : null, lifetime: !!exp && warrantyLifetime_(si && si.warranty_days, exp),
      days_in_inventory: inDate ? daysBetween_(inDate, outDate) : null
    };
    var ids = {}; serialRecs.forEach(function (s) { ids[s.product_id] = 1; });
    res.timeline = sortEv(events.filter(function (e) { return e.serial.toLowerCase() === ql; }));
    // Buy backs of this unit: who sold it back, the cut, how they were paid; and a short life summary.
    res.buybacks = bbAll_().filter(function (o) { return String(o.serial).toLowerCase() === ql && !!purs[o.id]; })
      .sort(function (a, b) { return String(a.created_at).localeCompare(String(b.created_at)) || String(a.no).localeCompare(String(b.no)); })
      .map(function (o) { return { id: o.id, no: o.no, date: o.date, status: o.status, customer_name: o.customer_name, price: o.price, sold_price: o.sold_price, cut_pct: o.cut_pct, cut: o.cut, mode: o.mode, shop_sold: o.shop_sold }; });
    if (res.buybacks.length) res.lifecycle = bbLifecycle_(ql);
    res.claims = all_('WarrantyClaims').filter(function (c) { return c.serial.toLowerCase() === ql && !!sales[c.sale_id] && ownSale(sales[c.sale_id]); }).map(function (c) { var o = Object.assign({}, c); delete o._row; try { o.log = JSON.parse(c.log || '[]'); } catch (e) { o.log = []; } return o; });
    res.cards = historyCards_('serial', { serial: ql, product: pr, summary: res.summary }, user);
    return res;
  }

  // 2) Invoice (sale or purchase)
  var sl = p.exact_product ? null : all_('Sales').filter(function (s) { return s.invoice_no.toLowerCase() === ql; })[0];
  if (sl) {
    branchRequire_('Sales', sl.id);
    if (!can_(user, 'sales.all') && sl.user_id !== user.id) fail_('Permission denied: this invoice belongs to another user');
    res.kind = 'sale_invoice';
    var its = all_('SaleItems').filter(function (i) { return i.sale_id === sl.id; });
    res.summary = { invoice: sl.invoice_no, date: sl.date, customer: sl.customer_name, total: sl.total, paid: sl.paid, due: sl.due, status: sl.status, staff: sl.user_name };
    res.items = its.map(function (i) { return { name: i.name, qty: i.qty, price: i.price, serials: i.serials, warranty_expiry: i.warranty_expiry, warranty_type: i.warranty_type }; });
    var sers = {}; its.forEach(function (i) { parseList_(i.serials).forEach(function (s) { sers[s] = 1; }); });
    res.timeline = sortEv(events.filter(function (e) { return e.ref_id === sl.id || (e.serial && sers[e.serial]); }));
    res.returns = all_('SalesReturns').filter(function (r) { return r.sale_id === sl.id && branchSees_('SalesReturns', r.id); }).map(function (r) { return { return_no: r.return_no, date: r.date, total: r.total, status: r.status }; });
    res.claims = all_('WarrantyClaims').filter(function (c) { return c.sale_id === sl.id; }).map(function (c) { return { claim_no: c.claim_no, serial: c.serial, product_name: c.product_name, status: c.status, date: c.date, log: (function () { try { return JSON.parse(c.log || '[]'); } catch (e) { return []; } })() }; });
    res.cards = historyCards_('sale', { sale: sl, items: its }, user);
    return res;
  }
  // our purchase number, or the supplier's own invoice number (newest match)
  var pu = p.exact_product ? null : all_('Purchases').filter(function (s) { return s.invoice_no.toLowerCase() === ql; })[0]
    || all_('Purchases').filter(function (s) { return s.supplier_invoice && s.supplier_invoice.toLowerCase() === ql; }).sort(function (a, b) { return (b.status === 'active') - (a.status === 'active') || b._row - a._row; })[0];
  if (pu) {
    branchRequire_('Purchases', pu.id);
    if (!can_(user, 'purchase')) fail_('Permission denied: purchase invoice history');
    res.kind = 'purchase_invoice';
    var pits = all_('PurchaseItems').filter(function (i) { return i.purchase_id === pu.id; });
    res.summary = { invoice: pu.invoice_no, supplier_invoice: pu.supplier_invoice || '', date: pu.date, supplier: pu.supplier_name, total: pu.total, paid: pu.paid, due: pu.due, status: pu.status };
    res.items = pits.map(function (i) { return { name: i.name, qty: i.qty, cost: can_(user, 'cost') ? i.cost : undefined, serials: i.serials }; });
    var ps = {}; pits.forEach(function (i) { parseList_(i.serials).forEach(function (s) { ps[s] = 1; }); });
    res.timeline = sortEv(events.filter(function (e) { return e.ref_id === pu.id || (e.serial && ps[e.serial]); }));
    res.cards = historyCards_('purchase', { purchase: pu, items: pits }, user);
    return res;
  }

  // 3) Product barcode / SKU / exact name
  var prod = p.exact_product ? all_('Products').filter(function (x) { return x.id === p.exact_product; })[0]
    : (function () {
      var all = all_('Products'), bySku = all.filter(function (x) { return x.sku && x.sku.toLowerCase() === ql; });
      // a barcode or exact name is one product; a SKU (model) opens a product only when no other product shares it
      return all.filter(function (x) { return (x.barcode && x.barcode.toLowerCase() === ql) || x.name.toLowerCase() === ql; })[0] || (bySku.length === 1 ? bySku[0] : null);
    })();
  // 4) part of a product name / model / barcode: one match opens it, several ask "which product?"
  if (!prod) {
    var like = all_('Products').filter(function (x) { return [x.name, x.sku, x.barcode].join(' ').toLowerCase().indexOf(ql) >= 0; })
      .sort(function (a, b) { return (b.active === true) - (a.active === true) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0); });
    if (like.length === 1) prod = like[0];
    else if (like.length > 1) {
      res.kind = 'choose';
      res.total = like.length;
      res.items = like.slice(0, 40).map(function (x) { return { id: x.id, name: x.name, sku: x.sku || '', barcode: x.barcode || '', stock: stockHere(x), unit: x.unit, service: isService_(x), active: x.active !== false }; });
      return res;
    }
  }
  if (prod) {
    res.kind = 'product';
    var srs = all_('SerialItems').filter(function (s) { return s.product_id === prod.id && s.status !== 'cancelled' && visibleSerial(s); });
    var counts = {}; srs.forEach(function (s) { counts[s.status] = (counts[s.status] || 0) + 1; });
    res.summary = { product: prod.name, barcode: prod.barcode, sku: prod.sku, stock: stockHere(prod), unit: prod.unit, serials_in_stock: counts.in_stock || 0, serials_sold: counts.sold || 0, serials_returned_supplier: counts.returned_supplier || 0 };
    res.items = srs.slice(-300).map(function (s) { return { serial: s.serial, status: s.status, sale_invoice: s.sale_id && ownSale(sales[s.sale_id]) && sales[s.sale_id] ? sales[s.sale_id].invoice_no : '', purchase_invoice: purs[s.purchase_id] ? purs[s.purchase_id].invoice_no : '' }; });
    res.timeline = sortEv(events.filter(function (e) { return e.product_id === prod.id; })).slice(-300);
    res.cards = historyCards_('product', { product: prod }, user);
    return res;
  }
  return res;
}

/* ---- Advance Search cards: the product, where it was bought, who bought it, sales returns, purchase returns and
 *      warranty claims — each a list of documents (newest first) the user may open. Same privacy as the timeline:
 *      other staff's sales stay hidden without "View sales made by other staff", and purchase money needs the
 *      Purchases or Cost permission. ---- */
var HISTORY_CARD_MAX = 100;
function historyCards_(kind, x, user) {
  var cx = {
    money: can_(user, 'cost') || can_(user, 'purchase'),
    cost: can_(user, 'cost'),
    sales: indexBy_(all_('Sales').filter(function(d){return branchSees_('Sales',d.id);})), purs: indexBy_(all_('Purchases').filter(function(d){return branchSees_('Purchases',d.id);})), pmap: indexBy_(all_('Products')),
    cats: indexBy_(all_('Categories')), brands: indexBy_(all_('Brands')),
    fixed: branchFixed_(user),
    own: function (s) { return !!s && (can_(user, 'sales.all') || s.user_id === user.id); }
  };
  var lower = function (list) { return parseList_(list).map(function (v) { return v.toLowerCase(); }); };
  var serialProduct = function (pr) { return !!pr && !isService_(pr) && pr.has_warranty && pr.warranty_type === 'serial'; };
  // which lines of a document belong to what was searched
  var match;
  var cards = { products: [], purchases: null, sales: null, sreturns: null, preturns: null, claims: null, notes: {} };

  if (kind === 'serial') {
    match = function (i) { return lower(i.serials).indexOf(x.serial) >= 0; };
    cards.products = [historyProduct_(x.product, cx, x.summary)];
  } else if (kind === 'product') {
    match = function (i) { return i.product_id === x.product.id; };
    cards.products = [historyProduct_(x.product, cx)];
  } else if (kind === 'sale' || kind === 'purchase') {
    var sers = {}, plain = {}, doc = kind === 'sale' ? x.sale : x.purchase;
    x.items.forEach(function (i) {
      var ls = lower(i.serials);
      if (ls.length) ls.forEach(function (v) { sers[v] = 1; }); else plain[i.product_id] = 1;
    });
    cards.products = x.items.map(function (i) {
      var pr = cx.pmap[i.product_id], o = historyProduct_(pr || { id: i.product_id, name: i.name, unit: i.unit }, cx);
      o.line = { name: i.name, qty: i.qty, unit: i.unit, serials: i.serials || '' };
      if (kind === 'sale') { o.line.price = i.price; o.line.total = i.total; o.line.warranty_expiry = i.warranty_expiry || ''; o.line.warranty_days = i.warranty_days || 0; }
      else if (cx.money) { o.line.cost = i.cost; o.line.total = i.total; }
      return o;
    });
    // a serial is followed exactly; other products only by date (after the purchase / before the sale)
    match = function (i, date) {
      var ls = lower(i.serials);
      if (ls.length) return ls.some(function (v) { return sers[v]; });
      return !!plain[i.product_id] && (kind === 'purchase' ? date >= doc.date : date <= doc.date);
    };
    cards.plain = Object.keys(plain).length > 0;
  }
  // a line with serial numbers counts only the serials that belong here (1 router of a line of 3), at its unit price
  var sel = kind === 'serial' ? function (v) { return v === x.serial; } : kind === 'product' ? null : function (v) { return !!sers[v]; };
  var part = function (i) {
    var ls = lower(i.serials); if (!sel || !ls.length) return i;
    var n = ls.filter(sel).length; if (n === ls.length) return i;
    var o = Object.assign({}, i); o.qty = n; o.total = i.qty ? round_(i.total / i.qty * n) : 0; return o;
  };

  /* ---- purchases ---- */
  var purRows = {};
  if (kind === 'purchase') purRows[x.purchase.id] = historyDoc_('purchase', x.purchase, x.items, cx, true);
  else if (kind === 'sale') {
    // serials: the purchase they came from; other products: the last purchase on or before the sale date
    var lastBuy = {};
    all_('PurchaseItems').forEach(function (i) {
      var pu = cx.purs[i.purchase_id]; if (!pu || pu.status !== 'active') return;
      var ls = lower(i.serials);
      if (ls.length) {
        if (ls.some(function (v) { return sers[v]; })) (purRows[pu.id] = purRows[pu.id] || { pu: pu, items: [] }).items.push(part(i));
      } else if (plain[i.product_id] && pu.date <= x.sale.date) {
        var cur = lastBuy[i.product_id];
        if (!cur || pu.date > cur.pu.date || (pu.date === cur.pu.date && pu._row > cur.pu._row)) lastBuy[i.product_id] = { pu: pu, item: i };
      }
    });
    // counted as what this invoice sold (not what that purchase bought), at that purchase's price
    var soldQty = {}; x.items.forEach(function (i) { if (!lower(i.serials).length) soldQty[i.product_id] = (soldQty[i.product_id] || 0) + i.qty; });
    Object.keys(lastBuy).forEach(function (pid) {
      var b = lastBuy[pid], it = Object.assign({}, b.item); it.qty = soldQty[pid]; it.total = round_(b.item.cost * soldQty[pid]);
      (purRows[b.pu.id] = purRows[b.pu.id] || { pu: b.pu, items: [] }).items.push(it); purRows[b.pu.id].last = true;
    });
    Object.keys(purRows).forEach(function (id) { var r = purRows[id]; var o = historyDoc_('purchase', r.pu, r.items, cx, false); if (r.last) o.last = true; purRows[id] = o; });
  } else {
    var pi = {};
    all_('PurchaseItems').forEach(function (i) { var pu = cx.purs[i.purchase_id]; if (pu && match(i, pu.date)) (pi[pu.id] = pi[pu.id] || []).push(part(i)); });
    Object.keys(pi).forEach(function (id) { purRows[id] = historyDoc_('purchase', cx.purs[id], pi[id], cx, false); });
  }
  cards.purchases = historyList_(Object.keys(purRows).map(function (k) { return purRows[k]; }));

  /* ---- sales ---- */
  var saleRows = [];
  if (kind === 'sale') saleRows.push(historyDoc_('sale', x.sale, x.items, cx, true));
  else {
    var si = {};
    all_('SaleItems').forEach(function (i) { var sa = cx.sales[i.sale_id]; if (sa && cx.own(sa) && match(i, sa.date)) (si[sa.id] = si[sa.id] || []).push(part(i)); });
    Object.keys(si).forEach(function (id) { saleRows.push(historyDoc_('sale', cx.sales[id], si[id], cx, false)); });
  }
  cards.sales = historyList_(saleRows);

  /* ---- sales returns ---- */
  var srets = indexBy_(all_('SalesReturns')), sr = {};
  all_('SalesReturnItems').forEach(function (i) {
    var r = srets[i.return_id]; if (!r || !branchSees_('SalesReturns', r.id) || !cx.own(cx.sales[r.sale_id])) return;
    if (kind === 'sale' ? r.sale_id === x.sale.id : match(i, r.date)) (sr[r.id] = sr[r.id] || []).push(kind === 'sale' ? i : part(i));
  });
  cards.sreturns = historyList_(Object.keys(sr).map(function (id) { return historyDoc_('sreturn', srets[id], sr[id], cx, kind === 'sale'); }));

  /* ---- purchase returns ---- */
  var prets = indexBy_(all_('PurchaseReturns')), pr2 = {};
  all_('PurchaseReturnItems').forEach(function (i) {
    var r = prets[i.return_id]; if (!r || !branchSees_('PurchaseReturns', r.id) || !cx.purs[r.purchase_id]) return;
    if (kind === 'purchase' ? r.purchase_id === x.purchase.id : kind === 'sale' ? lower(i.serials).some(function (v) { return sers[v]; }) : match(i, r.date)) (pr2[r.id] = pr2[r.id] || []).push(kind === 'purchase' ? i : part(i));
  });
  cards.preturns = historyList_(Object.keys(pr2).map(function (id) { return historyDoc_('preturn', prets[id], pr2[id], cx, kind === 'purchase'); }));

  /* ---- warranty claims ---- */
  cards.claims = historyList_(all_('WarrantyClaims').filter(function (c) {
    if (!cx.own(cx.sales[c.sale_id])) return false;
    if (kind === 'serial') return String(c.serial || '').toLowerCase() === x.serial;
    if (kind === 'product') return c.product_id === x.product.id;
    if (kind === 'sale') return c.sale_id === x.sale.id;
    var cs = String(c.serial || '').toLowerCase();
    return cs ? !!sers[cs] : !!plain[c.product_id] && c.date >= x.purchase.date;
  }).map(function (c) {
    return { type: 'claim', id: c.id, no: c.claim_no, date: c.date, party: c.customer_name, product: c.product_name, serial: c.serial, status: c.status, in_warranty: c.in_warranty === true, invoice_no: c.invoice_no, _r: c._row };
  }));

  // what the date-based lists mean, shown on the card
  if (cards.plain && kind === 'purchase') cards.notes.sales = cards.notes.sreturns = 'Products without serial numbers: sales since this purchase';
  if (cards.plain && kind === 'sale') cards.notes.purchases = 'Products without serial numbers: the last purchase before this sale';
  delete cards.plain;
  return cards;
}
/** One product for the Product card. */
function historyProduct_(pr, cx, serialInfo) {
  var o = { id: pr.id, name: pr.name, sku: pr.sku || '', barcode: pr.barcode || '', unit: pr.unit || 'pcs', stock: cx.fixed ? branchQty_(pr.id, cx.fixed) : pr.stock, service: isService_(pr),
    brand: cx.brands[pr.brand_id] ? cx.brands[pr.brand_id].name : '', group: cx.cats[pr.category_id] ? cx.cats[pr.category_id].name : '',
    category: cx.cats[pr.subcategory_id] ? cx.cats[pr.subcategory_id].name : '', sale_price: pr.sale_price, active: pr.active !== false,
    has_warranty: !!pr.has_warranty, warranty_type: pr.warranty_type || '', warranty_days: pr.warranty_days || 0, description: pr.description || '' };
  if (cx.cost) { o.cost_price = pr.cost_price; o.wholesale_price = pr.wholesale_price; }
  if (pr.has_warranty && pr.warranty_type === 'serial' && pr.created_at !== undefined) {
    var c = { in_stock: 0, sold: 0, returned_supplier: 0 };
    all_('SerialItems').forEach(function (x) { if (x.product_id === pr.id && c.hasOwnProperty(x.status) && (!cx.fixed || (serialBranch_(x.id) === cx.fixed && (!x.sale_id || !!cx.sales[x.sale_id])))) c[x.status]++; });
    o.serials = c;
  }
  if (serialInfo) o.serial = serialInfo;
  return o;
}
/** One document row: a sale, purchase, sales return or purchase return, with only the lines that matter here. */
function historyDoc_(type, d, lines, cx, whole) {
  var q = round_(sum_(lines, function (i) { return i.qty; }), 3), amt = round_(sum_(lines, function (i) { return i.total; }));
  var names = []; lines.forEach(function (i) { if (names.indexOf(i.name) < 0) names.push(i.name); });
  var o = { type: type, id: d.id, date: d.date, status: d.status, qty: q, items: names.slice(0, 3).join(', ') + (names.length > 3 ? ' +' + (names.length - 3) + ' more' : ''), whole: !!whole, _r: d._row };
  if (type === 'sale') { o.no = d.invoice_no; o.party = d.customer_name || CASH_SALE_NAME; o.amount = whole ? d.total : amt; if (whole) { o.paid = d.paid; o.due = d.due; o.due_now = saleOpenDues_()[d.id] || 0; } o.staff = d.user_name || ''; }
  if (type === 'purchase') { o.no = d.invoice_no; o.party = d.supplier_name || '—'; o.supplier_invoice = d.supplier_invoice || ''; if (cx.money) { o.amount = whole ? d.total : amt; if (whole) { o.paid = d.paid; o.due = d.due; } } }
  if (type === 'sreturn') { o.no = d.return_no; o.party = d.customer_name || CASH_SALE_NAME; o.invoice_no = d.invoice_no; o.kind = d.type; o.amount = whole ? d.total : amt; o.refund = d.refund; }
  if (type === 'preturn') { o.no = d.return_no; o.party = d.supplier_name || '—'; o.invoice_no = d.invoice_no; if (cx.money) { o.amount = whole ? d.total : amt; o.received = d.received; } }
  return o;
}
function historyList_(rows) {
  rows.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : (b._r || 0) - (a._r || 0); });
  return { total: rows.length, rows: rows.slice(0, HISTORY_CARD_MAX).map(function (r) { var o = Object.assign({}, r); delete o._r; return o; }) };
}

/** A full document from Advance Search: sale / purchase invoice, sales / purchase return or warranty claim. */
function historyDoc_route_(p, user) {
  var t = p.type, id = String(p.id || '');
  if (t === 'sale') { need_(user, 'pos'); return { type: t, detail: saleDetail_({ id: id }, user) }; }
  if (t === 'purchase') { need_(user, 'purchase'); return { type: t, detail: purchaseDetail_({ id: id }) }; }
  if (t === 'sreturn') {
    need_(user, 'sales.return');
    var r = all_('SalesReturns').filter(function (x) { return x.id === id || x.return_no === id; })[0]; if (!r) fail_('Sales return not found');
    branchRequire_('SalesReturns',r.id);
    branchRequire_('Sales', r.sale_id);
    var sale = all_('Sales').filter(function (x) { return x.id === r.sale_id; })[0];
    if (sale && !can_(user, 'sales.all') && sale.user_id !== user.id) fail_('Permission denied: this return belongs to another user');
    var acc = r.refund_account_id ? all_('Accounts').filter(function (a) { return a.id === r.refund_account_id; })[0] : null;
    var cust = r.customer_id ? all_('Customers').filter(function (c) { return c.id === r.customer_id; })[0] : null;
    var ro = Object.assign({}, r); delete ro._row; ro.refund_account = acc ? acc.name : '';
    return { type: t, detail: { ret: stripCost_(ro, user), items: stripCost_(all_('SalesReturnItems').filter(function (i) { return i.return_id === r.id; }).map(function (i) { var o = Object.assign({}, i); delete o._row; delete o.valuation; return o; }), user),
      customer: cust ? { name: cust.name, phones: cust.phones, addresses: cust.addresses } : null } };
  }
  if (t === 'preturn') {
    need_(user, 'purchase');
    var pr = all_('PurchaseReturns').filter(function (x) { return x.id === id || x.return_no === id; })[0]; if (!pr) fail_('Purchase return not found');
    branchRequire_('PurchaseReturns',pr.id);
    branchRequire_('Purchases', pr.purchase_id);
    var acc2 = pr.account_id ? all_('Accounts').filter(function (a) { return a.id === pr.account_id; })[0] : null;
    var sup = pr.supplier_id ? all_('Suppliers').filter(function (x) { return x.id === pr.supplier_id; })[0] : null;
    var po = Object.assign({}, pr); delete po._row; po.account = acc2 ? acc2.name : '';
    return { type: t, detail: { ret: po, items: all_('PurchaseReturnItems').filter(function (i) { return i.return_id === pr.id; }).map(function (i) { var o = Object.assign({}, i); delete o._row; delete o.valuation; return o; }),
      supplier: sup ? { name: sup.name, phones: sup.phones, address: sup.address } : null } };
  }
  if (t === 'claim') {
    need_(user, 'warranty');
    var c = all_('WarrantyClaims').filter(function (x) { return x.id === id || x.claim_no === id; })[0]; if (!c) fail_('Warranty claim not found');
    branchRequire_('Sales', c.sale_id);
    var co = Object.assign({}, c); delete co._row; try { co.log = JSON.parse(c.log || '[]'); } catch (e) { co.log = []; }
    return { type: t, detail: co };
  }
  fail_('Unknown document type');
}
/* ============================================================================
 *  20. DASHBOARD
 * ========================================================================== */
/** Next payment date promised on a due sale: '' (none) or yyyy-MM-dd, not before the sale date. */
function promiseDate_(v, saleDate) {
  var d = String(v || '').trim().slice(0, 10);
  if (!d) return '';
  if (!isDate_(d)) fail_('Next payment date is not a valid date');
  if (d < saleDate) fail_('Next payment date cannot be before ' + saleDate);
  return d;
}
/** Set / change / clear the promised payment date of a due invoice (from the dashboard reminder). */
function salePromise_(p, user) {
  var s = all_('Sales').filter(function (x) { return x.id === p.id; })[0];
  if (!s || s.status !== 'active') fail_('Invoice not found');
  branchRequire_('Sales', s.id);
  if (!s.customer_id) fail_('Only customer invoices have a payment date');
  if (!can_(user, 'sales.all') && !can_(user, 'customers') && s.user_id !== user.id) fail_('You can only change your own invoices');
  var t = today_(), d = p.next_payment_date ? promiseDate_(p.next_payment_date, t > s.date ? t : s.date) : '';
  update_('Sales', s.id, { next_payment_date: d });
  audit_(user, 'sale_promise', s.invoice_no + ' -> ' + (d || 'cleared'));
  return { id: s.id, next_payment_date: d };
}
/* ---- A customer's own promised date: set while collecting a part payment ("the rest on the 25th").
 * It is about everything the customer still owes, not one invoice. Kept in Settings 'customer_promises' { customer id: date }. */
function customerPromises_() { var m = null; try { m = JSON.parse(getSetting_('customer_promises', '{}')); } catch (e) {} return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; }
/** Set (date) or clear ('') the promise; a new promise replaces the dates on that customer's single invoices so one reminder shows. */
function customerPromiseSet_(customerId, date) {
  var m = customerPromises_(), had = m[customerId] || '';
  if (date) m[customerId] = date; else delete m[customerId];
  if (had !== (date || '')) setSetting_('customer_promises', JSON.stringify(m));
  if (date) all_('Sales').forEach(function (x) { if (x.customer_id === customerId && x.status === 'active' && x.next_payment_date) update_('Sales', x.id, { next_payment_date: '' }); });
}
function customerPromise_(p, user) {
  var c = all_('Customers').filter(function (x) { return x.id === p.customer_id; })[0]; if (!c) fail_('Customer not found');
  var d = p.next_payment_date ? promiseDate_(p.next_payment_date, today_()) : '';
  if (d && !((customerBalances_()[c.id] || 0) > 0.005)) fail_(c.name + ' owes nothing, so there is no payment to wait for');
  customerPromiseSet_(c.id, d);
  audit_(user, 'customer_promise', c.name + ' -> ' + (d || 'cleared'));
  return { customer_id: c.id, next_payment_date: d };
}
/**
 * Collection reminders: due invoices whose promised payment date is today or already passed.
 * Use the same opening-debt/advance/return allocation as the invoice's current due.
 */
function collectionReminders_(sales, today, withCustomers) {
  var promised = sales.filter(function (s) { return s.customer_id && s.next_payment_date && s.due > 0.005; });
  var own = withCustomers ? customerPromises_() : {}, ownIds = Object.keys(own).filter(function (id) { return own[id] <= today; });
  if (!promised.length && !ownIds.length) return [];
  var bal = customerBalances_(), custs = indexBy_(all_('Customers')), due = promised.length ? saleOpenDues_() : {}, out = [];
  ownIds.forEach(function (id) {
    var c = custs[id], left = round_(bal[id] || 0); if (!c || left <= 0.005) return;
    out.push({ customer_id: id, customer_name: c.name, phone: parseList_(c.phones || '')[0] || '', sale_id: '', invoice_no: '', date: '', whole: true, next_payment_date: own[id],
      overdue_days: Math.round((new Date(today + 'T12:00:00') - new Date(own[id] + 'T12:00:00')) / 864e5), invoice_due: left, remaining: left, customer_balance: left });
  });
  promised.forEach(function (s) {
    var left = due[s.id] || 0;
    if (left <= 0.005 || s.next_payment_date > today) return;
    var c = custs[s.customer_id] || {};
    var days = Math.round((new Date(today + 'T12:00:00') - new Date(s.next_payment_date + 'T12:00:00')) / 864e5);
    out.push({ sale_id: s.id, invoice_no: s.invoice_no, customer_id: s.customer_id, customer_name: c.name || s.customer_name, phone: parseList_(c.phones || '')[0] || '',
      date: s.date, next_payment_date: s.next_payment_date, overdue_days: days, invoice_due: s.due, remaining: round_(left), customer_balance: round_(bal[s.customer_id] || 0) });
  });
  return out.sort(function (a, b) { return b.overdue_days - a.overdue_days || b.remaining - a.remaining; });
}
/**
 * What is still owed on each invoice now (Sales.due is the due at the time of sale and never changes).
 * Each customer's ledger is replayed in order: a sales return credits its own invoice first; payments,
 * returns and advances then settle the oldest debt first (opening balance, then invoices by date of entry).
 * The open amounts minus any unapplied advance always equal the customer's ledger balance.
 * Returns { sale_id: amount still due } for every invoice; cancelled invoices are 0.
 */
var PAY_FOR_PREFIX = 'for:';
function payForSale_(ref) { var m = /^for:([^|]+)\|/.exec(String(ref || '')); return m ? m[1] : ''; }
function saleOpenDues_(collections) {
  if (!collections && !_txn && _mem.__openDues) return _mem.__openDues;
  var out = {}, active = {}, returnSale = {}, state = {}, custs = indexBy_(all_('Customers'));
  all_('Sales').forEach(function (s) {
    if (s.status !== 'active') { out[s.id] = 0; return; }
    active[s.id] = s;
    out[s.id] = s.customer_id ? 0 : round_(Math.max(num_(s.due), 0)); // walk-in invoices have no ledger
  });
  all_('SalesReturns').forEach(function (r) { returnSale[r.id] = r.sale_id; });
  var st = function (cid) {
    if (state[cid]) return state[cid];
    var opening = num_((custs[cid] || {}).opening_balance);
    return state[cid] = { pool: Math.max(-opening, 0), open: opening > 0 ? [{ id: '', left: round_(opening) }] : [] };
  };
  // Track only money from a collection applied to an invoice already outstanding.
  // A leftover collection becomes advance and may already be included in a later sale's paid amount.
  var recordCollection = function (id, amount) {
    if (collections && id && amount > 0) collections[id] = round_((collections[id] || 0) + amount);
  };
  var settle = function (x, collection) {
    x.open.forEach(function (o) {
      if (x.pool <= 0.0001 || o.left <= 0) return;
      var take = Math.min(o.left, x.pool); o.left = round_(o.left - take); x.pool = round_(x.pool - take);
      if (collection) recordCollection(o.id, take);
    });
  };
  all_('CustomerLedger').filter(function (l) { return !l.voided; }).sort(function (a, b) { return a._row - b._row; }).forEach(function (l) {
    var x = st(l.customer_id);
    if (l.type === 'sale') {
      var s = active[l.ref_id]; if (!s) return;
      // Allocate live ledger credit only; a voided advance must reopen the debt.
      x.open.push({ id: s.id, left: round_(Math.max(num_(l.debit) - num_(l.credit), 0)) });
      settle(x);
      return;
    }
    var amt = round_(num_(l.credit) - num_(l.debit));
    if (amt > 0) {
      var forSale = l.type === 'payment' ? payForSale_(l.ref_id) : '';
      if (l.type === 'sreturn' || l.type === 'adjust' || forSale) {
        var own = x.open.filter(function (o) { return o.id && o.id === (forSale || (l.type === 'adjust' ? l.ref_id : returnSale[l.ref_id])); })[0];
        if (own) {
          var take = Math.min(own.left, amt); own.left = round_(own.left - take); amt = round_(amt - take);
          if (l.type === 'payment') recordCollection(own.id, take);
        }
      }
      x.pool = round_(x.pool + amt);
      settle(x, l.type === 'payment');
    } else if (amt < 0) { // money paid out to the customer: first from their advance, otherwise new debt
      var fromPool = Math.min(x.pool, -amt);
      x.pool = round_(x.pool - fromPool);
      if (-amt - fromPool > 0.0001) {
        var mine = l.type === 'adjust' ? x.open.filter(function (o) { return o.id && o.id === l.ref_id; })[0] : null; // an addition on an invoice raises that invoice
        if (mine) mine.left = round_(mine.left - amt - fromPool); else x.open.push({ id: '', left: round_(-amt - fromPool) });
      }
    }
  });
  var seen = {};
  Object.keys(state).forEach(function (cid) { state[cid].open.forEach(function (o) { if (o.id) { out[o.id] = round_(o.left); seen[o.id] = 1; } }); });
  // An invoice with no ledger entry (e.g. its customer row was deleted) keeps its recorded due.
  Object.keys(active).forEach(function (id) { if (active[id].customer_id && !seen[id]) out[id] = round_(Math.max(num_(active[id].due), 0)); });
  if (!_txn) _mem.__openDues = out;
  return out;
}
function purchaseOpenDues_() {
  if (!_txn && _mem.__purchaseOpenDues) return _mem.__purchaseOpenDues;
  var out = {}, active = {}, returnSale = {}, state = {}, custs = indexBy_(all_('Suppliers'));
  all_('Purchases').forEach(function (s) {
    if (s.status !== 'active') { out[s.id] = 0; return; }
    active[s.id] = s;
    out[s.id] = s.supplier_id ? 0 : round_(Math.max(num_(s.due), 0)); // walk-in invoices have no ledger
  });
  all_('PurchaseReturns').forEach(function (r) { returnSale[r.id] = r.purchase_id; });
  var st = function (cid) {
    if (state[cid]) return state[cid];
    var opening = num_((custs[cid] || {}).opening_balance);
    return state[cid] = { pool: Math.max(-opening, 0), open: opening > 0 ? [{ id: '', left: round_(opening) }] : [] };
  };
  var settle = function (x) {
    x.open.forEach(function (o) {
      if (x.pool <= 0.0001 || o.left <= 0) return;
      var take = Math.min(o.left, x.pool); o.left = round_(o.left - take); x.pool = round_(x.pool - take);
    });
  };
  all_('SupplierLedger').filter(function (l) { return !l.voided; }).sort(function (a, b) { return a._row - b._row; }).forEach(function (l) {
    var x = st(l.supplier_id);
    if (l.type === 'purchase') {
      var s = active[l.ref_id]; if (!s) return;
      // Allocate live ledger credit only; a voided advance must reopen the debt.
      x.open.push({ id: s.id, left: round_(Math.max(num_(l.credit) - num_(l.debit), 0)) });
      settle(x);
      return;
    }
    var amt = round_(num_(l.debit) - num_(l.credit));
    if (amt > 0) {
      if (l.type === 'preturn' || l.type === 'rebate' || l.type === 'adjust') {
        var own = x.open.filter(function (o) { return o.id && o.id === (l.type === 'preturn' ? returnSale[l.ref_id] : l.ref_id); })[0];
        if (own) { var take = Math.min(own.left, amt); own.left = round_(own.left - take); amt = round_(amt - take); }
      }
      x.pool = round_(x.pool + amt);
      settle(x);
    } else if (amt < 0) { // money paid out to the customer: first from their advance, otherwise new debt
      var fromPool = Math.min(x.pool, -amt);
      x.pool = round_(x.pool - fromPool);
      if (-amt - fromPool > 0.0001) {
        var mine = l.type === 'adjust' ? x.open.filter(function (o) { return o.id && o.id === l.ref_id; })[0] : null; // an addition on an invoice raises that invoice
        if (mine) mine.left = round_(mine.left - amt - fromPool); else x.open.push({ id: '', left: round_(-amt - fromPool) });
      }
    }
  });
  var seen = {};
  Object.keys(state).forEach(function (cid) { state[cid].open.forEach(function (o) { if (o.id) { out[o.id] = round_(o.left); seen[o.id] = 1; } }); });
  // An invoice with no ledger entry (e.g. its customer row was deleted) keeps its recorded due.
  Object.keys(active).forEach(function (id) { if (active[id].supplier_id && !seen[id]) out[id] = round_(Math.max(num_(active[id].due), 0)); });
  if (!_txn) _mem.__purchaseOpenDues = out;
  return out;
}
/** Best sellers by product for today / this month / all time, net of returns, with the product group. */
function stockMonthCutoff_(today, months) {
  var y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7)) - 1 - months;
  var first = new Date(Date.UTC(y, m, 1)), last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return first.toISOString().slice(0, 7) + '-' + ('0' + Math.min(Number(today.slice(8, 10)), last)).slice(-2);
}
/** Replay nonserial provenance in entry order. Missing/adjusted/vendor-recovered units never acquire an invented receipt. */
function stockReceiptReplay_(receiptLots, purchases, branch) {
  var queues = {}, sold = {}, returned = {}, supplierReturned = {}, cursors = {}, seq = 0;
  var receiptByPurchase={}; Object.keys(receiptLots).forEach(function(id) { receiptLots[id].forEach(function(l) { (receiptByPurchase[l.purchase_id+'|'+id]=receiptByPurchase[l.purchase_id+'|'+id] || []).push(l); }); });
  var salesReturns = indexBy_(all_('SalesReturns')), claims = indexBy_(all_('WarrantyClaims'));
  var purchaseReturns = {};
  all_('PurchaseReturnItems').forEach(function(i) { (purchaseReturns[i.return_id + '|' + i.product_id] = purchaseReturns[i.return_id + '|' + i.product_id] || []).push(i); });
  function push(id, list, ref) {
    var queue = queues[id] = queues[id] || [];
    list.forEach(function(l) { if (l.qty > 0.00001) queue.push(Object.assign({}, l, { qty: round_(l.qty,4), restored_ref: ref || '', sequence: ++seq })); });
    queue.sort(function(a,b) { return String(a.date || a.observed || '').localeCompare(String(b.date || b.observed || '')) || a.sequence - b.sequence; });
  }
  function unknown(q, observed) { return { id:'untracked', qty:q, date:'', expiry:'', invoice_no:'', supplier:'', observed:observed }; }
  function take(list, quantity, prefer) {
    var out = [], left = round_(quantity,4);
    function scan(match) { list.forEach(function(l) { if (left <= 0.00001 || !match(l)) return; var q = Math.min(l.qty,left); if (q <= 0) return; out.push(Object.assign({},l,{qty:q})); l.qty = round_(l.qty-q,4); left = round_(left-q,4); }); }
    if (prefer) scan(prefer); scan(function() { return true; });
    for (var i=list.length-1;i>=0;i--) if (list[i].qty <= 0.00001) list.splice(i,1);
    if (left > 0.00001) out.push(unknown(left,''));
    return out;
  }
  function held(ref,id) { var key=ref+'|'+id; return sold[key] = sold[key] || []; }
  all_('ItemEvents').forEach(function(e) {
    if (e.serial) return;
    if (branch) {
      var table = { purchase: 'Purchases', sale: 'Sales', sreturn: 'SalesReturns', preturn: 'PurchaseReturns' }[e.ref_type];
      if (!table || docBranch_(table, e.ref_id) !== branch) return;
    }
    var id=e.product_id, queue=queues[id] = queues[id] || [], q=Math.abs(num_(e.qty)), key=e.ref_id+'|'+id, observed=String(e.ts).slice(0,10);
    if (q <= 0) return;
    if (e.event === 'purchase') {
      var pur=purchases[e.ref_id]; if (!pur || pur.status !== 'active') return;
      var candidates=receiptByPurchase[key] || [], n=cursors['buy|'+key] || 0, l=candidates[n]; cursors['buy|'+key]=n+1;
      push(id,[l ? Object.assign({},l,{qty:q}) : unknown(q,observed)]);
    } else if (e.event === 'sale') {
      Array.prototype.push.apply(held(e.ref_id,id),take(queue,q));
    } else if (e.event === 'sale_cancelled') {
      push(id,take(held(e.ref_id,id),q));
    } else if (e.event === 'sale_return') {
      var r=salesReturns[e.ref_id], allocation=take(held(r ? r.sale_id : '',id),q);
      returned[key]=returned[key] || []; Array.prototype.push.apply(returned[key],allocation.map(function(l) { return Object.assign({},l); })); push(id,allocation,e.ref_id);
    } else if (e.event === 'return_cancelled' && e.ref_type === 'sreturn') {
      take(queue,q,function(l) { return l.restored_ref===e.ref_id; });
      var r=salesReturns[e.ref_id]; Array.prototype.push.apply(held(r ? r.sale_id : '',id),take(returned[key] || [],q));
    } else if (e.event === 'purchase_return') {
      var items=purchaseReturns[key] || [], n=cursors['preturn|'+key] || 0, item=items[n]; cursors['preturn|'+key]=n+1;
      supplierReturned[key]=supplierReturned[key] || []; Array.prototype.push.apply(supplierReturned[key],take(queue,q,item ? function(l) { return l.id===item.purchase_item_id; } : null));
    } else if (e.event === 'return_cancelled' && e.ref_type === 'preturn') {
      push(id,take(supplierReturned[key] || [],q));
    } else if (e.event === 'stock_adjust') {
      if (e.qty > 0) push(id,[unknown(q,observed)]); else take(queue,q);
    } else if (e.event === 'warranty_replacement_out') {
      var replacement=take(queue,q), claim=claims[e.ref_id];
      if (claim) { take(held(claim.sale_id,id),q); Array.prototype.push.apply(held(claim.sale_id,id),replacement); }
    } else if (e.event === 'warranty_restock') push(id,[unknown(q,observed)]);
  });
  return { queues:queues, take:take };
}
/**
 * POS: the supplier warranty of what is about to be sold, per cart line { product_id, serials }.
 * Serial products: the purchases the chosen serials came from (the earliest date wins). Other products: the oldest
 * stock still on hand (first in, first out). Answers { product_id, state: ok|soon|expired|unset, expiry, days } —
 * soon = 30 days or fewer left. A serial product with no serial chosen yet answers nothing.
 */
function posSupplierWarranty_(p, user) {
  var items = (p.items || []).slice(0, 100), rows = indexBy_(stockAnalysis_(branchFixed_(user)).rows, 'product_id'), today = today_(), prods = indexBy_(all_('Products'));
  return items.map(function (it) {
    var row = rows[it.product_id], lots = row ? row.lots : [], sers = (it.serials || []).map(function (x) { return String(x).toLowerCase(); });
    var pr = prods[it.product_id];
    if (!pr || isService_(pr)) return { product_id: it.product_id, state: '' };
    var pick;
    if (isSerialProduct_(pr)) {
      if (!sers.length) return { product_id: it.product_id, state: '' };
      pick = lots.filter(function (l) { return l.serial && sers.indexOf(String(l.serial).toLowerCase()) >= 0; });
      if (!pick.length) pick = [{ expiry: '' }];
    } else pick = lots.filter(function (l) { return l.qty > 0.00001; }).slice(0, 1);
    var known = pick.map(function (l) { return l.expiry; }).filter(Boolean).sort();
    if (!pick.length || !known.length) return { product_id: it.product_id, state: 'unset' };
    var expiry = known[0], days = Math.round((new Date(expiry + 'T00:00:00Z') - new Date(today + 'T00:00:00Z')) / 86400000);
    return { product_id: it.product_id, expiry: expiry, days: days, state: days < 0 ? 'expired' : days <= 30 ? 'soon' : 'ok' };
  });
}
/** Current stock only. Serial lots are exact; nonserial remaining purchase lots use a disclosed FIFO estimate. */
function stockAnalysis_(branch) {
  var cached = _mem.__stockAnalysis || (_mem.__stockAnalysis = {});
  var scope = branch || '';
  if (cached[scope]) return cached[scope];
  var today = today_(), purchases = indexBy_(all_('Purchases').filter(function (p) { return !branch || docBranch_('Purchases', p.id) === branch; })), products = all_('Products').filter(function(x) { return !isService_(x); });
  var cats = indexBy_(all_('Categories')), brands = indexBy_(all_('Brands')), lots = {}, serialLots = {}, lastSale = {};
  all_('PurchaseItems').forEach(function(i) {
    var p = purchases[i.purchase_id]; if (!p || p.status !== 'active') return;
    var expiry = ''; try { expiry = supplierWarrantyDate_(JSON.parse(i.valuation || '{}').supplier_warranty_expiry); } catch(e) { /* Unset or legacy invalid metadata is unknown, never inferred from customer warranty. */ }
    var l = { id: i.id, product_id: i.product_id, purchase_id: p.id, invoice_no: p.invoice_no, supplier: p.supplier_name, date: p.date <= today ? p.date : '', expiry: expiry, qty: i.qty, unit_cost: i.qty > 0 ? purchaseInventoryCost_(i) / i.qty : 0, serials: i.serials, order: i._row };
    (lots[i.product_id] = lots[i.product_id] || []).push(l);
    parseList_(i.serials).forEach(function(sn) { serialLots[p.id + '|' + i.product_id + '|' + sn.toLowerCase()] = l; });
  });
  var activeSales = indexBy_(all_('Sales').filter(function(s) { return s.status === 'active' && (!branch || docBranch_('Sales', s.id) === branch); })), salesRet = {}, soldBack = {};
  all_('SalesReturns').forEach(function(r) { if (r.status === 'active') salesRet[r.id] = true; });
  all_('SalesReturnItems').forEach(function(i) { if (salesRet[i.return_id]) soldBack[i.sale_item_id] = (soldBack[i.sale_item_id] || 0) + i.qty; });
  all_('SaleItems').forEach(function(i) { var s = activeSales[i.sale_id]; if (s && s.date <= today && i.qty - (soldBack[i.id] || 0) > 0.00001 && (!lastSale[i.product_id] || s.date > lastSale[i.product_id])) lastSale[i.product_id] = s.date; });
  var serials = {}; all_('SerialItems').forEach(function(s) { if (s.status === 'in_stock' && (!branch || serialBranch_(s.id) === branch)) (serials[s.product_id] = serials[s.product_id] || []).push(s); });
  var uncertain = {};
  if (branch) {
    // Branch transfers retain quantities, but nonserial units lack lot attribution.
    branchTransfers_().forEach(function (t) {
      if (t.status !== 'cancelled' && (t.from === branch || (t.to === branch && t.status === 'received')))
        t.items.forEach(function (i) { uncertain[i.product_id] = true; });
    });
    all_('ItemEvents').forEach(function (e) {
      if (!e.serial && ['stock_adjust', 'warranty_replacement_out', 'warranty_restock'].indexOf(e.event) >= 0)
        uncertain[e.product_id] = true;
    });
  }
  var replay = stockReceiptReplay_(lots, purchases, branch);
  var reserved = repairReservations_(null, branch).qty, rows = [], cut3 = stockMonthCutoff_(today, 3), cut6 = stockMonthCutoff_(today, 6), cut12 = stockMonthCutoff_(today, 12), soon = addDays_(today, 30);
  products.forEach(function(pr) {
    var stock = Math.max(num_(branch ? branchQty_(pr.id, branch) : pr.stock), 0), remaining = [], unknown = stock, branchSerialCost = 0;
    if (isSerialProduct_(pr)) {
      (serials[pr.id] || []).slice(0, Math.floor(stock)).forEach(function(s) {
        branchSerialCost += num_(s.cost);
        var l = serialLots[s.purchase_id + '|' + pr.id + '|' + String(s.serial).toLowerCase()];
        if (l) { remaining.push(Object.assign({}, l, { qty: 1, serial: s.serial, unit_cost: num_(s.cost) })); unknown--; }
      });
    } else if (!uncertain[pr.id]) {
      var queue=(replay.queues[pr.id] || []).filter(function(l) { return l.qty > 0.00001; }).map(function(l) { return Object.assign({},l); });
      var excess=round_(sum_(queue,function(l) { return l.qty; })-stock,4);
      if (excess > 0) replay.take(queue,excess); // Unlogged legacy outflow: consume oldest first, never revive it.
      queue.forEach(function(l) {
        var q = Math.min(Math.max(unknown, 0), l.qty); if (q <= 0) return;
        remaining.push(Object.assign({}, l, { qty: q })); unknown = round_(unknown - q, 4);
      });
    }
    if (unknown > 0.00001) remaining.push({ id: 'unknown-' + pr.id, product_id: pr.id, qty: unknown, date: '', expiry: '', invoice_no: '', supplier: '' });
    var row = { product_id: pr.id, name: pr.name, group_id: pr.category_id || '', group: (cats[pr.category_id] || {}).name || 'No group', category_id: pr.subcategory_id || '', category: (cats[pr.subcategory_id] || {}).name || 'No category', brand_id: pr.brand_id || '', brand: (brands[pr.brand_id] || {}).name || 'No brand', unit: pr.unit || 'pcs', active: pr.active, stock: stock, reserved: Math.min(stock, reserved[pr.id] || 0), available: Math.max(round_(stock - (reserved[pr.id] || 0), 4), 0), age3: 0, age6: 0, age12: 0, age_unknown: 0, expiring: 0, expired: 0, warranty_unknown: 0, has_warranty: pr.has_warranty === true, last_sale: lastSale[pr.id] || '', oldest: '', cost: branch && isSerialProduct_(pr) ? branchSerialCost : stock * pr.cost_price, sale_value: stock * pr.sale_price, lots: remaining };
    remaining.forEach(function(l) {
      if (!l.date) row.age_unknown += l.qty;
      else { if (!row.oldest || l.date < row.oldest) row.oldest = l.date; if (l.date < cut3) row.age3 += l.qty; if (l.date < cut6) row.age6 += l.qty; if (l.date < cut12) row.age12 += l.qty; }
      if (!l.expiry) { if (row.has_warranty) row.warranty_unknown += l.qty; } else if (l.expiry < today) row.expired += l.qty; else if (l.expiry <= soon) row.expiring += l.qty;
    });
    ['age3','age6','age12','age_unknown','expiring','expired','warranty_unknown'].forEach(function(k) { row[k] = round_(row[k], 4); });
    // Purchase lines behind the "warranty not set" stock, so the date can be set straight from the report.
    var unset = {}; remaining.forEach(function(l) {
      if (!row.has_warranty || l.expiry || !l.purchase_id) return;
      var u = unset[l.id] = unset[l.id] || { item_id: l.id, purchase_id: l.purchase_id, invoice_no: l.invoice_no, supplier: l.supplier, date: l.date, qty: 0 }; u.qty = round_(u.qty + l.qty, 4);
    });
    if (Object.keys(unset).length) row.unset_lots = Object.keys(unset).map(function(k) { return unset[k]; }).sort(function(a, b) { return String(a.date).localeCompare(String(b.date)); });
    rows.push(row);
  });
  return cached[scope] = { today: today, rows: rows, serials: serials };
}
function stockQuantitySummary_(rows) {
  var totals = {};
  rows.forEach(function(r) { var t = totals[r.unit] = totals[r.unit] || { unit: r.unit }; ['stock','reserved','available','age3','age6','age12','age_unknown','expiring','expired','warranty_unknown'].forEach(function(k) { t[k] = round_((t[k] || 0) + r[k], 4); }); });
  return Object.keys(totals).sort().map(function(k) { return totals[k]; });
}
function stockSummaryReport_(p, user) {
  var branch = branchFixed_(user), analysis = stockAnalysis_(branch), today = analysis.today, metric = p.stock_filter || 'all';
  var rows = analysis.rows.filter(function(r) {
    if (!p.include_inactive && !r.active) return false;
    if ((p.product_id && r.product_id !== p.product_id) || (p.group_id && r.group_id !== p.group_id) || (p.category_id && r.category_id !== p.category_id) || (p.brand_id && r.brand_id !== p.brand_id)) return false;
    if (metric === 'out') return r.stock <= 0;
    if (metric === 'all') return true;
    if (metric === 'in') return r.stock > 0;
    if (['age3','age6','age12','expiring','expired','warranty_unknown','age_unknown','reserved'].indexOf(metric) >= 0) return r[metric] > 0;
    if (/^idle(3|6|12)$/.test(metric)) { var c = stockMonthCutoff_(today, Number(metric.slice(4))); return r.stock > 0 && r.oldest && r.oldest < c && (!r.last_sale || r.last_sale < c); }
    fail_('Unknown stock filter');
  });
  var quantities = stockQuantitySummary_(rows), view = p.group || 'product';
  var withProductSerials = view === 'product' && p.show_serials === true;
  var withLotSerials = p.show_serials !== false;
  var columns = [col_('name', view === 'group' ? 'Product group' : view === 'category' ? 'Category' : 'Product'), col_('group','Group'),col_('category','Category'),col_('brand','Brand'),col_('unit','Unit'),col_('stock','Stock','num'),col_('reserved','Reserved','num'),col_('available','Available','num'),col_('age3','Over 3 months','num'),col_('age6','Over 6 months','num'),col_('age12','Over 1 year','num'),col_('expiring','Warranty ≤30 days','num'),col_('expired','Warranty expired','num'),col_('warranty_unknown','Warranty not set','num'),col_('age_unknown','Age unknown','num'),col_('last_sale','Last net sale','date')];
  if (view === 'lots') {
    var detail = [], matchedLots = [];
    rows.forEach(function(r) { r.lots.forEach(function(l) {
      if (['age3','age6','age12'].indexOf(metric) >= 0 && (!l.date || l.date >= stockMonthCutoff_(today, Number(metric.slice(3))))) return;
      if (metric === 'expiring' && (!l.expiry || l.expiry < today || l.expiry > addDays_(today,30))) return;
      if (metric === 'expired' && (!l.expiry || l.expiry >= today)) return;
      if (metric === 'warranty_unknown' && l.expiry) return;
      if (metric === 'age_unknown' && l.date) return;
      matchedLots.push({unit:r.unit,stock:l.qty,reserved:0,available:0,age3:l.date && l.date<stockMonthCutoff_(today,3)?l.qty:0,age6:l.date && l.date<stockMonthCutoff_(today,6)?l.qty:0,age12:l.date && l.date<stockMonthCutoff_(today,12)?l.qty:0,age_unknown:l.date?0:l.qty,expiring:l.expiry && l.expiry>=today && l.expiry<=addDays_(today,30)?l.qty:0,expired:l.expiry && l.expiry<today?l.qty:0,warranty_unknown:r.has_warranty && !l.expiry ? l.qty : 0});
      var row = { name:r.name, group:r.group, category:r.category, brand:r.brand, unit:r.unit, stock:l.qty, invoice_no:l.invoice_no || 'Untracked stock', supplier:l.supplier, date:l.date, expiry:l.expiry, basis:!l.invoice_no ? 'Unknown source' : l.serial ? 'Serial — exact' : 'FIFO estimate' };
      if (withLotSerials) row.serial = l.serial || '';
      detail.push(row);
    }); });
    quantities=stockQuantitySummary_(matchedLots).map(function(t) { delete t.available; delete t.reserved; return t; });
    columns = [col_('name','Product'),col_('group','Group'),col_('category','Category'),col_('unit','Unit'),col_('stock','Remaining qty','num'),col_('invoice_no','Purchase'),col_('supplier','Supplier'),col_('date','Received','date'),col_('expiry','Supplier warranty expiry','date')];
    if (withLotSerials) columns.push(col_('serial', 'Serial'));
    columns.push(col_('basis', 'Age / warranty basis'));
    rows = detail;
  } else {
    if (view === 'group' || view === 'category') {
      var groups = {};
      rows.forEach(function(r) { var key = (view === 'group' ? r.group_id : r.group_id + '|' + r.category_id) + '|' + r.unit, g = groups[key]; if (!g) g = groups[key] = { name: view === 'group' ? r.group : r.category, group:r.group, category:view === 'category' ? r.category : '', unit:r.unit }; ['stock','reserved','available','age3','age6','age12','age_unknown','expiring','expired','warranty_unknown','cost','sale_value'].forEach(function(k) { g[k] = (k === 'cost' || k === 'sale_value') ? (g[k] || 0) + r[k] : round_((g[k] || 0) + r[k], 4); }); });
      rows = Object.keys(groups).map(function(k) { return groups[k]; }); columns = columns.filter(function(c) { return ['brand','last_sale'].indexOf(c.key) < 0; });
    }
    if (withProductSerials) columns.splice(8, 0, col_('serial_numbers', 'Serial numbers'));
    rows = rows.map(function (r) {
      var out = Object.assign({}, r);
      delete out.lots;
      if (withProductSerials) out.serial_numbers = (analysis.serials[r.product_id] || []).slice(0, Math.floor(r.stock))
        .map(function (s) { return s.serial; }).filter(Boolean).join(', ');
      return out;
    });
    if (can_(user,'cost')) columns.push(col_('cost','Stock cost','money',1)); columns.push(col_('sale_value','Stock retail value','money',1));
  }
  columns.forEach(function(c) { if (c.key==='cost' || c.key==='sale_value') c.precision=8; });
  return finishReport_('Stock summary — ' + today, columns, rows, { quantities: quantities, quantity_scope:view==='lots'?'lots':'products', note: (branch ? 'Stock in ' + branchName_(branch) + '. Nonserial lots with uncertain branch provenance are shown as unknown. ' : '') + 'Current stock, not a historical stock snapshot. Age thresholds overlap and use calendar months. Serial purchase lots are exact; nonserial remaining lots and their warranty quantities are FIFO estimates. Manual / untracked stock is shown as unknown. Warranty uses supplier expiry entered on the purchase, never customer warranty. Mixed units are kept separate. Valuation totals are calculated before rounding to currency; fractional-paisa row values are retained.' });
}
function topProducts_(sales, today, showCost) {
  var month = today.slice(0, 7), byId = indexBy_(sales), prods = indexBy_(all_('Products')), cats = indexBy_(all_('Categories'));
  var retQty = {}, retValue = {}, retCost = {}, actRet = {}, saleLines = {}, returnLines = {}, lineCost = {};
  var items=all_('SaleItems');
  items.forEach(function(i) { (saleLines[i.sale_id]=saleLines[i.sale_id] || []).push(i); });
  sales.forEach(function(s) {
    var list=saleLines[s.id] || [], raw=sum_(list,function(i) { return i.cost; }), through=0, allocated=0;
    list.forEach(function(i) { through+=i.cost; var next=raw>0 ? round_(s.cost*through/raw) : 0; lineCost[i.id]=round_(next-allocated); allocated=next; });
  });
  all_('SalesReturns').forEach(function (r) { if (r.status === 'active') actRet[r.id] = r; });
  all_('SalesReturnItems').forEach(function(x) { if (actRet[x.return_id]) (returnLines[x.return_id]=returnLines[x.return_id] || []).push(x); });
  Object.keys(returnLines).forEach(function(id) {
    var list=returnLines[id], r=actRet[id], raw=sum_(list,function(i) { return i.cost; }), target=round_(r.total-returnProfit_(r)), through=0, allocated=0;
    list.forEach(function(x) {
      through+=x.cost; var next=raw>0 ? round_(target*through/raw) : 0;
      retQty[x.sale_item_id]=(retQty[x.sale_item_id] || 0)+x.qty;
      retValue[x.sale_item_id]=round_((retValue[x.sale_item_id] || 0)+x.total);
      retCost[x.sale_item_id]=round_((retCost[x.sale_item_id] || 0)+next-allocated); allocated=next;
    });
  });
  var per = { today: {}, month: {}, three_months: {}, six_months: {}, total: {} };
  var threeStart = stockMonthCutoff_(today.slice(0,7) + '-01', 2), sixStart = stockMonthCutoff_(today.slice(0,7) + '-01', 5);
  items.forEach(function (i) {
    var s = byId[i.sale_id]; if (!s) return;
    var q = i.qty - (retQty[i.id] || 0); if (q <= 1e-9) return;
    var amt = round_(Math.max(invoiceLineNet_(i,saleLines[s.id],s)-(retValue[i.id] || 0),0)), cost = round_((lineCost[i.id] || 0)-(retCost[i.id] || 0)), d = String(s.date).slice(0, 10), pr = prods[i.product_id] || {};
    [['total', d <= today], ['month', d.slice(0, 7) === month && d <= today], ['three_months', d >= threeStart && d <= today], ['six_months', d >= sixStart && d <= today], ['today', d === today]].forEach(function (k) {
      if (!k[1]) return;
      var g = per[k[0]];
      var r = g[i.product_id] = g[i.product_id] || { product_id: i.product_id, name: pr.name || i.name, unit: i.unit || pr.unit || 'pcs', group_id: pr.category_id || '', group: (cats[pr.category_id] || {}).name || 'No group', category: (cats[pr.subcategory_id] || {}).name || '', qty: 0, amount: 0, profit: 0, inv: {} };
      r.qty += q; r.amount += amt; r.profit += amt - cost; r.inv[i.sale_id] = 1;
    });
  });
  var out = {};
  Object.keys(per).forEach(function (k) {
    out[k] = Object.keys(per[k]).map(function (id) { var r = per[k][id]; return { product_id: r.product_id, name: r.name, unit: r.unit, group_id: r.group_id, group: r.group, category: r.category, qty: round_(r.qty, 4), amount: round_(r.amount), profit: round_(r.profit), invoices: Object.keys(r.inv).length }; })
      .sort(function (a, b) { return b.amount - a.amount || b.qty - a.qty; })
      .map(function (r) { if (!showCost) delete r.profit; return r; });
  });
  return out;
}
/** POS price history for one product: last purchase (cost permission only) and the last 3 selling prices. */
function productHistory_(p, user, forPos) {
  var pr = all_('Products').filter(function (x) { return x.id === p.product_id; })[0]; if (!pr) fail_('Product not found');
  var fixed = branchFixed_(user);
  var out = { product_id: pr.id, stock: fixed ? branchQty_(pr.id, fixed) : pr.stock, last_sales: [] };
  // POS price card: how much each branch holds (and what is on the way), so stock can be fetched from another branch
  if (branchesOn_() && !isService_(pr)) {
    var bsd = branchStockData_(false, pr.id), bsr = branchStockRow_(pr, bsd);
    out.branch_stock = { here: _branch || '', transit: bsr.transit, total: bsr.total, branches: bsd.list.filter(function (b) { return b.active || bsr.by[b.id]; }).map(function (b) { return { id: b.id, name: b.name, main: !!b.main, qty: bsr.by[b.id] }; }) };
  }
  var actSale = indexBy_(all_('Sales').filter(function (s) { return s.status === 'active' && branchSees_('Sales', s.id) && (can_(user, 'sales.all') || s.user_id === user.id); }));
  var si = all_('SaleItems').filter(function (i) { return i.product_id === pr.id && actSale[i.sale_id]; });
  out.last_sales = si.slice(-3).reverse().map(function (i) { var s = actSale[i.sale_id]; return { price: i.price, qty: i.qty, date: s.date, invoice_no: s.invoice_no, customer: s.customer_name }; });
  // POS hover card: last and second-last selling price, the highest, lowest and average (per unit, weighted by quantity),
  // and — with a customer chosen — what this customer paid the last 3 times.
  var line = function (i) { var s = actSale[i.sale_id]; return { price: round_(num_(i.price), 4), qty: i.qty, date: String(s.date).slice(0, 10), invoice_no: s.invoice_no, customer: s.customer_name || '' }; };
  var qty = 0, value = 0, max = null, min = null;
  si.forEach(function (i) { var pr0 = num_(i.price), q0 = num_(i.qty); qty += q0; value += pr0 * q0; if (max === null || pr0 > max) max = pr0; if (min === null || pr0 < min) min = pr0; });
  out.sale_stats = { times: si.length, qty: round_(qty, 4), last: si.length ? line(si[si.length - 1]) : null, second: si.length > 1 ? line(si[si.length - 2]) : null,
    max: max === null ? null : round_(max, 4), min: min === null ? null : round_(min, 4), avg: qty > 0 ? round_(value / qty, 2) : null };
  if (p.customer_id) out.customer_sales = si.filter(function (i) { return actSale[i.sale_id].customer_id === p.customer_id; }).slice(-3).reverse().map(line);
  var canSeePurchaseDetails = can_(user, 'cost') || can_(user, 'purchase');
  var canSeeCost = can_(user, forPos ? 'pos.cost' : 'cost');
  if (canSeeCost || (!forPos && canSeePurchaseDetails)) {
    var actPur = indexBy_(all_('Purchases').filter(function (x) { return x.status === 'active' && branchSees_('Purchases', x.id); }));
    var pi = all_('PurchaseItems').filter(function (i) { return i.product_id === pr.id && actPur[i.purchase_id]; });
    var last = pi[pi.length - 1];
    if (canSeeCost) {
      var qtyPurchased = sum_(pi, function (i) { return num_(i.qty); });
      if (!fixed || qtyPurchased > 0) out.avg_cost = fixed ? round_(sum_(pi, function (i) { return purchaseInventoryCost_(i); }) / qtyPurchased, 4) : pr.cost_price;
      if (pi.length) {
        var costs = pi.map(function (i) { return num_(i.cost); });
        out.cost_stats = { min: round_(Math.min.apply(null, costs), 4), max: round_(Math.max.apply(null, costs), 4), avg: round_(out.avg_cost, 4), times: pi.length };
      }
    }
    var purchase = last && actPur[last.purchase_id];
    out.last_purchase = purchase ? { cost: last.cost, date: purchase.date } : null;
    if (purchase && canSeePurchaseDetails) {
      out.last_purchase.qty = last.qty;
      out.last_purchase.invoice_no = purchase.invoice_no;
      out.last_purchase.supplier = purchase.supplier_name;
    }
  }
  return out;
}

/** Value of manual stock adjustments in the date range (negative = stock lost). Keyed by day or month if `key` is given. */
function stockAdjustValue_(from, to, key) {
  var by = {}, total = 0;
  var add = function (d, value) { d = String(d || '').slice(0, 10); if (!d || !inRange_(d, from, to)) return; total += value; if (key) by[key(d)] = (by[key(d)] || 0) + value; };
  all_('ItemEvents').forEach(function (e) {
    if (e.event !== 'stock_adjust') return;
    var d = String(e.ts || '').slice(0, 10); if (!inRange_(d, from, to)) return;
    var v = num_(e.amount); total += v;
    if (key) by[key(d)] = (by[key(d)] || 0) + v;
  });
  all_('WarrantyClaims').forEach(function (claim) {
    var rep = valuation_(claim.replacement);
    if (!rep || (rep.kind !== 'unit' && rep.kind !== 'serial')) return;
    var log = []; try { log = JSON.parse(claim.log || '[]'); } catch (e) {}
    var replaced = log.filter(function (entry) { return entry.status === 'Replaced'; })[0];
    add(replaced ? replaced.ts : claim.date, -num_(rep.cost));
    if (rep.restocked) add(rep.restocked_at, num_(rep.cost));
  });
  return key ? by : round_(total);
}
/* ---- Profit: gross = sales − cost of goods − profit on returned goods; net = gross − expenses ---- */
/** Currency COGS is allocated cumulatively; raw four-decimal return costs remain for stock valuation. */
function returnProfit_(ret) {
  if (!_mem.__returnProfits) {
    var costs = {}, profits = {};
    all_('SalesReturns').forEach(function (r) {
      if (r.status !== 'active') return;
      var before = costs[r.sale_id] || 0, after = round_(before + num_(r.cost), 4);
      profits[r.id] = round_(r.total - (round_(after) - round_(before)));
      costs[r.sale_id] = after;
    });
    _mem.__returnProfits = profits;
  }
  return _mem.__returnProfits[ret.id] || 0;
}
function profitSaleVisible_(s) {
  return branchSees_('Sales', s.id);
}
function profitReturnVisible_(r, sales) {
  return !!sales[r.sale_id] && profitSaleVisible_(sales[r.sale_id]) && branchSees_('SalesReturns', r.id);
}
function reportAdjustments_(from, to, key) {
  var fixed = _reqUser && branchFixed_(_reqUser);
  return {
    stock_adjust: fixed ? (key ? {} : 0) : stockAdjustValue_(from, to, key),
    rebates: rebateTotal_(from, to, key, fixed),
    writeoffs: writeoffTotal_(from, to, key, fixed),
    customer_charges: ledgerChargeTotal_('customer', from, to, key, fixed),
    supplier_charges: ledgerChargeTotal_('supplier', from, to, key, fixed)
  };
}
function profitSummary_(from, to, forMonth) {
  var inR = function (x) { return x.status === 'active' && inRange_(x.date, from, to); };
  var salesById = indexBy_(all_('Sales')), fm = forMonth || expenseForMonthMap_();
  var s = all_('Sales').filter(function (x) { return inR(x) && profitSaleVisible_(x); });
  var r = all_('SalesReturns').filter(function (x) { return inR(x) && profitReturnVisible_(x, salesById); });
  // expenses count in the month they are for (November's rent paid in December is November's)
  var e = all_('Expenses').filter(function (x) { return x.status === 'active' && inRange_(expenseBookDate_(x, fm), from, to) && branchSees_('Expenses', x.id); });
  var sales = round_(sum_(s, function (x) { return x.total; })), returns = round_(sum_(r, function (x) { return x.total; }));
  var o = {
    invoices: s.length, sales: sales, discount: round_(sum_(s, function (x) { return x.discount; })),
    cost: round_(sum_(s, function (x) { return x.cost; })), sales_profit: round_(sum_(s, function (x) { return x.profit; })),
    return_count: r.length, returns: returns, returns_cost: round_(sum_(r, function (x) { return x.total - returnProfit_(x); })),
    returns_profit: round_(sum_(r, function (x) { return returnProfit_(x); })),
    expense_count: e.length, expenses: round_(sum_(e, function (x) { return x.amount; }))
  };
  o.net_sales = round_(sales - returns);
  o.gross = round_(o.sales_profit - o.returns_profit);
  Object.assign(o, reportAdjustments_(from, to));
  o.net = round_(o.gross - o.expenses + o.stock_adjust + o.rebates - o.writeoffs + o.customer_charges - o.supplier_charges);
  o.margin = o.net_sales > 0 ? round_(o.gross / o.net_sales * 100, 1) : 0;
  o.net_margin = o.net_sales > 0 ? round_(o.net / o.net_sales * 100, 1) : 0;
  return o;
}
/** Allocate each document's currency COGS cumulatively, preserving its exact total. */
function reportItemCosts_(items, documents, foreignKey, targetCost) {
  var grouped = {}, costs = {};
  items.forEach(function(i) { if (documents[i[foreignKey]]) (grouped[i[foreignKey]] = grouped[i[foreignKey]] || []).push(i); });
  Object.keys(grouped).forEach(function(id) {
    var list = grouped[id], raw = sum_(list,function(i) { return num_(i.cost); }), target = targetCost(documents[id]), through = 0, allocated = 0;
    list.forEach(function(i) { through += num_(i.cost); var next = raw > 0 ? round_(target * through / raw) : 0; costs[i.id] = round_(next - allocated); allocated = next; });
  });
  return costs;
}
function unitQuantityText_(units) { return Object.keys(units).sort().map(function(u) { return round_(units[u],4)+' '+u; }).join(' · '); }
function profitReport_(p, user) {
  if (!can_(user, 'cost')) fail_('Permission denied');
  var today = today_(), from = String(p.from || today.slice(0, 8) + '01').slice(0, 10), to = String(p.to || today).slice(0, 10);
  if (from > to) fail_('The start date is after the end date');
  var days = Math.round((new Date(to + 'T12:00:00Z') - new Date(from + 'T12:00:00Z')) / 864e5) + 1;
  var group = p.group === 'month' || p.group === 'day' ? p.group : days > 62 ? 'month' : 'day';
  var key = function (d) { return group === 'month' ? String(d).slice(0, 7) : String(d).slice(0, 10); };
  var inR = function (x) { return x.status === 'active' && inRange_(x.date, from, to); };
  var salesById = indexBy_(all_('Sales'));
  var sales = all_('Sales').filter(function (x) { return inR(x) && profitSaleVisible_(x); });
  var rets = all_('SalesReturns').filter(function (x) { return inR(x) && profitReturnVisible_(x, salesById); });
  var fm = expenseForMonthMap_(), book = function (x) { return expenseBookDate_(x, fm); };
  var exps = all_('Expenses').filter(function (x) { return x.status === 'active' && inRange_(book(x), from, to) && branchSees_('Expenses', x.id); });

  var tl = {}, row = function (k) { return tl[k] = tl[k] || { period: k, invoices: 0, sales: 0, cost: 0, returns: 0, returns_profit: 0, gross: 0, expenses: 0, net: 0 }; };
  sales.forEach(function (s) { var r = row(key(s.date)); r.invoices++; r.sales += s.total; r.cost += s.cost; r.gross += s.profit; });
  rets.forEach(function (x) { var r = row(key(x.date)); r.returns += x.total; r.returns_profit += returnProfit_(x); r.gross -= returnProfit_(x); });
  exps.forEach(function (x) { row(key(book(x))).expenses += x.amount; });
  var adjustments = reportAdjustments_(from, to, key);
  var adj = adjustments.stock_adjust, reb = adjustments.rebates, wo = adjustments.writeoffs;
  var cch = adjustments.customer_charges, sch = adjustments.supplier_charges;
  Object.keys(adj).concat(Object.keys(reb), Object.keys(wo), Object.keys(cch), Object.keys(sch)).forEach(function (k) { row(k); });
  var timeline = Object.keys(tl).sort().map(function (k) {
    var r = tl[k]; ['sales', 'cost', 'returns', 'returns_profit', 'gross', 'expenses'].forEach(function (f) { r[f] = round_(r[f]); });
    r.stock_adjust = round_(adj[k] || 0);
    r.rebates = round_(reb[k] || 0);
    r.writeoffs = round_(wo[k] || 0);
    r.customer_charges = round_(cch[k] || 0); r.supplier_charges = round_(sch[k] || 0);
    r.net = round_(r.gross - r.expenses + r.stock_adjust + r.rebates - r.writeoffs + r.customer_charges - r.supplier_charges); return r;
  });

  // Per product: allocate each invoice discount before subtracting returned profit.
  var sIds = indexBy_(sales), rIds = indexBy_(rets), pg = {};
  var prow = function (id, name, unit) { return pg[id] = pg[id] || { product_id: id, name: name, unit: unit || 'pcs', qty: 0, revenue: 0, cost: 0, returned_qty: 0, returns: 0, returns_profit: 0, profit: 0 }; };
  var saleItems = all_('SaleItems'), returnItems = all_('SalesReturnItems'), saleItemMap = indexBy_(saleItems);
  var saleCosts = reportItemCosts_(saleItems,sIds,'sale_id',function(s) { return s.cost; });
  var returnCosts = reportItemCosts_(returnItems,rIds,'return_id',function(r) { return round_(r.total-returnProfit_(r)); });
  var invoiceItems = {}, itemsProfit = 0;
  saleItems.forEach(function (i) { if (sIds[i.sale_id]) (invoiceItems[i.sale_id] = invoiceItems[i.sale_id] || []).push(i); });
  Object.keys(invoiceItems).forEach(function (id) {
    var invoice = sIds[id], gross = 0, allocated = 0;
    invoiceItems[id].forEach(function (i) {
      gross += num_(i.total);
      var through = invoice.subtotal > 0 ? round_(invoice.total * gross / invoice.subtotal) : 0;
      var revenue = round_(through - allocated), cost = saleCosts[i.id] || 0;
      allocated = through;
      var r = prow(i.product_id, i.name, i.unit);
      r.qty += i.qty; r.revenue += revenue; r.cost += cost; r.profit += revenue - cost;
      itemsProfit += num_(i.total) - cost;
    });
  });
  returnItems.forEach(function (i) { if (!rIds[i.return_id]) return; var r = prow(i.product_id, i.name, (saleItemMap[i.sale_item_id] || {}).unit), cost = returnCosts[i.id] || 0; r.returned_qty += i.qty; r.returns += i.total; r.returns_profit += i.total - cost; r.profit -= i.total - cost; });
  var products = Object.keys(pg).map(function (k) {
    var r = pg[k]; ['revenue', 'cost', 'returns', 'returns_profit', 'profit'].forEach(function (f) { r[f] = round_(r[f]); });
    r.qty = round_(r.qty, 4); r.returned_qty = round_(r.returned_qty, 4);
    r.margin = r.revenue - r.returns > 0 ? round_(r.profit / (r.revenue - r.returns) * 100, 1) : 0; return r;
  }).sort(function (a, b) { return b.profit - a.profit; });

  // Per staff member (returns count against the person who made the original sale).
  var allSales = indexBy_(all_('Sales')), st = {};
  var srow = function (n) { n = n || '—'; return st[n] = st[n] || { name: n, invoices: 0, sales: 0, returns: 0, gross: 0 }; };
  sales.forEach(function (s) { var r = srow(s.user_name); r.invoices++; r.sales += s.total; r.gross += s.profit; });
  rets.forEach(function (x) { var r = srow((allSales[x.sale_id] || {}).user_name || x.user); r.returns += x.total; r.gross -= returnProfit_(x); });
  var staff = Object.keys(st).map(function (k) { var r = st[k]; r.sales = round_(r.sales); r.returns = round_(r.returns); r.gross = round_(r.gross); return r; })
    .sort(function (a, b) { return b.gross - a.gross; });

  var ec = {};
  exps.forEach(function (x) { var c = x.category || 'Other', r = ec[c] = ec[c] || { category: c, count: 0, amount: 0 }; r.count++; r.amount += x.amount; });
  var expenses = Object.keys(ec).map(function (k) { ec[k].amount = round_(ec[k].amount); return ec[k]; }).sort(function (a, b) { return b.amount - a.amount; });

  var summary = profitSummary_(from, to, fm);
  summary.items_profit = round_(itemsProfit);
  return { from: from, to: to, group: group, summary: summary, timeline: timeline, products: products, staff: staff, expenses: expenses, expense_months: expenseMonthNotes_(from, to, fm, exps) };
}
/** For the Profit page: expenses of this period paid after it, expenses paid in it for another month (counted there),
 *  and Monthly expenses lines of its months that are not paid yet (the months are not complete). */
function expenseMonthNotes_(from, to, fm, exps) {
  var item = function (x) { return { id: x.id, category: x.category, note: x.note, date: x.date, for_month: expenseForMonth_(x, fm), amount: num_(x.amount) }; };
  var later = exps.filter(function (x) { return String(x.date).slice(0, 10) > to; }).map(item);
  var elsewhere = all_('Expenses').filter(function (x) { return x.status === 'active' && branchSees_('Expenses', x.id) && inRange_(x.date, from, to) && !inRange_(expenseBookDate_(x, fm), from, to); }).map(item);
  var month = today_().slice(0, 7), first = from.slice(0, 7), lastM = to.slice(0, 7) < month ? to.slice(0, 7) : month, pending = [];
  if (first <= lastM && monthAdd_(first, 24) > lastM) {
    var monthsIn = {}; for (var m = first; m <= lastM; m = monthAdd_(m, 1)) monthsIn[m] = 1;
    recurringStatus_(false).forEach(function (t) {
      if (t.active === false) return;
      t.open.forEach(function (o) { if (monthsIn[o.month]) pending.push({ name: t.name, month: o.month, pay_by: o.pay_by, amount: o.amount, staff_id: t.staff_id || '' }); });
      // a "last month" line: this month is paid next month, so it is still to come
      if (t.pays_for === 'last' && t.next && monthsIn[t.next.month]) pending.push({ name: t.name, month: t.next.month, pay_by: t.next.pay_by, amount: num_(t.amount), staff_id: t.staff_id || '', later: true });
    });
    pending.forEach(function (x) { // a salary: what is left after the advances and salary already paid for that month
      if (!x.staff_id) return;
      var paid = expenseLimit_(hrSalaryCategory_() || 'Salary', x.staff_id, x.month + '-01').spent; x.paid = round_(paid); x.amount = round_(Math.max(x.amount - paid, 0));
    });
  }
  var sum = function (l) { return round_(sum_(l, function (x) { return x.amount; })); };
  return { later: later, later_total: sum(later), elsewhere: elsewhere, elsewhere_total: sum(elsewhere), pending: pending, pending_total: sum(pending) };
}

/** Activity log (Admin → Activity log): who did what, newest first. Filters: from / to (dates), user, text. Day-close
 *  records and every other audited action are included; details are returned as stored (small JSON). */
function auditList_(p, user) {
  var from = p.from || '', to = p.to || '', who = String(p.user || ''), q = String(p.q || '').trim().toLowerCase(), act = String(p.action || '');
  if ((from && !isDate_(from)) || (to && !isDate_(to))) fail_('Choose valid dates');
  var rows = all_('AuditLog').filter(function (r) {
    var d = String(r.ts || '').slice(0, 10);
    if ((from && d < from) || (to && d > to)) return false;
    if (who && r.user !== who) return false;
    if (act && String(r.action || '').indexOf(act) !== 0) return false;
    if (q && (String(r.action) + ' ' + String(r.detail) + ' ' + String(r.user)).toLowerCase().indexOf(q) < 0) return false;
    return true;
  });
  var users = {}; all_('AuditLog').forEach(function (r) { if (r.user) users[r.user] = 1; });
  var total = rows.length;
  rows = rows.slice(-1000).reverse().map(function (r) { return { id: r.id, ts: r.ts, user: r.user, action: r.action, detail: String(r.detail || '').slice(0, 2000) }; });
  return { rows: rows, total: total, users: Object.keys(users).sort() };
}

/** POS "Quick add": the products sold most often (by number of invoices) in the last 60 days. Staff who may not view
 *  other staff's sales get their own best sellers. Only active, in-stock or service products are returned. */
function posPicks_(p, user) {
  var from = addDays_(today_(), -60), all = can_(user, 'sales.all');
  var sales = indexBy_(all_('Sales').filter(function (s) { return s.status === 'active' && String(s.date).slice(0, 10) >= from && (all || s.user_id === user.id); }));
  var count = {};
  all_('SaleItems').forEach(function (i) { if (sales[i.sale_id]) { var c = count[i.product_id] = count[i.product_id] || {}; c[i.sale_id] = 1; } });
  var prods = indexBy_(all_('Products'));
  return Object.keys(count).map(function (id) { return { product_id: id, invoices: Object.keys(count[id]).length }; })
    .filter(function (r) { var x = prods[r.product_id]; return x && x.active && (isService_(x) || x.stock > 0); })
    .sort(function (a, b) { return b.invoices - a.invoices; }).slice(0, 60);
}

function dashboard_(p, user) {
  var full = can_(user, 'reports') && can_(user, 'dash.money'), showCost = can_(user, 'cost'), today = today_(), month = today.slice(0, 7), yesterday = addDays_(today, -1);
  var inP = { today: function (d) { return d === today; }, yesterday: function (d) { return d === yesterday; }, month: function (d) { return d.slice(0, 7) === month; }, total: function () { return true; } };
  var salesById = indexBy_(all_('Sales'));
  var sales = all_('Sales').filter(function (s) { return s.status === 'active' && profitSaleVisible_(s) && (full || s.user_id === user.id); });
  var fixed = branchFixed_(user);
  function visible(table, row) {
    return row.status === 'active' && branchSees_(table, row.id) &&
      (table !== 'SalesReturns' || profitReturnVisible_(row, salesById));
  }
  var out = { limited: !full, user: user.name, date: today };

  var fmDash = full ? expenseForMonthMap_() : {};
  function cards(period) {
    var f = inP[period];
    var s = sales.filter(function (x) { return f(x.date); });
    var c = { sales: round_(sum_(s, function (x) { return x.total; })), invoices: s.length, due: round_(sum_(s, function (x) { return x.due; })) };
    if (!full) return c;
    var sr = all_('SalesReturns').filter(function (x) { return visible('SalesReturns', x) && f(x.date); });
    var pu = all_('Purchases').filter(function (x) { return visible('Purchases', x) && f(x.date); });
    var pr = all_('PurchaseReturns').filter(function (x) { return visible('PurchaseReturns', x) && f(x.date); });
    var ex = all_('Expenses').filter(function (x) { return visible('Expenses', x) && f(expenseBookDate_(x, fmDash)); });
    c.sales_returns = round_(sum_(sr, function (x) { return x.total; }));
    c.purchases = round_(sum_(pu, function (x) { return x.total; }));
    c.purchase_returns = round_(sum_(pr, function (x) { return x.total; }));
    c.expenses = round_(sum_(ex, function (x) { return x.amount; }));
    if (showCost) {
      c.gross_profit = round_(sum_(s, function (x) { return x.profit; }) - sum_(sr, function (x) { return returnProfit_(x); }));
      var cr = period === 'total' ? ['', ''] : period === 'today' ? [today, today] : period === 'yesterday' ? [yesterday, yesterday] : [month + '-01', today];
      Object.assign(c, reportAdjustments_(cr[0], cr[1]));
      c.net_profit = round_(c.gross_profit - c.expenses + c.stock_adjust + c.rebates - c.writeoffs + c.customer_charges - c.supplier_charges);
    }
    return c;
  }
  out.today = cards('today'); out.yesterday = cards('yesterday'); out.month = cards('month'); out.total = cards('total');

  // Sales history cards: this week (Sat–Fri), this / last month, last 6 months, this / last year.
  var y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  var ym = function (yy, mm) { while (mm < 1) { mm += 12; yy--; } return yy + '-' + ('0' + mm).slice(-2); };
  var lastDay = function (s) { var d = new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)), 0); return s + '-' + ('0' + d.getDate()).slice(-2); };
  var dow = new Date(today + 'T12:00:00').getDay(); // 0 = Sunday … 6 = Saturday
  var lm = ym(y, m - 1);
  var ranges = [
    ['week', 'This week', addDays_(today, -((dow + 1) % 7)), today],
    ['month', 'This month', month + '-01', today],
    ['last_month', 'Last month', lm + '-01', lastDay(lm)],
    ['six_months', 'Last 6 months', ym(y, m - 5) + '-01', today],
    ['year', 'This year', y + '-01-01', today],
    ['last_year', 'Last year', (y - 1) + '-01-01', (y - 1) + '-12-31']
  ];
  var act = function (t) { return full ? all_(t).filter(function (x) { return visible(t, x); }) : []; };
  var srAll = act('SalesReturns'), puAll = act('Purchases'), prAll = act('PurchaseReturns'), exAll = act('Expenses');
  var openSales = full ? saleOpenDues_() : {}, openPurchases = full ? purchaseOpenDues_() : {};
  out.periods = ranges.map(function (r) {
    var inR = function (x) { var d = String(x.date).slice(0, 10); return d >= r[2] && d <= r[3]; };
    var s = sales.filter(inR), ret = round_(sum_(srAll.filter(inR), function (x) { return x.total; }));
    var tot = round_(sum_(s, function (x) { return x.total; }));
    var row = { key: r[0], label: r[1], from: r[2], to: r[3], sales: tot, invoices: s.length, returns: ret, net: round_(tot - ret) };
    if (showCost && full) row.profit = round_(sum_(s, function (x) { return x.profit; }) - sum_(srAll.filter(inR), function (x) { return returnProfit_(x); }));
    if (full) {
      var sr = srAll.filter(inR), pu = puAll.filter(inR), pr = prAll.filter(inR), ex = exAll.filter(function (x) { return inR({ date: expenseBookDate_(x, fmDash) }); });
      row.sales_returns = { amount: ret, count: sr.length };
      row.purchases = { amount: round_(sum_(pu, function (x) { return x.total; })), count: pu.length };
      row.purchase_returns = { amount: round_(sum_(pr, function (x) { return x.total; })), count: pr.length };
      row.expenses = { amount: round_(sum_(ex, function (x) { return x.amount; })), count: ex.length };
      if (row.profit !== undefined) {
        row.gross_profit = { amount: row.profit, count: s.length };
        var adj = reportAdjustments_(r[2], r[3]);
        row.net_profit = { amount: round_(row.profit - row.expenses.amount + adj.stock_adjust + adj.rebates - adj.writeoffs + adj.customer_charges - adj.supplier_charges), count: ex.length };
      }
      var sd = s.filter(function (x) { return openSales[x.id] > 0; }), pd = pu.filter(function (x) { return openPurchases[x.id] > 0; });
      row.receivable = { amount: round_(sum_(sd, function (x) { return openSales[x.id]; })), count: sd.length };
      row.payable = { amount: round_(sum_(pd, function (x) { return openPurchases[x.id]; })), count: pd.length };
    }
    return row;
  });
  // Profit card: today, this week, this month, last 6 months — gross and net (admins / staff who see cost).
  if (full && showCost) {
    out.profit = [['today', 'Today', today, today]].concat(ranges.filter(function (r) { return ['week', 'month', 'six_months'].indexOf(r[0]) >= 0; }))
      .map(function (r) {
        var x = profitSummary_(r[2], r[3]);
        return { key: r[0], label: r[1], from: r[2], to: r[3], gross: x.gross, net: x.net, sales: x.net_sales, expenses: x.expenses, invoices: x.invoices, cost: round_(x.cost - x.returns_cost), margin: x.margin, net_margin: x.net_margin };
      });
  }

  var series = [];
  // Last 30 days (today included) for the dashboard chart.
  for (var i = 29; i >= 0; i--) {
    var d = addDays_(today, -i), ds = sales.filter(function (x) { return x.date === d; });
    // Same rule as the cards above: returns made that day come off the day's profit (and are shown beside its sales).
    var dr = srAll.filter(function (x) { return String(x.date).slice(0, 10) === d; });
    var row = { date: d, sales: round_(sum_(ds, function (x) { return x.total; })), invoices: ds.length, returns: round_(sum_(dr, function (x) { return x.total; })) };
    if (showCost) row.profit = round_(sum_(ds, function (x) { return x.profit; }) - (full ? sum_(dr, function (x) { return returnProfit_(x); }) : 0));
    series.push(row);
  }
  out.series = series;
  out.reminders = collectionReminders_(sales, today, can_(user, 'customers'));
  if (user.role === 'admin') out.repair_alerts = repairAlerts_();
  // "Needs attention": finished repair jobs (fixed or failed) still waiting for the customer to collect them.
  if (can_(user, 'expenses')) out.recurring_due = recurringList_().due;
  if (user.role === 'admin') out.approvals = approvalPending_().slice(0, 30);
  if (can_(user, 'suppliers')) { var waiting = rebatesPending_().filter(function (r) { return !fixed || (r.purchase_id && branchSees_('Purchases', r.purchase_id)); }); out.rebates_pending = { count: waiting.length, amount: round_(sum_(waiting, function (r) { return r.amount; })) }; }
  if (can_(user, 'service') && user.role !== 'technician') out.services_done = all_('Repairs').filter(function (r) { return isServiceJob_(r) && r.status === 'Work done' && branchSees_('Repairs', r.id); }).length;
  if (can_(user, 'repairs')) out.repairs_waiting = all_('Repairs').filter(function (r) { var st = repairStatusOf_(r); return !isServiceJob_(r) && (st === 'Completed' || st === 'Failed') && branchSees_('Repairs', r.id); }).length;
  out.top_products = topProducts_(sales, today, showCost);
  out.recent = sales.slice(-8).reverse().map(function (s) { return { id: s.id, invoice_no: s.invoice_no, customer_name: s.customer_name, total: s.total, due: s.due, date: s.date }; });

  var thDef = num_(getSetting_('low_stock_default', '5'));
  var products = fixed ? productsList_(user) : all_('Products');
  var lowAll = products.filter(function (x) { return x.active && !isService_(x) && x.stock <= (x.low_stock > 0 ? x.low_stock : thDef); });
  out.low_stock_count = lowAll.length; // the list below shows the 40 lowest; the count is every low-stock product
  out.low_stock = lowAll
    .sort(function (a, b) { return a.stock - b.stock; }).slice(0, 40)
    .map(function (x) { return { id: x.id, name: x.name, stock: x.stock, unit: x.unit, threshold: x.low_stock > 0 ? x.low_stock : thDef }; });
  if (can_(user, 'service')) {
    var seeAllJobs = can_(user, 'service.all');
    out.service_visits = [];
    all_('Repairs').forEach(function (r) {
      if (!isServiceJob_(r) || (!seeAllJobs && r.technician_id !== user.id) || !branchSees_('Repairs', r.id)) return;
      var visit = serviceVisit_(r);
      if (visit && visit.date === today) out.service_visits.push({ id: r.id, job_no: r.job_no, customer: r.customer_name, time: visit.time, technician: r.technician_name });
    });
    out.service_visits.sort(function (a, b) { return (a.time || '24:00').localeCompare(b.time || '24:00'); });
  }
  // Work for staff who do jobs and see no sales money (e.g. technicians): their own open repair / service jobs, and the
  // shop's jobs and claims waiting.
  if (!can_(user, 'dash.money') && (can_(user, 'repairs') || can_(user, 'service') || can_(user, 'warranty'))) {
    var jobs = all_('Repairs').filter(function (r) { return branchSees_('Repairs', r.id) && repairOpen_(r); });
    var mine = jobs.filter(function (r) { return r.technician_id === user.id && (isServiceJob_(r) ? can_(user, 'service') : can_(user, 'repairs')); });
    var w = { my_jobs: mine.sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); }).slice(0, 12).map(function (r) {
      return { id: r.id, job_no: r.job_no, service: isServiceJob_(r), date: r.date, customer: r.customer_name, what: r.device + (r.problem ? ' — ' + r.problem : ''), where: isServiceJob_(r) ? String(r.accessories || '') : '', status: isServiceJob_(r) ? r.status : repairStatusOf_(r) };
    }), my_service: mine.filter(isServiceJob_).length, my_repairs: mine.filter(function (r) { return !isServiceJob_(r); }).length };
    if (can_(user, 'repairs')) {
      var shopRepairs = jobs.filter(function (r) { return !isServiceJob_(r) && (can_(user, 'repairs.all') || r.technician_id === user.id); });
      w.repairs_open = shopRepairs.length; w.repairs_ready = shopRepairs.filter(function (r) { var st = repairStatusOf_(r); return st === 'Completed' || st === 'Failed'; }).length;
    }
    if (can_(user, 'service')) w.service_pending = jobs.filter(function (r) { return isServiceJob_(r) && r.status === 'Pending' && (can_(user, 'service.all') || r.technician_id === user.id); }).length;
    if (can_(user, 'warranty')) {
      var cl = all_('WarrantyClaims').filter(function (c) { return (!c.sale_id || branchSees_('Sales', c.sale_id)) && c.status !== 'Delivered' && c.status !== 'Rejected'; });
      w.claims_open = cl.length; w.claims_at_vendor = cl.filter(function (c) { return c.status === 'Sent to Vendor'; }).length;
    }
    out.work = w;
  }
  // What this person may see on the dashboard (Users → permissions): no sales money, no top sellers, no low stock list.
  out.show = { money: can_(user, 'dash.money'), top: can_(user, 'dash.top'), low_stock: can_(user, 'dash.lowstock') };
  if (!out.show.top) delete out.top_products;
  if (!out.show.low_stock) { delete out.low_stock; delete out.low_stock_count; }
  if (!out.show.money) {
    ['today', 'yesterday', 'month', 'total'].forEach(function (k) { if (out[k]) out[k] = { invoices: out[k].invoices }; });
    delete out.periods; delete out.profit; delete out.reminders;
    out.series = (out.series || []).map(function (x) { return { date: x.date, invoices: x.invoices }; });
  }
  if (!full) return out;

  var accs = visibleAccounts_(user).filter(function (a) { return a.active; });
  out.accounts = accs.map(function (a) { return { id: a.id, name: a.name, type: a.type, number: a.number, balance: a.balance }; });
  out.receivable = round_(fixed ? sum_(sales, function (x) { return openSales[x.id]; }) : sum_(customersList_(), function (c) { return c.balance > 0 ? c.balance : 0; }));
  out.payable = round_(fixed ? sum_(puAll, function (x) { return openPurchases[x.id]; }) : sum_(suppliersList_(), function (c) { return c.balance > 0 ? c.balance : 0; }));
  out.stock_value = showCost ? round_(sum_(products, function (x) { return x.stock * x.cost_price; })) : undefined;
  var goods = products.filter(function (x) { return x.active && !isService_(x); }), held = goods.filter(function (x) { return x.stock > 0; });
  out.stock_summary = {
    products: goods.length, in_stock: held.length, out_of_stock: goods.length - held.length,
    sale_value: round_(sum_(held, function (x) { return x.stock * x.sale_price; })),
    unpriced: held.filter(function (x) { return !(x.sale_price > 0); }).length
  };
  var stockRows = (fixed ? [] : stockAnalysis_().rows).filter(function(r) { return r.active && r.stock > 0; });
  if (!fixed) out.product_summary = stockQuantitySummary_(stockRows);
  if (showCost) {
    var costs = { age3: 0, age6: 0, age12: 0, expiring: 0, expired: 0 };
    var cut3 = stockMonthCutoff_(today, 3), cut6 = stockMonthCutoff_(today, 6), cut12 = stockMonthCutoff_(today, 12), soon = addDays_(today, 30);
    stockRows.forEach(function (r) { r.lots.forEach(function (l) {
      var cost = l.qty * num_(l.unit_cost);
      if (l.date && l.date < cut3) costs.age3 += cost;
      if (l.date && l.date < cut6) costs.age6 += cost;
      if (l.date && l.date < cut12) costs.age12 += cost;
      if (l.expiry && l.expiry < today) costs.expired += cost;
      else if (l.expiry && l.expiry <= soon) costs.expiring += cost;
    }); });
    Object.keys(costs).forEach(function (k) { costs[k] = round_(costs[k]); });
    if (!fixed) out.product_summary_cost = costs;
    out.stock_summary.cost_value = round_(sum_(held, function (x) { return x.stock * x.cost_price; }));
    out.stock_summary.expected_profit = round_(out.stock_summary.sale_value - out.stock_summary.cost_value);
  }
  var claims = all_('WarrantyClaims').filter(function (c) { return !fixed || (salesById[c.sale_id] && branchSees_('Sales', c.sale_id)); });
  out.claims = {
    pending: claims.filter(function (c) { return c.status === 'Pending'; }).length,
    vendor: claims.filter(function (c) { return c.status === 'Sent to Vendor'; }).length,
    ready: claims.filter(function (c) { return c.status === 'Repaired' || c.status === 'Replaced'; }).length
  };
  out.leaderboard = {};
  ['today', 'month', 'total'].forEach(function (per) {
    var g = {};
    sales.filter(function (x) { return inP[per](x.date); }).forEach(function (x) {
      var r = g[x.user_name] = g[x.user_name] || { name: x.user_name, invoices: 0, total: 0, profit: 0 };
      r.invoices++; r.total += x.total; r.profit += x.profit;
    });
    out.leaderboard[per] = Object.keys(g).map(function (k) { var r = g[k]; return { name: r.name, invoices: r.invoices, total: round_(r.total), profit: showCost ? round_(r.profit) : undefined }; })
      .sort(function (a, b) { return b.total - a.total; });
  });
  // New shop: the five first steps, for the admin, until all of them are done.
  if (user.role === 'admin') {
    var anyActive = function (t) { return all_(t).some(function (r) { return r.status === undefined || r.status === '' || r.status === 'active'; }); };
    var setup = {
      shop: !!(String(getSetting_('shop_phone', '')).trim() && String(getSetting_('shop_address', '')).trim()),
      logo: !!String(getSetting_('shop_logo', '')).trim(),
      product: all_('Products').some(function (r) { return r.active !== false; }),
      purchase: anyActive('Purchases'),
      sale: anyActive('Sales')
    };
    if (!(setup.shop && setup.logo && setup.product && setup.purchase && setup.sale)) out.setup = setup;
  }
  return out;
}

/* ============================================================================
 *  21. REPORTS HUB
 * ========================================================================== */
function bucket_(d, group) { d = String(d || ''); return group === 'yearly' ? d.slice(0, 4) : group === 'monthly' ? d.slice(0, 7) : d.slice(0, 10); }
function col_(key, label, type, sum) { return { key: key, label: label, type: type || 'text', sum: !!sum }; }
function finishReport_(title, columns, rows, extra) {
  var totals = null;
  if (columns.some(function (c) { return c.sum; })) {
    totals = {};
    columns.forEach(function (c) { if (c.sum) totals[c.key] = round_(sum_(rows, function (r) { return num_(r[c.key]); })); });
  }
  return Object.assign({ title: title, columns: columns, rows: rows, totals: totals }, extra || {});
}
/** Reports for staff without the cost permission never carry cost or profit, not even in hidden fields. */
/* ---- Financial statements (Reports hub): Profit & loss and Balance sheet ----
 * Each returns { title, columns: [{key,label}], lines: [{label, values:{key: amount}, kind, indent}] }.
 * kind: 'section' (heading), 'line', 'total', 'grand'. Expenses and costs are negative numbers. */
function statementAccess_(user) { if (!can_(user, 'reports') || !can_(user, 'cost')) fail_('Permission denied: the financial statements need "Reports" and "See cost price & profit margins"'); }
function comparePeriod_(from, to) {
  if (!from || !to) return null;
  var lastOf = function (ym) { var d = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0); return ym + '-' + ('0' + d.getDate()).slice(-2); };
  var prevMonth = function (ym) { var y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)) - 1; if (m < 1) { m = 12; y--; } return y + '-' + ('0' + m).slice(-2); };
  if (from.slice(8) === '01' && from.slice(0, 7) === to.slice(0, 7)) {
    var pm = prevMonth(from.slice(0, 7)), end = to === lastOf(to.slice(0, 7)) ? lastOf(pm) : pm + '-' + to.slice(8);
    if (end > lastOf(pm)) end = lastOf(pm);
    return { from: pm + '-01', to: end, label: pm };
  }
  var days = Math.round((new Date(to + 'T12:00:00') - new Date(from + 'T12:00:00')) / 864e5) + 1;
  return { from: addDays_(from, -days), to: addDays_(from, -1), label: 'Previous ' + days + ' days' };
}
function profitLoss_(p, user) {
  statementAccess_(user);
  var from = p.from || '', to = p.to || '';
  if ((from && !isDate_(from)) || (to && !isDate_(to))) fail_('Choose valid dates');
  if (from && to && from > to) fail_('From date must not be after To date');
  var cmp = p.compare === false ? null : comparePeriod_(from, to);
  var periods = [{ key: 'current', from: from, to: to }].concat(cmp ? [{ key: 'previous', from: cmp.from, to: cmp.to }] : []);
  var sums = {}, cats = {}, fmPL = expenseForMonthMap_();
  periods.forEach(function (per) {
    sums[per.key] = profitSummary_(per.from, per.to, fmPL);
    all_('Expenses').forEach(function (e) {
      if (e.status !== 'active' || !branchSees_('Expenses', e.id) || !inRange_(expenseBookDate_(e, fmPL), per.from, per.to)) return;
      var c = String(e.category || 'Other'); cats[c] = cats[c] || {}; cats[c][per.key] = round_((cats[c][per.key] || 0) + num_(e.amount));
    });
  });
  var v = function (fn) { var o = {}; periods.forEach(function (per) { o[per.key] = round_(fn(sums[per.key])); }); return o; };
  var lines = [
    { label: 'Income', kind: 'section' },
    { label: 'Sales (after discounts)', values: v(function (x) { return x.sales; }), kind: 'line', indent: 1 },
    { label: 'Less: sales returns', values: v(function (x) { return -x.returns; }), kind: 'line', indent: 1 },
    { label: 'Net sales', values: v(function (x) { return x.net_sales; }), kind: 'total' },
    { label: 'Cost of goods sold', kind: 'section' },
    { label: 'Cost of items sold', values: v(function (x) { return -x.cost; }), kind: 'line', indent: 1 },
    { label: 'Less: cost of returned items', values: v(function (x) { return x.returns_cost; }), kind: 'line', indent: 1 },
    { label: 'Gross profit', values: v(function (x) { return x.gross; }), kind: 'total' },
    { label: 'Operating expenses', kind: 'section' }
  ];
  Object.keys(cats).sort(function (a, b) { return (cats[b].current || 0) - (cats[a].current || 0) || a.localeCompare(b); }).forEach(function (c) {
    var o = {}; periods.forEach(function (per) { o[per.key] = -round_(cats[c][per.key] || 0); }); lines.push({ label: c, values: o, kind: 'line', indent: 1 });
  });
  if (!Object.keys(cats).length) lines.push({ label: 'No expenses in this period', values: v(function () { return 0; }), kind: 'line', indent: 1 });
  lines.push({ label: 'Total expenses', values: v(function (x) { return -x.expenses; }), kind: 'total' });
  if (periods.some(function (per) { return Math.abs(sums[per.key].stock_adjust) > 0.005; })) lines.push({ label: 'Stock adjustments (written off / found)', values: v(function (x) { return x.stock_adjust; }), kind: 'line' });
  if (periods.some(function (per) { return Math.abs(sums[per.key].rebates) > 0.005; })) lines.push({ label: 'Other income: supplier rebates', values: v(function (x) { return x.rebates; }), kind: 'line' });
  if (periods.some(function (per) { return Math.abs(sums[per.key].writeoffs) > 0.005; })) lines.push({ label: 'Customer dues written off', values: v(function (x) { return -x.writeoffs; }), kind: 'line' });
  if (periods.some(function (per) { return sums[per.key].customer_charges; })) lines.push({ label: 'Customer charges', values: v(function (x) { return x.customer_charges; }), kind: 'line' });
  if (periods.some(function (per) { return sums[per.key].supplier_charges; })) lines.push({ label: 'Supplier charges', values: v(function (x) { return -x.supplier_charges; }), kind: 'line' });
  lines.push({ label: 'Net profit', values: v(function (x) { return x.net; }), kind: 'grand' });
  var columns = [{ key: 'current', label: from || to ? (from || 'Start') + ' to ' + (to || today_()) : 'All time' }];
  if (cmp) columns.push({ key: 'previous', label: cmp.from + ' to ' + cmp.to });
  var margins = {}; periods.forEach(function (per) { margins[per.key] = { gross: sums[per.key].margin, net: sums[per.key].net_margin }; });
  return { title: 'Profit & loss', from: from, to: to, compare: cmp, columns: columns, lines: lines, margins: margins };
}
function visibleAccounts_(user) {
  var allowed = accountScope_(user);
  return accountsList_().filter(function (a) { return allowed(a.id); });
}
function balanceSheet_(p, user) {
  statementAccess_(user);
  var fixed = branchFixed_(user);
  var accs = visibleAccounts_(user).filter(function (a) { return a.active || Math.abs(a.balance) > 0.005; });
  var stock = (fixed ? productsList_(user) : all_('Products')).filter(function (x) { return !isService_(x) && x.stock > 0; });
  var stockValue = round_(sum_(stock, function (x) { return x.stock * x.cost_price; }));
  var custs = fixed ? [] : customersList_(), sups = fixed ? [] : suppliersList_();
  var branchSales = fixed ? saleOpenDues_() : {};
  var branchPurchases = fixed ? purchaseOpenDues_() : {};
  var recv = round_(fixed ? sum_(Object.keys(branchSales).filter(function (id) { return branchSees_('Sales', id); }), function (id) { return branchSales[id]; }) : sum_(custs, function (c) { return c.balance > 0 ? c.balance : 0; })), custAdv = round_(sum_(custs, function (c) { return c.balance < 0 ? -c.balance : 0; }));
  var pay = round_(fixed ? sum_(Object.keys(branchPurchases).filter(function (id) { return branchSees_('Purchases', id); }), function (id) { return branchPurchases[id]; }) : sum_(sups, function (c) { return c.balance > 0 ? c.balance : 0; })), supAdv = round_(sum_(sups, function (c) { return c.balance < 0 ? -c.balance : 0; }));
  var cash = round_(sum_(accs, function (a) { return a.balance; }));
  var assets = round_(cash + stockValue + recv + supAdv), liab = round_(pay + custAdv), equity = round_(assets - liab);
  var shownAccounts = indexBy_(accs);
  var ownerNet = round_(sum_(ownerEntries_().filter(function (t) { return !fixed || !!shownAccounts[t.account_id]; }), function (t) { return t.direction === 'in' ? num_(t.amount) : -num_(t.amount); }));
  var L = function (label, amount, kind, indent) { return { label: label, values: { current: round_(amount) }, kind: kind, indent: indent || 0 }; };
  var lines = [{ label: 'Assets', kind: 'section' }, { label: 'Cash, bank & mobile banking', kind: 'section', indent: 1 }]
    .concat(accs.map(function (a) { return L(a.name, a.balance, 'line', 2); }))
    .concat([
      L('Stock at purchase cost (' + stock.length + ' products)', stockValue, 'line', 1),
      L('Customer dues (receivable)', recv, 'line', 1),
      L('Advances paid to suppliers', supAdv, 'line', 1),
      L('Total assets', assets, 'grand'),
      { label: 'Liabilities', kind: 'section' },
      L('Owed to suppliers (payable)', pay, 'line', 1),
      L('Customer advances', custAdv, 'line', 1),
      L('Total liabilities', liab, 'total'),
      { label: "Owner's equity", kind: 'section' },
      L("Owner's money put in, less taken out", ownerNet, 'line', 1),
      L('Profit kept in the shop and opening balances', round_(equity - ownerNet), 'line', 1),
      L('Total equity', equity, 'total'),
      L('Liabilities + equity', round_(liab + equity), 'grand')
    ]);
  return { title: fixed ? 'Balance sheet · ' + branchName_(fixed) : 'Balance sheet', date: today_(), columns: [{ key: 'current', label: 'As of ' + today_() }], lines: lines,
    note: fixed ? 'Includes assigned and shared accounts, branch stock, and open amounts on branch invoices. Party advances and opening balances are in the consolidated balance sheet.' : "Equity is what is left after everything owed is paid: assets − liabilities. Stock is valued at each product's current purchase cost." };
}

function reports_(p, user) {
  var rep = reportsRaw_(p, user);
  if (can_(user, 'cost')) return rep;
  var hidden = ['cost', 'profit', 'cost_price', 'wholesale_price', 'returns_cost', 'stock_adjust', 'rebates', 'writeoffs', 'customer_charges', 'supplier_charges'];
  var clean = function (o) { if (!o || typeof o !== 'object') return o; var c = Object.assign({}, o); hidden.forEach(function (k) { delete c[k]; }); return c; };
  rep.columns = (rep.columns || []).filter(function (c) { return hidden.indexOf(c.key) < 0; });
  rep.rows = (rep.rows || []).map(clean);
  if (rep.totals) rep.totals = clean(rep.totals);
  return rep;
}
function activeReportTotals_(report, status) {
  if (status !== 'cancelled' && report.totals) Object.keys(report.totals).forEach(function(key) {
    report.totals[key] = round_(sum_(report.rows.filter(function(row) { return row.status === 'active'; }), function(row) { return num_(row[key]); }));
  });
  return report;
}
/** What each supplier charged for each product: purchases in the period (all time when no dates), active only.
 *  Rows per product and supplier: times bought, quantity, last / lowest / average unit cost; the cheapest
 *  supplier of each product is marked. Optional filters: product_id, group_id, brand_id. */
function supplierPricesData_(p) {
  var from = p.from || '', to = p.to || '';
  var purs = indexBy_(all_('Purchases').filter(function (x) {
    return x.status === 'active' && inRange_(x.date, from, to) && branchSees_('Purchases', x.id);
  }));
  var prods = indexBy_(all_('Products')), sups = indexBy_(all_('Suppliers')), g = {};
  all_('PurchaseItems').forEach(function (i) {
    var pu = purs[i.purchase_id]; if (!pu || !(num_(i.qty) > 0)) return;
    var pr = prods[i.product_id] || {};
    if (p.product_id && i.product_id !== p.product_id) return;
    if (p.group_id && pr.category_id !== p.group_id) return;
    if (p.brand_id && pr.brand_id !== p.brand_id) return;
    var sid = pu.supplier_id || '', k = i.product_id + '|' + sid, unit = num_(i.cost);
    var r = g[k] = g[k] || { product_id: i.product_id, product: pr.name || i.name, supplier_id: sid, supplier: sid ? ((sups[sid] || {}).name || pu.supplier_name || 'Supplier') : 'No supplier', times: 0, qty: 0, spent: 0, last_date: '', last_cost: 0, min_cost: Infinity, _row: -1 };
    r.times++; r.qty = round_(r.qty + num_(i.qty), 4); r.spent += unit * num_(i.qty); r.min_cost = Math.min(r.min_cost, unit);
    var d = String(pu.date).slice(0, 10), row = pu._row || 0;
    if (d > r.last_date || (d === r.last_date && row >= r._row)) { r.last_date = d; r.last_cost = unit; r._row = row; }
  });
  var rows = Object.keys(g).map(function (k) { var r = g[k]; r.avg_cost = round_(r.spent / r.qty); r.min_cost = round_(r.min_cost); r.spent = round_(r.spent); delete r._row; return r; });
  var best = {}; rows.forEach(function (r) { if (!best[r.product_id] || r.last_cost < best[r.product_id]) best[r.product_id] = r.last_cost; });
  rows.forEach(function (r) { var n = rows.filter(function (x) { return x.product_id === r.product_id; }).length; r.cheapest = n > 1 && r.last_cost === best[r.product_id]; r.suppliers = n; });
  return rows.sort(function (a, b) { return a.product.localeCompare(b.product) || a.last_cost - b.last_cost; });
}
function supplierPrices_(p, user) {
  if (!can_(user, 'purchase') && !(can_(user, 'reports') && can_(user, 'cost'))) fail_('Permission denied: ' + PERMS.purchase);
  return supplierPricesData_(p);
}

/* ---- Sales below cost: invoice lines whose selling value (after the invoice discount) is under what the goods
 * cost. Services have no cost and are left out; cancelled invoices too. Needs "See cost price & profit margins". */
function belowCostRows_(from, to, user) {
  var own = !can_(user, 'sales.all'), sales = {}, items = {};
  all_('Sales').forEach(function (s) { if (s.status === 'active' && inRange_(s.date, from, to) && (!own || s.user_id === user.id) && branchSees_('Sales', s.id)) sales[s.id] = s; });
  all_('SaleItems').forEach(function (i) { if (sales[i.sale_id]) (items[i.sale_id] = items[i.sale_id] || []).push(i); });
  var rows = [];
  Object.keys(items).forEach(function (sid) {
    var s = sales[sid], lines = items[sid];
    lines.forEach(function (i) {
      var cost = num_(i.cost), net = invoiceLineNet_(i, lines, s);
      if (!(cost > 0) || net >= cost - 0.005) return;
      var q = num_(i.qty) || 1;
      rows.push({ date: String(s.date).slice(0, 10), invoice_no: s.invoice_no, sale_id: s.id, customer: s.customer_name || 'Walk-in', product: i.name, product_id: i.product_id,
        qty: i.qty, unit_price: round_(net / q), unit_cost: round_(cost / q), sold_for: round_(net), cost: round_(cost), loss: round_(cost - net), by: s.user_name || '' });
    });
  });
  return rows.sort(function (a, b) { return b.date.localeCompare(a.date) || b.loss - a.loss; });
}
var BELOW_COST_PERIODS = { today: 0, week: 6, month: 29, six_months: 182 };
function belowCostCard_(p, user) {
  if (!can_(user, 'cost')) fail_('Permission denied: ' + PERMS.cost);
  var period = BELOW_COST_PERIODS.hasOwnProperty(p.period) ? p.period : 'today', to = today_(), from = addDays_(to, -BELOW_COST_PERIODS[period]);
  var rows = belowCostRows_(from, to, user);
  return { period: period, from: from, to: to, count: rows.length, loss: round_(sum_(rows, function (r) { return r.loss; })), invoices: Object.keys(indexBy_(rows, 'sale_id')).length, rows: rows.slice(0, 100) };
}

/* ---- Dashboard notes: each user's own notes with an optional reminder (date and time, shop time). Kept in
 * Settings as 'notes_<user id>' (small, travels in every backup) and never sent to anyone else. */
var NOTE_MAX = 60;
function notesKey_(user) { return 'notes_' + user.id; }
function notesOf_(user) { var a = jsonSetting_(notesKey_(user), []); return Array.isArray(a) ? a : []; }
function notesList_(p, user) {
  return notesOf_(user).sort(function (a, b) { return (a.status === 'done') - (b.status === 'done') || String(a.remind_at || '9999').localeCompare(String(b.remind_at || '9999')) || String(b.created_at).localeCompare(String(a.created_at)); });
}
/** A note body is a little formatted text (bold, lists, links …). Anything else is taken out before it is kept. */
function noteHtml_(v) {
  var h = String(v || '').slice(0, 6000);
  h = h.replace(/<(script|style|iframe|object|embed|svg|math|template)[\s\S]*?<\/\1\s*>/gi, '').replace(/<\/?(script|style|iframe|object|embed|svg|math|template)[^>]*>/gi, '');
  h = h.replace(/<\/?([a-z0-9]+)([^>]*)>/gi, function (m, tag, attrs) {
    tag = tag.toLowerCase();
    if (['b', 'strong', 'i', 'em', 'u', 's', 'strike', 'h3', 'ul', 'ol', 'li', 'blockquote', 'a', 'br', 'p', 'div'].indexOf(tag) < 0) return '';
    if (m.charAt(1) === '/') return '</' + tag + '>';
    if (tag !== 'a') return '<' + tag + '>';
    var href = (attrs.match(/href\s*=\s*"([^"]*)"/i) || attrs.match(/href\s*=\s*'([^']*)'/i) || [])[1] || '';
    return /^(https?:|mailto:|tel:)/i.test(href.trim()) ? '<a href="' + href.trim().replace(/"/g, '&quot;') + '" target="_blank" rel="noopener noreferrer">' : '<a>';
  });
  return h;
}
function noteText_(html) { return String(html || '').replace(/<(br|\/p|\/div|\/li|\/h3|\/blockquote)[^>]*>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim(); }
function noteSave_(p, user) {
  var list = notesOf_(user), title = String(p.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  var body = p.body !== undefined ? noteHtml_(p.body) : '', text = p.body !== undefined ? noteText_(body).slice(0, 2000) : String(p.text || '').trim().slice(0, 600);
  if (p.body === undefined && text) body = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
  if (!title && !text) fail_('Write the note');
  var at = String(p.remind_at || '').trim();
  if (at && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at)) fail_('Choose the reminder date and time');
  if (at && !isDate_(at.slice(0, 10))) fail_('Choose a valid reminder date');
  var date = String(p.date || '').slice(0, 10);
  if (date && !isDate_(date)) fail_('Choose a valid note date');
  var color = ['yellow', 'blue', 'green', 'pink', 'violet'].indexOf(p.color) >= 0 ? p.color : 'yellow';
  var priority = ['normal', 'important', 'urgent'].indexOf(p.priority) >= 0 ? p.priority : 'normal';
  var n = p.id ? list.filter(function (x) { return x.id === p.id; })[0] : null;
  if (p.id && !n) fail_('Note not found');
  if (!n) { if (list.length >= NOTE_MAX) fail_('You have ' + NOTE_MAX + ' notes. Delete some old ones first'); n = { id: uid_(), created_at: now_() }; list.push(n); }
  n.title = title; n.body = body; n.text = text; n.date = date || n.date || today_(); n.priority = priority;
  n.remind_at = at; n.color = color; n.status = p.status === 'done' ? 'done' : 'open'; n.updated_at = now_();
  var json = JSON.stringify(list);
  if (json.length > 45000) fail_('Your notes are full. Shorten this note or delete some old ones first');
  setSetting_(notesKey_(user), json);
  return notesList_(p, user);
}
function noteDelete_(p, user) {
  var list = notesOf_(user), left = list.filter(function (x) { return x.id !== p.id; });
  if (left.length === list.length) fail_('Note not found');
  setSetting_(notesKey_(user), JSON.stringify(left));
  return notesList_(p, user);
}

/* ---- Party reports (Reports hub): due collections from customers, payments to suppliers, how old each due is
 * (aging), what one customer bought / one supplier sold us, and the small card shown when hovering a party.
 * Staff fixed to a branch see money only in their branch's accounts (and shared ones), and only their branch's
 * invoices; without "View sales made by other staff" a user sees only their own invoices. */
var AGING_BUCKETS = [['b30', '0–30 days', 0], ['b60', '31–60 days', 31], ['b90', '61–90 days', 61], ['b180', '91–180 days', 91], ['bmax', 'Over 180 days', 181]];
function agingBucket_(days) { var k = AGING_BUCKETS[0][0]; AGING_BUCKETS.forEach(function (b) { if (days >= b[2]) k = b[0]; }); return k; }
function agingLabel_(key) { var b = AGING_BUCKETS.filter(function (x) { return x[0] === key; })[0]; return b ? b[1] : 'No invoice'; }
function cleanPayNote_(n) { return String(n || '').replace(/\s*\[[^\]]*\]\s*$/, '').trim(); }
function partyMoneyRows_(kind, p, user) {
  var cust = kind === 'customer', table = cust ? 'CustomerLedger' : 'SupplierLedger', key = cust ? 'customer_id' : 'supplier_id';
  var parties = indexBy_(all_(cust ? 'Customers' : 'Suppliers')), accs = indexBy_(all_('Accounts')), from = p.from || '', to = p.to || '';
  var fixed = _reqUser ? branchFixed_(_reqUser) : '', ab = accountBranches_(), txns = {}, onPurchase = [];
  var src = String(p.source || 'all'), dir = String(p.direction || 'main');
  all_('AccountTxns').forEach(function (t) {
    if (t.voided) return;
    if (t.ref_type === (cust ? 'cpay' : 'spay')) txns[t.ref_id] = t;
    else if (!cust && t.ref_type === 'purchase' && t.direction === 'out') onPurchase.push(t);
  });
  var seenBranch = function (accId) { return !fixed || !ab[accId] || ab[accId] === fixed; };
  var rows = [];
  var add = function (o) {
    if (p.account_id && o.account_id !== p.account_id) return;
    if (p.staff && o.by !== p.staff) return;
    if (!seenBranch(o.account_id)) return;
    rows.push(o);
  };
  if (src !== 'invoice') all_(table).forEach(function (l) {
    if (l.voided || (l.type !== 'payment' && l.type !== 'refund') || !inRange_(l.date, from, to)) return;
    if (p.party_id && l[key] !== p.party_id) return;
    var main = l.type === 'payment';
    if ((dir === 'main' && !main) || (dir === 'refund' && main)) return;
    var note = cleanPayNote_(l.note), cod = cust && /^COD /.test(note);
    if (src === 'cod' && !cod) return;
    if (src === 'counter' && cod) return;
    var t = txns[l.ref_id] || {}, party = parties[l[key]] || {}, amt = round_(cust ? (main ? num_(l.credit) : num_(l.debit)) : (main ? num_(l.debit) : num_(l.credit)));
    add({ id: l.id, kind: 'ledger', date: String(l.date).slice(0, 10), ref_no: l.ref_no, party_id: l[key], party: party.name || '(deleted)', phone: parseList_(party.phones)[0] || '',
      account_id: t.account_id || '', account: (accs[t.account_id] || {}).name || '', by: t.user || '', note: note,
      source: cod ? 'Courier COD' : cust ? 'Counter' : 'Due payment', type: main ? (cust ? 'Collection' : 'Payment') : (cust ? 'Advance refund' : 'Refund received'),
      amount: main ? amt : 0, refund: main ? 0 : amt, net: main ? amt : -amt });
  });
  if (!cust && src !== 'due' && dir !== 'refund') {
    var purs = indexBy_(all_('Purchases'));
    onPurchase.forEach(function (t) {
      var pu = purs[t.ref_id]; if (!pu || pu.status !== 'active' || !inRange_(t.date, from, to)) return;
      if (!branchSees_('Purchases', pu.id)) return;
      if (p.party_id && pu.supplier_id !== p.party_id) return;
      var party = parties[pu.supplier_id] || {}, amt = round_(num_(t.amount));
      add({ id: t.id, kind: 'purchase', doc_id: pu.id, date: String(t.date).slice(0, 10), ref_no: pu.invoice_no, party_id: pu.supplier_id, party: party.name || pu.supplier_name || '', phone: parseList_(party.phones)[0] || '',
        account_id: t.account_id, account: (accs[t.account_id] || {}).name || '', by: t.user || '', note: 'Paid with purchase ' + pu.invoice_no, source: 'With purchase', type: 'Payment', amount: amt, refund: 0, net: amt });
    });
  }
  return rows.sort(function (a, b) { return a.date.localeCompare(b.date) || String(a.ref_no).localeCompare(String(b.ref_no), undefined, { numeric: true }); });
}
function partyMoneyReport_(kind, p, user, period) {
  var cust = kind === 'customer', rows = partyMoneyRows_(kind, p, user), g = p.group || 'list';
  var who = cust ? 'Customer' : 'Supplier', main = cust ? 'Collected' : 'Paid', back = cust ? 'Refunded' : 'Refund received';
  var kpi = { amount: round_(sum_(rows, function (r) { return r.amount; })), refund: round_(sum_(rows, function (r) { return r.refund; })), count: rows.length,
    parties: Object.keys(indexBy_(rows, 'party_id')).length };
  kpi.net = round_(kpi.amount - kpi.refund);
  var byParty = {}; rows.forEach(function (r) { var x = byParty[r.party_id] = byParty[r.party_id] || { name: r.party, amount: 0 }; x.amount = round_(x.amount + r.net); });
  var top = Object.keys(byParty).map(function (k) { return byParty[k]; }).sort(function (a, b) { return b.amount - a.amount; })[0];
  kpi.top = top ? top.name : ''; kpi.top_amount = top ? top.amount : 0;
  var title = (cust ? 'Due Collection Report' : 'Supplier Payment Report') + period, extra = { party_money: kpi };
  if (g === 'list') return finishReport_(title, [col_('date', 'Date', 'date'), col_('ref_no', cust ? 'Receipt' : 'Receipt / invoice'), col_('party', who), col_('phone', 'Phone'), col_('type', 'Type'),
    col_('source', 'Source'), col_('account', 'Account'), col_('by', cust ? 'Collected by' : 'Paid by'), col_('note', 'Note'), col_('amount', main, 'money', true), col_('refund', back, 'money', true), col_('net', 'Net', 'money', true)], rows, extra);
  var label = { daily: 'Date', monthly: 'Month', party: who, account: 'Account', staff: cust ? 'Collected by' : 'Paid by' }[g] || 'Group';
  var keyOf = function (r) { return g === 'daily' ? r.date : g === 'monthly' ? r.date.slice(0, 7) : g === 'party' ? r.party_id : g === 'account' ? r.account || '—' : r.by || '—'; };
  var groups = {};
  rows.forEach(function (r) {
    var k = keyOf(r), x = groups[k] = groups[k] || { group: g === 'party' ? r.party : k, phone: g === 'party' ? r.phone : '', count: 0, amount: 0, refund: 0, net: 0, last: '' };
    x.count++; x.amount = round_(x.amount + r.amount); x.refund = round_(x.refund + r.refund); x.net = round_(x.net + r.net); if (r.date > x.last) x.last = r.date;
  });
  var out = Object.keys(groups).map(function (k) { return groups[k]; });
  out.sort(g === 'daily' || g === 'monthly' ? function (a, b) { return a.group.localeCompare(b.group); } : function (a, b) { return b.net - a.net; });
  var cols = [col_('group', label)];
  if (g === 'party') cols.push(col_('phone', 'Phone'));
  cols.push(col_('count', 'Entries', 'num', true), col_('amount', main, 'money', true), col_('refund', back, 'money', true), col_('net', 'Net', 'money', true));
  if (g !== 'daily') cols.push(col_('last', 'Last', 'date'));
  return finishReport_(title, cols, out, extra);
}
/** Open dues with their age (today). Invoice rows, plus one "No invoice" row per party for an opening balance or
 *  other debt not tied to an invoice (shown only to users who see the whole shop). */
function agingRows_(kind, p, user) {
  var cust = kind === 'customer', today = today_(), docs = all_(cust ? 'Sales' : 'Purchases'), dues = cust ? saleOpenDues_() : purchaseOpenDues_();
  var parties = indexBy_(all_(cust ? 'Customers' : 'Suppliers')), bal = cust ? customerBalances_() : supplierBalances_(), key = cust ? 'customer_id' : 'supplier_id';
  var whole = !(_reqUser && branchFixed_(_reqUser)) && (!cust || can_(user, 'sales.all')), rows = [], invoiceDue = {};
  docs.forEach(function (d) {
    if (d.status !== 'active' || !d[key]) return;
    var due = round_(dues[d.id] || 0); if (due <= 0.004) return;
    invoiceDue[d[key]] = round_((invoiceDue[d[key]] || 0) + due);
    if (p.party_id && d[key] !== p.party_id) return;
    if (!branchSees_(cust ? 'Sales' : 'Purchases', d.id)) return;
    if (cust && !can_(user, 'sales.all') && d.user_id !== user.id) return;
    var date = String(d.date).slice(0, 10), days = Math.max(daysBetween_(date, today), 0), party = parties[d[key]] || {}, b = agingBucket_(days);
    var promise = cust && d.next_payment_date ? String(d.next_payment_date).slice(0, 10) : '';
    rows.push({ id: d.id, doc: cust ? 'sale' : 'purchase', party_id: d[key], party: party.name || d.customer_name || d.supplier_name || '', phone: parseList_(party.phones)[0] || '',
      invoice_no: d.invoice_no, supplier_invoice: d.supplier_invoice || '', date: date, days: days, bucket: b, bucket_label: agingLabel_(b), total: round_(num_(d.total)), due: due,
      promise: promise, overdue: promise && promise < today ? daysBetween_(promise, today) : '' });
  });
  if (whole) Object.keys(bal).forEach(function (id) {
    if (p.party_id && id !== p.party_id) return;
    var other = round_(num_(bal[id]) - (invoiceDue[id] || 0)), party = parties[id] || {};
    if (other <= 0.004 || !party.id) return;
    rows.push({ id: 'other-' + id, doc: '', party_id: id, party: party.name, phone: parseList_(party.phones)[0] || '', invoice_no: 'Opening balance / other', supplier_invoice: '',
      date: String(party.created_at || '').slice(0, 10), days: '', bucket: 'none', bucket_label: 'No invoice', total: 0, due: other, promise: '', overdue: '' });
  });
  var minDays = { b60: 31, b90: 61, b180: 91, bmax: 181 }[p.bucket];
  if (minDays) rows = rows.filter(function (r) { return r.days !== '' && r.days >= minDays; });
  return rows.sort(function (a, b) { return (b.days === '' ? -1 : b.days) - (a.days === '' ? -1 : a.days) || b.due - a.due; });
}
function agingReport_(kind, p, user) {
  var cust = kind === 'customer', rows = agingRows_(kind, p, user), who = cust ? 'Customer' : 'Supplier';
  var sums = { total: 0, count: 0, none: 0 }; AGING_BUCKETS.forEach(function (b) { sums[b[0]] = 0; });
  rows.forEach(function (r) { sums[r.bucket] = round_((sums[r.bucket] || 0) + r.due); sums.total = round_(sums.total + r.due); if (r.doc) sums.count++; });
  sums.parties = Object.keys(indexBy_(rows, 'party_id')).length;
  sums.oldest = rows.reduce(function (m, r) { return r.days !== '' && r.days > m ? r.days : m; }, 0);
  var extra = { aging: sums, aging_buckets: AGING_BUCKETS.map(function (b) { return { key: b[0], label: b[1] }; }) };
  var title = (cust ? 'Customer' : 'Supplier') + ' Aging Report — dues by age on ' + today_();
  if ((p.group || 'invoice') === 'invoice') {
    var cols = [col_('party', who), col_('phone', 'Phone'), col_('invoice_no', 'Invoice')];
    if (!cust) cols.push(col_('supplier_invoice', 'Supplier invoice'));
    cols.push(col_('date', 'Invoice date', 'date'), col_('days', 'Age (days)', 'num'), col_('bucket_label', 'Age group'), col_('total', 'Invoice total', 'money', true), col_('due', 'Due now', 'money', true));
    if (cust) cols.push(col_('promise', 'Promised by', 'date'), col_('overdue', 'Days past promise', 'num'));
    return finishReport_(title, cols, rows, extra);
  }
  var g = {};
  rows.forEach(function (r) {
    var x = g[r.party_id] = g[r.party_id] || { party_id: r.party_id, party: r.party, phone: r.phone, invoices: 0, none: 0, total: 0, oldest: 0 };
    AGING_BUCKETS.forEach(function (b) { if (x[b[0]] === undefined) x[b[0]] = 0; });
    x[r.bucket] = round_((x[r.bucket] || 0) + r.due); x.total = round_(x.total + r.due); if (r.doc) x.invoices++;
    if (r.days !== '' && r.days > x.oldest) x.oldest = r.days;
  });
  var out = Object.keys(g).map(function (k) { return g[k]; }).sort(function (a, b) { return b.total - a.total; });
  var pc = [col_('party', who), col_('phone', 'Phone'), col_('invoices', 'Open invoices', 'num', true)];
  AGING_BUCKETS.forEach(function (b) { pc.push(col_(b[0], b[1], 'money', true)); });
  pc.push(col_('none', 'No invoice', 'money', true), col_('total', 'Total due', 'money', true), col_('oldest', 'Oldest (days)', 'num'));
  return finishReport_(title.replace('dues by age', 'by ' + who.toLowerCase()), pc, out, extra);
}
/** What one customer bought (or one supplier sold us) in the period, product by product, net of returns. */
function partyItemsReport_(kind, p, user, period) {
  var cust = kind === 'customer', key = cust ? 'customer_id' : 'supplier_id', from = p.from || '', to = p.to || '';
  var docs = {}, rets = {}, g = {}, prods = indexBy_(all_('Products'));
  all_(cust ? 'Sales' : 'Purchases').forEach(function (d) {
    if (d.status !== 'active' || (p.party_id && d[key] !== p.party_id) || !inRange_(d.date, from, to)) return;
    if (!branchSees_(cust ? 'Sales' : 'Purchases', d.id) || (cust && !can_(user, 'sales.all') && d.user_id !== user.id)) return;
    docs[d.id] = d;
  });
  var original = indexBy_(all_(cust ? 'Sales' : 'Purchases'));
  all_(cust ? 'SalesReturns' : 'PurchaseReturns').forEach(function (r) {
    if (r.status !== 'active' || (p.party_id && r[key] !== p.party_id) || !inRange_(r.date, from, to)) return;
    var parent = original[cust ? r.sale_id : r.purchase_id];
    if (!parent || !branchSees_(cust ? 'SalesReturns' : 'PurchaseReturns', r.id) ||
        !branchSees_(cust ? 'Sales' : 'Purchases', parent.id) ||
        (cust && !can_(user, 'sales.all') && parent.user_id !== user.id)) return;
    rets[r.id] = r;
  });
  var row = function (pid, name, unit) { return g[pid] = g[pid] || { product_id: pid, product: (prods[pid] || {}).name || name, unit: unit || (prods[pid] || {}).unit || 'pcs', qty: 0, amount: 0, ret_qty: 0, ret_amount: 0, net_qty: 0, net_amount: 0, times: 0, last: '' }; };
  var lines = {};
  all_(cust ? 'SaleItems' : 'PurchaseItems').forEach(function (i) { var id = cust ? i.sale_id : i.purchase_id; if (docs[id]) (lines[id] = lines[id] || []).push(i); });
  Object.keys(lines).forEach(function (id) {
    var d = docs[id], dd = String(d.date).slice(0, 10);
    lines[id].forEach(function (i) {
      // A sale line counts at what the customer paid for it (the invoice discount spread over the lines).
      var x = row(i.product_id, i.name, i.unit), amt = invoiceLineNet_(i, lines[id], d);
      x.qty = round_(x.qty + num_(i.qty), 4); x.amount = round_(x.amount + amt); x.times++; if (dd > x.last) x.last = dd;
    });
  });
  all_(cust ? 'SalesReturnItems' : 'PurchaseReturnItems').forEach(function (i) {
    if (!rets[i.return_id]) return;
    var x = row(i.product_id, i.name, i.unit); x.ret_qty = round_(x.ret_qty + num_(i.qty), 4); x.ret_amount = round_(x.ret_amount + num_(i.total));
  });
  var out = Object.keys(g).map(function (k) { var x = g[k]; x.net_qty = round_(x.qty - x.ret_qty, 4); x.net_amount = round_(x.amount - x.ret_amount); return x; })
    .sort(function (a, b) { return b.net_amount - a.net_amount || a.product.localeCompare(b.product); });
  return finishReport_((cust ? 'Products bought' : 'Products supplied') + period, [col_('product', 'Product'), col_('unit', 'Unit'), col_('times', 'Invoices', 'num'),
    col_('qty', cust ? 'Qty bought' : 'Qty supplied', 'num'), col_('amount', 'Amount', 'money', true), col_('ret_qty', 'Qty returned', 'num'), col_('ret_amount', 'Returned', 'money', true),
    col_('net_qty', 'Net qty', 'num'), col_('net_amount', 'Net amount', 'money', true), col_('last', 'Last', 'date')], out);
}
/** The small card shown when hovering a chosen customer (POS) or supplier (Purchase): since when, how many
 *  invoices, what they bought or sold us (net of returns), how much of it is paid, and the due or advance. */
function partyCard_(p, user) {
  var cust = p.kind !== 'supplier';
  if (cust && !can_(user, 'pos') && !can_(user, 'customers')) fail_('Permission denied: ' + PERMS.customers);
  if (!cust && !can_(user, 'purchase') && !can_(user, 'suppliers')) fail_('Permission denied: ' + PERMS.suppliers);
  var party = all_(cust ? 'Customers' : 'Suppliers').filter(function (x) { return x.id === p.id; })[0];
  if (!party) fail_(cust ? 'Customer not found' : 'Supplier not found');
  var key = cust ? 'customer_id' : 'supplier_id', invoices = 0, total = 0, returns = 0, last = '', first = '';
  all_(cust ? 'Sales' : 'Purchases').forEach(function (d) {
    if (d.status !== 'active' || d[key] !== party.id) return;
    invoices++; total = round_(total + num_(d.total)); var dd = String(d.date).slice(0, 10);
    if (dd > last) last = dd; if (!first || dd < first) first = dd;
  });
  all_(cust ? 'SalesReturns' : 'PurchaseReturns').forEach(function (r) { if (r.status === 'active' && r[key] === party.id) returns = round_(returns + num_(r.total)); });
  var balance = round_(num_((cust ? customerBalances_() : supplierBalances_())[party.id])), net = round_(Math.max(total - returns, 0));
  var due = Math.max(balance, 0), paid = round_(Math.max(net - due, 0));
  var since = String(party.created_at || '').slice(0, 10); if (!isDate_(since) || (first && first < since)) since = first || since;
  return { kind: cust ? 'customer' : 'supplier', id: party.id, name: party.name, phone: parseList_(party.phones)[0] || '', since: isDate_(since) ? since : '',
    invoices: invoices, total: total, returns: returns, net: net, paid: paid, paid_pct: net > 0 ? Math.min(100, Math.round(paid / net * 100)) : (due > 0 ? 0 : 100),
    balance: balance, due: due, advance: round_(Math.max(-balance, 0)), last: last };
}

/* ---- Staff report (Reports hub): a leaderboard of everyone who sold in the period, or everything about one
 * person — invoices, sales after returns, profit (cost permission), discounts, dues given, money collected,
 * products, customers, payment methods and day-by-day. Returns count against the seller of the invoice, on
 * the day of the return. Without "View sales made by other staff" a user sees only themselves. */
/* ---- Staff commission (Reports → Staff commission). Rules live in Settings 'commission_rules' (hidden from settingsGet_):
   a default % on each line's selling value (after the invoice discount) or on its profit, a % per product group,
   a monthly sales target per person and a bonus when the target is met. Returns take commission back in the month
   of the return, from the seller of the invoice — the same way as the Staff leaderboard. */
function commissionRules_() {
  var raw = settingsMap_().commission_rules, r = {};
  try { r = JSON.parse(raw || '{}') || {}; } catch (e) { r = {}; }
  var rate = function (v) { var n = num_(v); return n > 0 && n <= 100 ? round_(n, 2) : 0; };
  var groups = {}, targets = {};
  Object.keys(r.groups || {}).forEach(function (k) { var n = num_(r.groups[k]); if (String(r.groups[k]) !== '' && n >= 0 && n <= 100) groups[k] = round_(n, 2); });
  Object.keys(r.targets || {}).forEach(function (k) { var n = num_(r.targets[k]); if (n > 0) targets[k] = round_(n); });
  return { basis: r.basis === 'profit' ? 'profit' : 'sales', rate: rate(r.rate), groups: groups, targets: targets, bonus: num_(r.bonus) > 0 ? round_(num_(r.bonus)) : 0 };
}
function commissionGet_(p, user) {
  if (user.role !== 'admin') fail_('Only an admin can see the commission settings');
  return { rules: commissionRules_(), users: all_('Users').filter(function (u) { return u.active !== false && String(u.active) !== 'false'; }).map(function (u) { return { id: u.id, name: u.name, role: u.role }; }) };
}
function commissionSave_(p, user) {
  if (user.role !== 'admin') fail_('Only an admin can change the commission settings');
  var r = p.rules || {}, pct = function (v, what) {
    if (v === '' || v === null || v === undefined) return null;
    var n = Number(v); if (!(n >= 0 && n <= 100)) fail_(what + ': enter a percent between 0 and 100'); return round_(n, 2);
  };
  var cats = indexBy_(all_('Categories')), users = indexBy_(all_('Users')), groups = {}, targets = {};
  Object.keys(r.groups || {}).forEach(function (k) {
    var c = cats[k]; if (!c || c.parent_id) fail_('Commission: choose a product group');
    var v = pct(r.groups[k], 'Commission for ' + c.name); if (v !== null) groups[k] = v;
  });
  Object.keys(r.targets || {}).forEach(function (k) {
    var u = users[k]; if (!u) fail_('Commission: unknown staff');
    var v = r.targets[k]; if (v === '' || v === null || v === undefined) return;
    var n = Number(v); if (!(n >= 0) || n > 1e12) fail_('Target for ' + u.name + ': enter an amount'); if (n > 0) targets[k] = round_(n);
  });
  var bonus = Number(r.bonus || 0); if (!(bonus >= 0) || bonus > 1e12) fail_('Target bonus: enter an amount');
  var out = { basis: r.basis === 'profit' ? 'profit' : 'sales', rate: pct(r.rate, 'Default commission') || 0, groups: groups, targets: targets, bonus: round_(bonus) };
  setSetting_('commission_rules', JSON.stringify(out));
  audit_(user, 'commission_save', { basis: out.basis, rate: out.rate, groups: Object.keys(groups).length, targets: Object.keys(targets).length, bonus: out.bonus });
  return commissionRules_();
}
function commissionReport_(p, user) {
  var month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(p.month || '')) ? String(p.month) : today_().slice(0, 7);
  var y = Number(month.slice(0, 4)), mo = Number(month.slice(5, 7)), last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  var from = month + '-01', to = month + '-' + (last < 10 ? '0' : '') + last;
  var rules = commissionRules_(), cost = can_(user, 'cost'), all = can_(user, 'sales.all');
  var mine = function (id) { return all || id === user.id; };
  var users = indexBy_(all_('Users')), prods = indexBy_(all_('Products'));
  var rateOf = function (pid) { var pr = prods[pid], g = pr && pr.category_id; return g && rules.groups[g] !== undefined ? rules.groups[g] : rules.rate; };
  var isDelivery = function (name) { return nameKey_(name) === nameKey_(DELIVERY_PRODUCT); };
  var g = {}, row = function (id, name) {
    return g[id] = g[id] || { staff_id: id, staff: name || (users[id] || {}).name || 'Unknown', role: (users[id] || {}).role || '', invoices: 0, sales: 0, returns: 0, net: 0, base: 0, commission: 0,
      target: rules.targets[id] || 0, achieved: 0, bonus: 0, payable: 0 };
  };
  var sales = {}, inMonth = {};
  all_('Sales').forEach(function (s) {
    if (!branchSees_('Sales', s.id)) return; sales[s.id] = s;
    if (s.status === 'active' && inRange_(s.date, from, to) && mine(s.user_id)) { inMonth[s.id] = s; var r = row(s.user_id, s.user_name); r.invoices++; r.sales = round_(r.sales + num_(s.total)); }
  });
  // Each line's share of the invoice total (the invoice discount is spread over the lines by value).
  var lines = {}; all_('SaleItems').forEach(function (i) { if (inMonth[i.sale_id]) (lines[i.sale_id] = lines[i.sale_id] || []).push(i); });
  var add = function (r, list, total, sign) {
    var sumLines = sum_(list, function (i) { return num_(i.total); }), scale = sumLines > 0 ? num_(total) / sumLines : 0;
    list.forEach(function (i) {
      if (isDelivery(i.name)) return;
      var value = num_(i.total) * scale, base = rules.basis === 'profit' ? value - num_(i.cost) : value;
      r.base = round_(r.base + sign * base);
      r.commission = round_(r.commission + sign * base * rateOf(i.product_id) / 100);
    });
  };
  Object.keys(inMonth).forEach(function (id) { var s = inMonth[id]; add(g[s.user_id], lines[id] || [], s.total, 1); });
  var rets = {}; all_('SalesReturns').forEach(function (rt) {
    var s = sales[rt.sale_id]; if (rt.status !== 'active' || !s || !inRange_(rt.date, from, to) || !mine(s.user_id)) return; rets[rt.id] = rt;
    var r = row(s.user_id, s.user_name); r.returns = round_(r.returns + num_(rt.total));
  });
  var rlines = {}; all_('SalesReturnItems').forEach(function (i) { if (rets[i.return_id]) (rlines[i.return_id] = rlines[i.return_id] || []).push(i); });
  Object.keys(rets).forEach(function (id) { var rt = rets[id]; add(g[sales[rt.sale_id].user_id], rlines[id] || [], rt.total, -1); });
  if (!all && !g[user.id]) row(user.id, user.name);
  var rows = Object.keys(g).map(function (k) {
    var r = g[k]; r.net = round_(r.sales - r.returns);
    r.commission = round_(Math.max(r.commission, 0));
    r.achieved = r.target > 0 ? round_(r.net / r.target * 100, 1) : 0;
    r.bonus = r.target > 0 && r.net >= r.target ? rules.bonus : 0;
    r.payable = round_(r.commission + r.bonus);
    if (rules.basis === 'profit' && !cost) delete r.base;
    return r;
  }).sort(function (a, b) { return b.payable - a.payable || b.net - a.net; });
  var cols = [col_('staff', 'Staff'), col_('role', 'Role'), col_('invoices', 'Invoices', 'num', true), col_('sales', 'Sales', 'money', true), col_('returns', 'Returns', 'money', true), col_('net', 'Net sales', 'money', true)];
  if (rules.basis === 'profit' && cost) cols.push(col_('base', 'Profit (commission base)', 'money', true));
  cols.push(col_('commission', 'Commission', 'money', true), col_('target', 'Target', 'money', true), col_('achieved', 'Achieved %', 'num'), col_('bonus', 'Target bonus', 'money', true), col_('payable', 'Total payable', 'money', true));
  var MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return finishReport_('Staff Commission — ' + MON[mo - 1] + ' ' + y, cols, rows, { commission: { month: month, basis: rules.basis, rate: rules.rate, groups: Object.keys(rules.groups).length, bonus: rules.bonus, set: rules.rate > 0 || Object.keys(rules.groups).length > 0 } });
}
/* ---- Staff & Salary: attendance, advances, the monthly salary sheet and payslips ----
 * Kept in Settings (so backups carry it): hr_cfg (rules, joining/leaving dates), hr_att_<YYYY-MM> (marks and holidays),
 * hr_adj_<YYYY-MM> (bonus, other cuts, a changed absent cut) and hr_pay ({ expense id: what that payment was }).
 * The monthly salary is the person's Salary line in Expenses → Monthly expenses. Every payment is an ordinary Salary
 * expense for that person, so Expenses, accounts and profit stay right; salary and advances count against the Monthly
 * expenses limit of the month they are for, commission and bonus do not. A day without a mark counts as present. */
var HR_MARKS = ['A', 'L', 'H'], HR_KINDS = ['salary', 'advance', 'commission'];
var HR_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function hrMonth_(v) { v = String(v || ''); return /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : today_().slice(0, 7); }
function hrMonthName_(m) { return HR_MONTHS[Number(m.slice(5, 7)) - 1] + ' ' + m.slice(0, 4); }
function hrCfg_() {
  var c = jsonSetting_('hr_cfg', {});
  var off = Array.isArray(c.off) ? c.off.map(Number).filter(function (n, i, a) { return n >= 0 && n <= 6 && n === Math.round(n) && a.indexOf(n) === i; }) : [5];
  return { off: off, cut_absent: c.cut_absent !== false, cut_half: c.cut_half !== false, leave_paid: c.leave_paid !== false,
    staff: c.staff && typeof c.staff === 'object' && !Array.isArray(c.staff) ? c.staff : {} };
}
function hrAtt_(month) {
  var a = jsonSetting_('hr_att_' + month, {});
  return { marks: a.marks && typeof a.marks === 'object' ? a.marks : {}, hol: a.hol && typeof a.hol === 'object' ? a.hol : {} };
}
function hrAdj_(month) { return jsonSetting_('hr_adj_' + month, {}); }
function hrPays_() { return jsonSetting_('hr_pay', {}); }
/** The month a salary expense is for: set by the salary sheet, or the month Monthly expenses recorded it for, or its date. */
function hrSalaryMonth_(e, pays) {
  var x = (pays || hrPays_())[e.id]; if (x && x.month) return x.month;
  var found = '';
  recurringTemplates_().forEach(function (t) { var d = recurringDone_(t); Object.keys(d).forEach(function (m) { if (d[m] === e.id) found = m; }); });
  return found || String(e.date).slice(0, 7);
}
function hrSalaryLines_() {
  var out = {};
  recurringTemplates_().forEach(function (t) { if (t.staff_id && t.active !== false && isSalaryCat_(t.category)) out[t.staff_id] = t; });
  return out;
}
function hrSalaryCategory_() {
  var cats = []; try { cats = JSON.parse(getSetting_('expense_categories', '[]')); } catch (e) {}
  return (Array.isArray(cats) ? cats : []).filter(isSalaryCat_)[0] || '';
}
function hrDays_(month, cfg, att) {
  var y = Number(month.slice(0, 4)), mo = Number(month.slice(5, 7)), n = new Date(Date.UTC(y, mo, 0)).getUTCDate(), out = [];
  for (var d = 1; d <= n; d++) {
    var wd = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
    out.push({ d: d, date: month + '-' + (d < 10 ? '0' : '') + d, wd: wd, off: cfg.off.indexOf(wd) >= 0, hol: att.hol[d] ? String(att.hol[d]) : '' });
  }
  return out;
}
/** Who is on the sheet: active staff (not the owner account), anyone with a salary line, anyone paid for the month. */
function hrStaff_(month, lines, pays) {
  var paid = {}; Object.keys(pays).forEach(function (id) { if (pays[id].month === month) paid[pays[id].uid] = 1; });
  return all_('Users').filter(function (u) { return (u.active && String(u.username).toLowerCase() !== OWNER_USERNAME) || lines[u.id] || paid[u.id]; })
    .sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
}
var HR_SYSTEM_USER = { id: '__salary', name: 'Salary sheet', role: 'admin' };
/** The salary sheet of one month: one row per person, worked out from attendance, the rules and the payments. */
function hrSheet_(month) {
  var cfg = hrCfg_(), att = hrAtt_(month), adj = hrAdj_(month), days = hrDays_(month, cfg, att), pays = hrPays_(), lines = hrSalaryLines_();
  var staffMap = expenseStaffMap_(), exps = all_('Expenses').filter(function (e) { return e.status === 'active' && isSalaryCat_(e.category); });
  // Commission of the whole shop, every branch: a manager fixed to one branch still sees what each person earned.
  var com = {}, who = _reqUser; _reqUser = null;
  try { (commissionReport_({ month: month }, HR_SYSTEM_USER).rows || []).forEach(function (r) { com[r.staff_id] = num_(r.payable); }); } catch (err) {} finally { _reqUser = who; }
  var work = days.filter(function (x) { return !x.off && !x.hol; }), W = work.length, today = today_();
  var rows = hrStaff_(month, lines, pays).map(function (u) {
    var sc = cfg.staff[u.id] || {}, joined = sc.joined || '', left = sc.left || '', line = lines[u.id] || null, mk = att.marks[u.id] || {};
    var mine = work.filter(function (x) { return (!joined || x.date >= joined) && (!left || x.date <= left); }), E = mine.length, A = 0, H = 0, L = 0;
    mine.forEach(function (x) { var m = mk[x.d]; if (m === 'A') A++; else if (m === 'H') H++; else if (m === 'L') L++; });
    var base = line ? num_(line.amount) : 0, perDay = W ? base / W : 0, baseEff = W ? Math.round(base * E / W) : 0; // whole taka
    var cutDays = cfg.cut_absent ? A + (cfg.cut_half ? H * 0.5 : 0) + (cfg.leave_paid ? 0 : L) : 0, autoCut = Math.round(perDay * cutDays);
    var a = adj[u.id] || {}, manual = a.cut !== undefined && a.cut !== null && a.cut !== '', cut = manual ? round_(a.cut) : autoCut;
    var advance = 0, paid = 0, comPaid = 0, free = 0, payments = [];
    exps.forEach(function (e) {
      var x = pays[e.id], sid = staffMap[e.id] || (x && x.uid) || ''; if (sid !== u.id || hrSalaryMonth_(e, pays) !== month) return;
      var kind = x ? x.kind : 'salary', amt = num_(e.amount);
      if (kind === 'advance') advance += amt; else if (kind === 'commission') comPaid += amt; else { paid += amt; free += x ? num_(x.free) : 0; }
      payments.push({ id: e.id, kind: kind, date: e.date, amount: amt, slip: x ? x.slip : '', note: e.note });
    });
    var bonus = round_(a.bonus), other = round_(a.other), net = round_(baseEff - cut - advance - other + bonus), commission = round_(com[u.id] || 0);
    var worked = round_(E - A - H * 0.5 - (cfg.leave_paid ? 0 : L), 1);
    return { id: u.id, name: u.name, role: u.role, active: !!u.active, joined: joined, left: left, line: line ? { id: line.id, name: line.name, category: line.category, amount: num_(line.amount) } : null,
      salary: base, salary_for_days: baseEff, working_days: W, my_days: E, worked: worked, absent: A, half: H, leave: L,
      cut: cut, cut_auto: autoCut, cut_changed: manual, advance: round_(advance), other: other, other_note: String(a.other_note || ''), bonus: bonus, bonus_left: round_(Math.max(bonus - free, 0)),
      net: net, paid: round_(paid), due: round_(net - paid), commission: commission, commission_paid: round_(comPaid), commission_due: round_(commission - comPaid),
      payments: payments.sort(function (x, y) { return String(x.date).localeCompare(String(y.date)); }), future: month > today.slice(0, 7) };
  });
  return { month: month, cfg: cfg, att: att, days: days, working_days: W, rows: rows };
}
function hrMonthView_(p) {
  var month = hrMonth_(p.month), s = hrSheet_(month), r = s.rows;
  var t = function (k) { return round_(sum_(r, function (x) { return num_(x[k]); })); };
  return { month: month, month_name: hrMonthName_(month), today: today_(), cfg: s.cfg, days: s.days, marks: s.att.marks, holidays: s.att.hol, working_days: s.working_days, rows: r,
    totals: { salary: t('salary'), cut: t('cut'), advance: t('advance'), other: t('other'), bonus: t('bonus'), net: t('net'), paid: t('paid'),
      due: round_(sum_(r, function (x) { return Math.max(num_(x.due), 0); })), commission: t('commission'), commission_due: round_(sum_(r, function (x) { return Math.max(num_(x.commission_due), 0); })) },
    accounts: all_('Accounts').filter(function (a) { return a.active; }).map(function (a) { return { id: a.id, name: a.name, type: a.type }; }),
    salary_category: hrSalaryCategory_() };
}
function hrDay_(month, d) { d = Math.round(Number(d)); var n = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate(); if (!(d >= 1 && d <= n)) fail_('That day is not in ' + hrMonthName_(month)); return d; }
/** Attendance marks and holidays. A blank mark (or P) means present. */
function hrAttSave_(p, user) {
  var month = hrMonth_(p.month), att = hrAtt_(month), users = indexBy_(all_('Users')), changed = 0;
  var marks = p.marks && typeof p.marks === 'object' ? p.marks : {};
  Object.keys(marks).forEach(function (uid) {
    if (!users[uid]) fail_('Staff member not found');
    var days = marks[uid] && typeof marks[uid] === 'object' ? marks[uid] : {};
    Object.keys(days).forEach(function (d) {
      var day = hrDay_(month, d), m = String(days[d] || '').toUpperCase();
      if (m && m !== 'P' && HR_MARKS.indexOf(m) < 0) fail_('Use P, A, L or H');
      var cur = att.marks[uid] = att.marks[uid] || {};
      if (m && m !== 'P') cur[day] = m; else delete cur[day];
      if (!Object.keys(cur).length) delete att.marks[uid];
      changed++;
    });
  });
  var hol = p.holidays && typeof p.holidays === 'object' ? p.holidays : {};
  Object.keys(hol).forEach(function (d) {
    var day = hrDay_(month, d), name = String(hol[d] || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (hol[d] === null || hol[d] === false || hol[d] === '') delete att.hol[day]; else att.hol[day] = name || 'Holiday';
    changed++;
  });
  if (!changed) fail_('Nothing to save');
  setSetting_('hr_att_' + month, JSON.stringify(att));
  audit_(user, 'attendance_save', { month: month, changes: changed });
  return hrMonthView_({ month: month });
}
/** Marks the past working days that have no mark yet: P when the person signed in or worked in Karvio that day, A when not. */
function hrAttFill_(p, user) {
  var month = hrMonth_(p.month), cfg = hrCfg_(), att = hrAtt_(month), today = today_(), byName = {}, byUsername = {}, seen = {};
  var staff = hrStaff_(month, hrSalaryLines_(), hrPays_()).filter(function (u) { return u.active; });
  staff.forEach(function (u) { byName[u.name] = u.id; byUsername[String(u.username).toLowerCase()] = u.id; seen[u.id] = {}; });
  var note = function (uid, ts) { var d = String(ts || '').slice(0, 10); if (uid && seen[uid] && d.slice(0, 7) === month) seen[uid][Number(d.slice(8, 10))] = 1; };
  var log = propJson_('karvio_login_log', []); (Array.isArray(log) ? log : []).forEach(function (x) { if (x && x.result === 'ok') note(byUsername[String(x.user || '').toLowerCase()], x.ts); });
  all_('AuditLog').forEach(function (x) { note(byName[x.user], x.ts); });
  all_('Sales').forEach(function (x) { note(x.user_id, x.created_at || x.date); });
  var days = hrDays_(month, cfg, att), present = 0, absent = 0;
  staff.forEach(function (u) {
    var sc = cfg.staff[u.id] || {}, cur = att.marks[u.id] || {};
    days.forEach(function (x) {
      if (x.off || x.hol || x.date > today || cur[x.d] || (sc.joined && x.date < sc.joined) || (sc.left && x.date > sc.left)) return;
      if (seen[u.id][x.d]) present++; else { cur[x.d] = 'A'; absent++; }
    });
    if (Object.keys(cur).length) att.marks[u.id] = cur;
  });
  setSetting_('hr_att_' + month, JSON.stringify(att));
  audit_(user, 'attendance_fill', { month: month, present: present, absent: absent });
  var out = hrMonthView_({ month: month }); out.filled = { present: present, absent: absent }; return out;
}
function hrSetupSave_(p, user) {
  var cfg = hrCfg_(), users = indexBy_(all_('Users'));
  if (p.off !== undefined) {
    if (!Array.isArray(p.off) || p.off.length > 3) fail_('Choose up to 3 weekly holidays');
    cfg.off = p.off.map(Number).filter(function (n, i, a) { if (!(n >= 0 && n <= 6 && n === Math.round(n))) fail_('Choose a day of the week'); return a.indexOf(n) === i; });
  }
  ['cut_absent', 'cut_half', 'leave_paid'].forEach(function (k) { if (p[k] !== undefined) cfg[k] = !!p[k]; });
  if (p.staff && typeof p.staff === 'object') Object.keys(p.staff).forEach(function (uid) {
    if (!users[uid]) fail_('Staff member not found');
    var x = p.staff[uid] || {}, joined = String(x.joined || '').slice(0, 10), left = String(x.left || '').slice(0, 10);
    if (joined && !isDate_(joined)) fail_(users[uid].name + ': the joining date is not a date');
    if (left && !isDate_(left)) fail_(users[uid].name + ': the leaving date is not a date');
    if (joined && left && left < joined) fail_(users[uid].name + ': the leaving date is before the joining date');
    if (joined || left) cfg.staff[uid] = { joined: joined, left: left }; else delete cfg.staff[uid];
  });
  setSetting_('hr_cfg', JSON.stringify(cfg));
  audit_(user, 'salary_setup', { off: cfg.off, cut_absent: cfg.cut_absent, cut_half: cfg.cut_half, leave_paid: cfg.leave_paid });
  return hrMonthView_({ month: p.month });
}
/** Bonus, other cuts (with a note) and a changed absent cut for one person in one month. cut: null = worked out again. */
function hrAdjust_(p, user) {
  var month = hrMonth_(p.month), uid = String(p.staff_id || ''), adj = hrAdj_(month);
  if (!all_('Users').some(function (u) { return u.id === uid; })) fail_('Staff member not found');
  var money = function (v, what) { var n = round_(v); if (!(n >= 0) || n > 10000000) fail_(what + ' must be 0 or more'); return n; };
  var a = { bonus: money(p.bonus, 'Bonus'), other: money(p.other, 'Other cut'), other_note: String(p.other_note || '').trim().slice(0, 120) };
  if (p.cut !== undefined && p.cut !== null && p.cut !== '') a.cut = money(p.cut, 'Absent cut');
  if (!a.bonus && !a.other && a.cut === undefined && !a.other_note) delete adj[uid]; else adj[uid] = a;
  setSetting_('hr_adj_' + month, JSON.stringify(adj));
  audit_(user, 'salary_adjust', { month: month, staff: uid, bonus: a.bonus, other: a.other, cut: a.cut === undefined ? 'auto' : a.cut });
  return hrMonthView_({ month: month });
}
/** Pays salary, an advance or commission for one person: a Salary expense from the chosen account, and a payslip. */
function hrPayOne_(month, kind, row, amount, p, user) {
  var amt = round_(amount); if (!(amt > 0)) fail_('Amount must be more than 0');
  if (kind === 'salary') {
    if (!row.line) fail_(row.name + ' has no salary yet. Add a Salary line for them in Expenses → Monthly expenses');
    if (amt > row.due + 0.005) fail_(row.name + ' is owed ' + Math.max(row.due, 0) + ' for ' + hrMonthName_(month));
  }
  // an advance comes out of that month's own salary: never more than what is still left to pay for the month
  if (kind === 'advance' && row.line && amt > row.due + 0.005) fail_('An advance can only come from ' + hrMonthName_(month) + "'s own salary. " + row.name + ' can get at most ' + round_(Math.max(row.due, 0)) + ' more this month');
  if (kind === 'commission' && amt > row.commission_due + 0.005) fail_(row.name + ' has ' + Math.max(row.commission_due, 0) + ' commission to pay for ' + hrMonthName_(month));
  var cat = row.line ? row.line.category : hrSalaryCategory_();
  if (!cat) fail_('Add a Salary category under Expenses → Categories first');
  var free = kind === 'commission' ? amt : kind === 'salary' ? Math.min(amt, row.bonus_left) : 0;
  if (kind !== 'commission') { // salary and advances stay within the Monthly expenses line of that month
    var l = expenseLimit_(cat, row.id, month + '-01');
    if (l.limit !== null && l.spent + amt - free > l.limit + 0.005) fail_('Salary of ' + row.name + ' for ' + hrMonthName_(month) + ' is limited to ' + l.limit + ' in Monthly expenses. Already ' + l.spent + ' is paid or given as advance');
  }
  var label = kind === 'advance' ? 'Advance' : kind === 'commission' ? 'Commission' : 'Salary';
  _mem.__recurringRecord = true; // the limit was checked above, for the month the money is for
  var e;
  try { e = expenseCreate_({ category: cat, staff_id: row.id, amount: amt, account_id: p.account_id, date: p.date || today_(),
    note: label + ' — ' + row.name + ' — ' + hrMonthName_(month) + (p.note ? ' — ' + String(p.note).slice(0, 150) : '') }, user); }
  finally { delete _mem.__recurringRecord; }
  var slip = kind === 'advance' ? nextNo_('seq_hr_adv', 'ADV-') : nextNo_('seq_hr_sal', 'SAL-');
  var pays = hrPays_();
  pays[e.id] = { kind: kind, month: month, uid: row.id, slip: slip, free: free, by: user.name,
    snap: { salary: row.salary, salary_for_days: row.salary_for_days, working_days: row.working_days, my_days: row.my_days, worked: row.worked, absent: row.absent, half: row.half, leave: row.leave,
      cut: row.cut, advance: row.advance, other: row.other, other_note: row.other_note, bonus: row.bonus, net: row.net, paid_before: row.paid, commission: row.commission, commission_paid_before: row.commission_paid } };
  setSetting_('hr_pay', JSON.stringify(pays));
  if (kind === 'salary' && row.line) { // Monthly expenses shows the month as done
    var list = recurringTemplates_(), t = list.filter(function (x) { return x.id === row.line.id; })[0];
    if (t) { var done = recurringDone_(t), cur = done[month], exps = indexBy_(all_('Expenses'));
      if (!(cur && exps[cur] && exps[cur].status === 'active')) { done[month] = e.id; t.done = done; setSetting_('recurring_expenses', JSON.stringify(list)); } }
  }
  audit_(user, 'salary_pay', { kind: kind, month: month, staff: row.name, amount: amt, slip: slip });
  return { expense_id: e.id, slip: slip };
}
function hrPay_(p, user) {
  var month = hrMonth_(p.month), kind = String(p.kind || ''); if (HR_KINDS.indexOf(kind) < 0) fail_('Choose salary, advance or commission');
  var row = hrSheet_(month).rows.filter(function (r) { return r.id === String(p.staff_id || ''); })[0]; if (!row) fail_('Staff member not found');
  var r = hrPayOne_(month, kind, row, p.amount, p, user);
  var out = hrMonthView_({ month: month }); out.paid = r; out.slip = hrSlip_({ id: r.expense_id }, user); out.no = r.slip;
  out.hr_summary = { party: { salary: 'Salary', advance: 'Advance', commission: 'Commission' }[kind] + ' — ' + row.name + ' (' + hrMonthName_(month) + ')', amount: round_(p.amount) }; // for an approval request
  return out;
}
/** "Pay all due": every person's remaining salary for the month, from one account. */
function hrPayAll_(p, user) {
  var month = hrMonth_(p.month), rows = hrSheet_(month).rows.filter(function (r) { return r.line && r.due > 0.005; });
  if (!rows.length) fail_('Nobody has salary due for ' + hrMonthName_(month));
  var paid = rows.map(function (row) { return Object.assign({ name: row.name, amount: row.due }, hrPayOne_(month, 'salary', row, row.due, p, user)); });
  var out = hrMonthView_({ month: month }); out.paid_all = paid; out.no = paid.map(function (x) { return x.slip; }).join(', ');
  out.hr_summary = { party: 'Salary — ' + paid.length + ' staff (' + hrMonthName_(month) + ')', amount: round_(sum_(paid, function (x) { return x.amount; })),
    lines: paid.map(function (x) { return { name: x.name, qty: 1, price: x.amount, total: x.amount }; }) };
  return out;
}
function hrSlip_(p, user) {
  var id = String(p.id || ''), x = hrPays_()[id], e = all_('Expenses').filter(function (r) { return r.id === id; })[0];
  if (!x || !e) fail_('Payslip not found');
  if (!can_(user, 'staff_salary') && x.uid !== user.id) fail_('Permission denied: this is another person\'s payslip');
  var u = all_('Users').filter(function (r) { return r.id === x.uid; })[0] || {}, acc = all_('Accounts').filter(function (a) { return a.id === e.account_id; })[0] || {};
  return { id: id, slip: x.slip, kind: x.kind, month: x.month, month_name: hrMonthName_(x.month), staff: u.name || '', role: u.role || '', date: e.date, amount: num_(e.amount),
    account: acc.name || '', status: e.status, by: x.by || e.user, detail: x.snap || {}, cfg: hrCfg_(),
    shop: { name: getSetting_('shop_name'), address: getSetting_('shop_address'), phone: getSetting_('shop_phone'), logo: getSetting_('shop_logo') } };
}
/** My attendance: the signed-in person's own month (read only) and their own payslips. */
function hrMine_(p, user) {
  var month = hrMonth_(p.month), cfg = hrCfg_(), att = hrAtt_(month), days = hrDays_(month, cfg, att), sc = cfg.staff[user.id] || {}, mk = att.marks[user.id] || {}, today = today_();
  var c = { P: 0, A: 0, L: 0, H: 0, working: 0 }, list = { A: [], L: [], H: [] };
  days.forEach(function (x) {
    x.out = (sc.joined && x.date < sc.joined) || (sc.left && x.date > sc.left); x.mark = mk[x.d] || '';
    if (x.off || x.hol || x.out) return; c.working++;
    if (x.mark) { c[x.mark]++; list[x.mark].push(x.d); } else if (x.date <= today) c.P++;
  });
  var pays = hrPays_(), exps = indexBy_(all_('Expenses'));
  var slips = Object.keys(pays).filter(function (id) { return pays[id].uid === user.id && exps[id] && exps[id].status === 'active'; }).map(function (id) {
    var x = pays[id]; return { id: id, slip: x.slip, kind: x.kind, month: x.month, month_name: hrMonthName_(x.month), date: exps[id].date, amount: num_(exps[id].amount) };
  }).sort(function (a, b) { return String(b.date).localeCompare(String(a.date)) || String(b.slip).localeCompare(String(a.slip)); });
  return { month: month, month_name: hrMonthName_(month), today: today, name: user.name, days: days, counts: c, dates: list, slips: slips };
}
function staffReport_(p, user, period) {
  var from = p.from || '', to = p.to || '', cost = can_(user, 'cost'), all = can_(user, 'sales.all');
  var users = indexBy_(all_('Users')), byName = userIdByName_();
  var only = all ? String(p.staff_id || '') : user.id, mine = function (id) { return all || id === user.id; };
  var sales = {}, inPeriod = [], cancelled = {};
  all_('Sales').forEach(function (s) {
    if (!branchSees_('Sales', s.id)) return;
    sales[s.id] = s;
    if (!inRange_(s.date, from, to) || !mine(s.user_id)) return;
    if (s.status === 'active') inPeriod.push(s);
    else if (!/^Edited — /.test(String(s.cancel_reason || ''))) cancelled[s.user_id] = (cancelled[s.user_id] || 0) + 1;
  });
  var blank = function (id, name) { return { staff_id: id, staff: (users[id] || {}).name || name || 'Unknown', role: (users[id] || {}).role || '', invoices: 0, qty: 0, gross: 0, discount: 0, returns: 0, returns_count: 0,
    net: 0, profit: 0, paid: 0, due_given: 0, collected: 0, customers: 0, cash_sales: 0, cancelled: 0, first: '', last: '', _cust: {} }; };
  var g = {}, row = function (id, name) { return g[id] = g[id] || blank(id, name); };
  inPeriod.forEach(function (s) {
    var r = row(s.user_id, s.user_name), d = String(s.date).slice(0, 10);
    r.invoices++; r.gross = round_(r.gross + num_(s.total)); r.discount = round_(r.discount + num_(s.discount)); r.profit = round_(r.profit + num_(s.profit));
    r.paid = round_(r.paid + num_(s.paid)); r.due_given = round_(r.due_given + num_(s.due));
    if (s.customer_id) r._cust[s.customer_id] = 1; else r.cash_sales++;
    if (!r.first || d < r.first) r.first = d; if (d > r.last) r.last = d;
  });
  var ids = {}; inPeriod.forEach(function (s) { ids[s.id] = s; });
  all_('SaleItems').forEach(function (i) { var s = ids[i.sale_id]; if (s) { var r = g[s.user_id]; r.qty = round_(r.qty + num_(i.qty), 4); } });
  var retRows = [];
  all_('SalesReturns').forEach(function (rt) {
    var s = sales[rt.sale_id]; if (rt.status !== 'active' || !s || !inRange_(rt.date, from, to) || !mine(s.user_id)) return;
    var r = row(s.user_id, s.user_name); r.returns = round_(r.returns + num_(rt.total)); r.returns_count++; r.profit = round_(r.profit - returnProfit_(rt));
    retRows.push(rt);
  });
  // Money they took in for customer dues (by the name on the money entry).
  all_('AccountTxns').forEach(function (t) {
    if (t.voided || t.ref_type !== 'cpay' || t.direction !== 'in' || !inRange_(t.date, from, to)) return;
    var id = byName(t.user, t.date); if (!id || !mine(id)) return;
    var r = row(id, t.user); r.collected = round_(r.collected + num_(t.amount));
  });
  Object.keys(cancelled).forEach(function (id) { row(id).cancelled = cancelled[id]; });
  var rows = Object.keys(g).map(function (k) {
    var r = g[k]; r.customers = Object.keys(r._cust).length; delete r._cust;
    r.net = round_(r.gross - r.returns); r.avg = r.invoices ? round_(r.gross / r.invoices) : 0;
    r.margin = r.net > 0 ? round_(r.profit / r.net * 100, 1) : 0;
    if (!cost) { delete r.profit; delete r.margin; }
    return r;
  }).filter(function (r) { return r.invoices || r.returns || r.collected || r.cancelled; })
    .sort(function (a, b) { return b.net - a.net || b.invoices - a.invoices; });
  var team = { net: round_(sum_(rows, function (r) { return r.net; })), invoices: sum_(rows, function (r) { return r.invoices; }), staff: rows.length };
  rows.forEach(function (r, i) { r.rank = i + 1; r.share = team.net > 0 ? round_(r.net / team.net * 100, 1) : 0; });
  var best = function (k) { var b = rows.filter(function (r) { return num_(r[k]) > 0; }).sort(function (a, b) { return b[k] - a[k]; })[0]; return b ? { staff: b.staff, value: b[k] } : null; };
  var board = { team: team, best_seller: best('net'), most_invoices: best('invoices'), best_profit: cost ? best('profit') : null, best_collector: best('collected'), best_avg: best('avg') };
  if (!p.staff_id && all) {
    var cols = [col_('rank', '#', 'num'), col_('staff', 'Staff'), col_('role', 'Role'), col_('invoices', 'Invoices', 'num', true), col_('qty', 'Qty sold', 'num', true), col_('gross', 'Sales', 'money', true),
      col_('returns', 'Returns', 'money', true), col_('net', 'Net sales', 'money', true), col_('share', 'Share %', 'num')];
    if (cost) cols.push(col_('profit', 'Profit', 'money', true), col_('margin', 'Margin %', 'num'));
    cols.push(col_('avg', 'Avg invoice', 'money'), col_('discount', 'Discount given', 'money', true), col_('due_given', 'Sold on due', 'money', true), col_('collected', 'Dues collected', 'money', true),
      col_('customers', 'Customers', 'num', true), col_('cancelled', 'Cancelled', 'num', true), col_('last', 'Last sale', 'date'));
    return finishReport_('Staff Leaderboard' + period, cols, rows, { staff_board: board });
  }
  // ---- One person in detail
  var me = rows.filter(function (r) { return r.staff_id === only; })[0] || Object.assign(blank(only), { net: 0, avg: 0 }), daily = {}, prods = {}, custs = {}, methods = {}, accs = indexBy_(all_('Accounts'));
  inPeriod = inPeriod.filter(function (s) { return s.user_id === only; });
  retRows = retRows.filter(function (rt) { return sales[rt.sale_id].user_id === only; });
  ids = {}; inPeriod.forEach(function (s) { ids[s.id] = s; });
  inPeriod.forEach(function (s) {
    var d = String(s.date).slice(0, 10), x = daily[d] = daily[d] || { date: d, invoices: 0, sales: 0, returns: 0, net: 0, profit: 0 };
    x.invoices++; x.sales = round_(x.sales + num_(s.total)); x.profit = round_(x.profit + num_(s.profit));
    var cid = s.customer_id || '', c = custs[cid] = custs[cid] || { customer: s.customer_id ? s.customer_name : 'Cash sales (walk-in)', invoices: 0, amount: 0, due: 0 };
    c.invoices++; c.amount = round_(c.amount + num_(s.total)); c.due = round_(c.due + num_(s.due));
    var pays = []; try { pays = (typeof s.payments === 'string' ? JSON.parse(s.payments || '[]') : s.payments) || []; } catch (e) {}
    pays.forEach(function (pp) { var name = (accs[pp.account_id] || {}).name || 'Other', m = methods[name] = methods[name] || { method: name, count: 0, amount: 0 }; m.count++; m.amount = round_(m.amount + num_(pp.amount)); });
    if (num_(s.credit_used) > 0) { var m2 = methods['Customer advance'] = methods['Customer advance'] || { method: 'Customer advance', count: 0, amount: 0 }; m2.count++; m2.amount = round_(m2.amount + num_(s.credit_used)); }
    if (num_(s.due) > 0) { var m3 = methods['On due'] = methods['On due'] || { method: 'On due', count: 0, amount: 0 }; m3.count++; m3.amount = round_(m3.amount + num_(s.due)); }
  });
  retRows.forEach(function (rt) { var d = String(rt.date).slice(0, 10), x = daily[d] = daily[d] || { date: d, invoices: 0, sales: 0, returns: 0, net: 0, profit: 0 }; x.returns = round_(x.returns + num_(rt.total)); x.profit = round_(x.profit - returnProfit_(rt)); });
  var saleItems = all_('SaleItems').filter(function (i) { return !!ids[i.sale_id]; });
  var itemCosts = reportItemCosts_(saleItems, ids, 'sale_id', function (s) { return s.cost; });
  var allocation = {};
  saleItems.forEach(function (i) {
    var s = ids[i.sale_id], a = allocation[s.id] = allocation[s.id] || { gross: 0, net: 0 };
    a.gross += num_(i.total);
    var net = s.subtotal > 0 ? round_(s.total * a.gross / s.subtotal) : 0;
    var amount = round_(net - a.net), profit = round_(amount - (itemCosts[i.id] || 0));
    a.net = net;
    var x = prods[i.product_id] = prods[i.product_id] || { product: i.name, unit: i.unit || 'pcs', qty: 0, amount: 0, profit: 0, invoices: 0 };
    x.qty = round_(x.qty + num_(i.qty), 4); x.amount = round_(x.amount + amount); x.profit = round_(x.profit + profit); x.invoices++;
  });
  var list = function (o, key) { return Object.keys(o).map(function (k) { var x = o[k]; if (!cost) delete x.profit; return x; }).sort(function (a, b) { return b[key] - a[key]; }); };
  var dailyRows = Object.keys(daily).sort().map(function (k) { var x = daily[k]; x.net = round_(x.sales - x.returns); if (!cost) delete x.profit; return x; });
  var invRows = inPeriod.slice().sort(function (a, b) { return b._row - a._row; }).map(function (s) {
    var o = { id: s.id, date: String(s.date).slice(0, 10), time: String(s.created_at || '').slice(11, 16), invoice_no: s.invoice_no, customer: s.customer_name || 'Cash sale', total: s.total, discount: s.discount, paid: round_(num_(s.paid)), due: s.due, status: s.status };
    if (cost) o.profit = s.profit; return o;
  });
  var icols = [col_('date', 'Date', 'date'), col_('time', 'Time'), col_('invoice_no', 'Invoice'), col_('customer', 'Customer'), col_('total', 'Total', 'money', true), col_('discount', 'Discount', 'money', true), col_('paid', 'Paid', 'money', true), col_('due', 'Due', 'money', true)];
  if (cost) icols.push(col_('profit', 'Profit', 'money', true));
  var u = users[only] || {};
  return finishReport_('Staff Report — ' + (u.name || me.staff) + period, icols, invRows, { staff_board: board, staff_detail: {
    staff: u.name || me.staff, role: u.role || me.role, username: u.username || '', active: u.active !== false, since: String(u.created_at || '').slice(0, 10),
    rank: me.rank || 0, of: rows.length, summary: me, daily: dailyRows, products: list(prods, 'amount').slice(0, 50), customers: list(custs, 'amount').slice(0, 50), methods: list(methods, 'amount') } });
}

function reportsRaw_(p, user) {
  var from = p.from || '', to = p.to || '', group = p.group || 'invoice', cost = can_(user, 'cost');
  // Without "View sales made by other staff", every report shows only the user's own sales (and their returns).
  var salesById = null, saleOf = function (id) { salesById = salesById || indexBy_(all_('Sales')); return salesById[id]; };
  // Staff fixed to a branch see only that branch's documents (sales, purchases, returns, expenses, accounts).
  var ownSale = function (s) { return !!s && (can_(user, 'sales.all') || s.user_id === user.id) && branchSees_('Sales', s.id); };
  var fixedBranch = _reqUser ? branchFixed_(_reqUser) : '', acctBranch = fixedBranch ? accountBranches_() : {};
  var seesAccount = function (id) { return !fixedBranch || !acctBranch[id] || acctBranch[id] === fixedBranch; };
  var status = p.status || 'active', okStatus = function (s) { return status === 'all' || s === status; };
  var period = (from || to) ? ' (' + (from || '…') + ' → ' + (to || '…') + ')' : '';
  var T = p.type;
  if (T === 'stock_summary') return stockSummaryReport_(p, user);
  if (T === 'staff') return staffReport_(p, user, period);
  if (T === 'commission') return commissionReport_(p, user);
  var partyKind = T === 'supplier_payments' || p.party === 'supplier' ? 'supplier' : 'customer';
  if (T === 'due_collections' || T === 'supplier_payments' || T === 'aging' || T === 'party_items') {
    if (partyKind === 'customer' && !can_(user, 'customers')) fail_('Permission denied: this report needs the Customers permission');
    if (partyKind === 'supplier' && !can_(user, 'suppliers')) fail_('Permission denied: this report needs the Suppliers permission');
    var pp = { from: from, to: to, party_id: p.party_id || (partyKind === 'customer' ? p.customer_id : p.supplier_id) || '', account_id: p.account_id || '', staff: p.staff || '',
      source: p.source || 'all', direction: p.direction || 'main', group: p.group, bucket: p.bucket || 'all' };
    if (T === 'aging') return agingReport_(partyKind, pp, user);
    if (T === 'party_items') return partyItemsReport_(partyKind, pp, user, period);
    if (pp.group === 'invoice') pp.group = 'list';
    return partyMoneyReport_(partyKind, pp, user, period);
  }
  if (T === 'slow_stock') {
    if (!cost) fail_('Permission denied: the slow-moving stock report needs "See cost price & profit margins"');
    var sdays = [30, 60, 90, 180, 365].indexOf(Number(p.days)) >= 0 ? Number(p.days) : 60, tdy = today_();
    var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var nice = function (d) { return Number(d.slice(8, 10)) + ' ' + MON[Number(d.slice(5, 7)) - 1] + ' ' + d.slice(0, 4); };
    var activeSale = {}, lastSold = {}, firstIn = {}, lastSup = {};
    all_('Sales').forEach(function (x) { if (x.status === 'active' && branchSees_('Sales', x.id)) activeSale[x.id] = String(x.date).slice(0, 10); });
    all_('SaleItems').forEach(function (i) { var d = activeSale[i.sale_id]; if (d && (!lastSold[i.product_id] || d > lastSold[i.product_id])) lastSold[i.product_id] = d; });
    var activePur = {}; all_('Purchases').forEach(function (x) { if (x.status === 'active' && branchSees_('Purchases', x.id)) activePur[x.id] = x; });
    all_('PurchaseItems').forEach(function (i) {
      var pu = activePur[i.purchase_id]; if (!pu) return; var d = String(pu.date).slice(0, 10);
      if (!firstIn[i.product_id] || d < firstIn[i.product_id]) firstIn[i.product_id] = d;
      if (!lastSup[i.product_id] || d > lastSup[i.product_id].d || (d === lastSup[i.product_id].d && pu._row > lastSup[i.product_id].row)) lastSup[i.product_id] = { d: d, row: pu._row, name: pu.supplier_name || '' };
    });
    var catName = indexBy_(all_('Categories')), brandName = indexBy_(all_('Brands')), allValue = 0, slow = [];
    var serialValues = {};
    if (fixedBranch) all_('SerialItems').forEach(function (sn) {
      if (sn.status === 'in_stock' && serialBranch_(sn.id) === fixedBranch) serialValues[sn.product_id] = (serialValues[sn.product_id] || 0) + num_(sn.cost);
    });
    all_('Products').forEach(function (pr) {
      var stock = fixedBranch ? branchQty_(pr.id, fixedBranch) : pr.stock;
      if (isService_(pr) || !(stock > 0)) return;
      var serialCost = fixedBranch && isSerialProduct_(pr);
      var value = round_(serialCost ? serialValues[pr.id] || 0 : stock * pr.cost_price); allValue += value;
      var costPrice = serialCost ? round_((serialValues[pr.id] || 0) / stock, 4) : pr.cost_price;
      var sold = lastSold[pr.id] || '', base = sold || firstIn[pr.id] || String(pr.created_at || '').slice(0, 10);
      var idle = isDate_(base) ? daysBetween_(base, tdy) : null;
      if (idle !== null && idle < sdays) return;
      slow.push({ product: pr.name, category: (catName[pr.subcategory_id] || catName[pr.category_id] || {}).name || '', brand: (brandName[pr.brand_id] || {}).name || '',
        last_sold: sold ? nice(sold) : 'Never sold', idle_days: idle === null ? '' : idle, stock: stock, unit: pr.unit, cost_price: costPrice, value: value, supplier: (lastSup[pr.id] || {}).name || '' });
    });
    slow.sort(function (a, b) { return b.value - a.value || String(a.product).localeCompare(String(b.product)); });
    var tied = round_(sum_(slow, function (r) { return r.value; }));
    return finishReport_('Slow-moving stock — not sold in the last ' + sdays + ' days', [col_('product', 'Product'), col_('category', 'Category'), col_('brand', 'Brand'), col_('last_sold', 'Last sold'),
      col_('idle_days', 'Days without a sale', 'num'), col_('stock', 'In stock', 'num'), col_('cost_price', 'Unit cost', 'money'), col_('value', 'Value at cost', 'money', true), col_('supplier', 'Last supplier')], slow,
      { slow: { days: sdays, tied: tied, products: slow.length, stock_value: round_(allValue), share: allValue > 0 ? round_(tied / allValue * 100, 1) : 0 } });
  }
  if (T === 'below_cost') {
    if (!cost) fail_('Permission denied: the below-cost report needs "See cost price & profit margins"');
    var bc = belowCostRows_(from, to, user);
    return finishReport_('Sales below cost' + period, [col_('date', 'Date', 'date'), col_('invoice_no', 'Invoice'), col_('customer', 'Customer'), col_('product', 'Product'), col_('qty', 'Qty', 'num', true),
      col_('unit_price', 'Sold at (each)', 'money'), col_('unit_cost', 'Cost (each)', 'money'), col_('sold_for', 'Sold for', 'money', true), col_('cost', 'Cost', 'money', true), col_('loss', 'Loss', 'money', true), col_('by', 'Sold by')], bc,
      { below_cost: { lines: bc.length, invoices: Object.keys(indexBy_(bc, 'sale_id')).length, loss: round_(sum_(bc, function (r) { return r.loss; })) } });
  }
  if (T === 'supplier_rebates') {
    if (!can_(user, 'suppliers')) fail_('Permission denied: the rebate report needs the Suppliers permission');
    var sups = indexBy_(all_('Suppliers')), bySup = {}, byKind = {};
    var rebateInBranch = function (r) { return !fixedBranch || (!!r.purchase_id && branchSees_('Purchases', r.purchase_id)); };
    var got = rebateRows_().filter(function (r) { return rebateInBranch(r) && inRange_(r.date, from, to) && (!p.supplier_id || r.supplier_id === p.supplier_id); })
      .sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
    var rrows = got.map(function (r) {
      var name = sups[r.supplier_id] ? sups[r.supplier_id].name : '';
      bySup[name] = bySup[name] || { supplier: name, amount: 0, count: 0 }; bySup[name].amount = round_(bySup[name].amount + r.amount); bySup[name].count++;
      byKind[r.kind_label] = round_((byKind[r.kind_label] || 0) + r.amount);
      return { date: r.date, ref_no: r.ref_no, supplier: name, kind: r.kind_label, purchase: r.purchase_no, reason: r.reason, status: 'Received', received: r.amount, promised: 0 };
    });
    var waiting = rebatesPending_().filter(function (r) { return rebateInBranch(r) && (!p.supplier_id || r.supplier_id === p.supplier_id); });
    waiting.forEach(function (r) { rrows.push({ date: r.expected || r.created, ref_no: '', supplier: r.supplier, kind: REBATE_KINDS[r.kind] || '', purchase: r.purchase_no || '', reason: r.note, status: 'Promised — not received', received: 0, promised: r.amount }); });
    return finishReport_('Supplier rebates', [col_('date', 'Date', 'date'), col_('ref_no', 'Ref'), col_('supplier', 'Supplier'), col_('kind', 'Kind'), col_('purchase', 'Purchase'), col_('reason', 'Reason'), col_('status', 'Status'),
      col_('received', 'Received', 'money', true), col_('promised', 'Promised', 'money', true)], rrows,
      { rebates: { received: round_(sum_(got, function (r) { return r.amount; })), count: got.length, promised: round_(sum_(waiting, function (r) { return r.amount; })), promised_count: waiting.length,
        by_supplier: Object.keys(bySup).map(function (k) { return bySup[k]; }).sort(function (a, b) { return b.amount - a.amount; }),
        by_kind: Object.keys(byKind).map(function (k) { return { kind: k, amount: byKind[k] }; }).sort(function (a, b) { return b.amount - a.amount; }) } });
  }
  if (T === 'supplier_prices') {
    if (!cost) fail_('Permission denied: the supplier price report needs "See cost price & profit margins"');
    var sp = supplierPricesData_(p).map(function (r) { return Object.assign({}, r, { supplier: r.supplier + (r.cheapest ? ' ★ cheapest' : '') }); });
    return finishReport_('Supplier prices' + period, [col_('product', 'Product'), col_('supplier', 'Supplier'), col_('times', 'Times bought', 'num'), col_('qty', 'Quantity', 'num'),
      col_('last_date', 'Last bought', 'date'), col_('last_cost', 'Last unit cost', 'money'), col_('min_cost', 'Lowest', 'money'), col_('avg_cost', 'Average', 'money'), col_('spent', 'Total spent', 'money', true)], sp);
  }

  if (T === 'sales') {
    var vatIds = p.vat_only ? saleVatIds_() : null;
    var sl = all_('Sales').filter(function (s) { return (!vatIds || vatIds[s.id]) && ownSale(s) && inRange_(s.date, from, to) && okStatus(s.status) && (!p.customer_id || s.customer_id === p.customer_id) && (!p.user_id || s.user_id === p.user_id); });
    if (group === 'invoice') {
      var items = {}; all_('SaleItems').forEach(function (i) { (items[i.sale_id] = items[i.sale_id] || []).push(i.name + ' x' + i.qty); });
      var cols = [col_('date', 'Date', 'date'), col_('invoice_no', 'Invoice'), col_('customer_name', 'Customer'), col_('items', 'Items'), col_('subtotal', 'Subtotal', 'money', 1), col_('discount', 'Discount', 'money', 1), col_('total', 'Total', 'money', 1), col_('paid', 'Paid at Sale', 'money', 1), col_('collected_later', 'Collected Later', 'money', 1), col_('total_received', 'Total Received', 'money', 1), col_('due', 'Due at sale', 'money', 1), col_('due_now', 'Due now', 'money', 1)];
      if (cost) cols.push(col_('profit', 'Profit', 'money', 1));
      cols.push(col_('user_name', 'Staff'), col_('status', 'Status'));
      var collections = {}, dn = saleOpenDues_(collections);
      var rows = sl.sort(function (a, b) { return a._row - b._row; }).map(function (s) {
        var o = Object.assign({}, s);
        o.items = (items[s.id] || []).join(', ');
        o.due_now = dn[s.id] || 0;
        o.collected_later = collections[s.id] || 0;
        o.total_received = round_(num_(s.paid) + o.collected_later);
        return o;
      });
      var rep = finishReport_('Sales Report — Invoice-wise' + period, cols, rows);
      if (status !== 'cancelled' && rep.totals) { var act = rows.filter(function (r) { return r.status === 'active'; }); Object.keys(rep.totals).forEach(function (k) { rep.totals[k] = round_(sum_(act, function (r) { return r[k]; })); }); }
      return rep;
    }
    var g = {}, dn2 = saleOpenDues_();
    sl.filter(function (s) { return status === 'cancelled' || s.status === 'active'; }).forEach(function (s) {
      var k = bucket_(s.date, group), r = g[k] = g[k] || { period: k, invoices: 0, subtotal: 0, discount: 0, total: 0, paid: 0, due: 0, due_now: 0, profit: 0 };
      r.invoices++; r.subtotal += s.subtotal; r.discount += s.discount; r.total += s.total; r.paid += s.paid; r.due += s.due; r.due_now += dn2[s.id] || 0; r.profit += s.profit;
    });
    var cols2 = [col_('period', group === 'daily' ? 'Date' : group === 'monthly' ? 'Month' : 'Year'), col_('invoices', 'Invoices', 'num', 1), col_('subtotal', 'Subtotal', 'money', 1), col_('discount', 'Discount', 'money', 1), col_('total', 'Total Sales', 'money', 1), col_('paid', 'Collected', 'money', 1), col_('due', 'Due at sale', 'money', 1), col_('due_now', 'Due now', 'money', 1)];
    if (cost) cols2.push(col_('profit', 'Profit', 'money', 1));
    return finishReport_('Sales Report — ' + group + period, cols2, Object.keys(g).sort().map(function (k) { return g[k]; }));
  }

  if (T === 'purchases') {
    var purchaseDues = purchaseOpenDues_();
    var pu = all_('Purchases').filter(function (s) { return branchSees_('Purchases', s.id) && inRange_(s.date, from, to) && okStatus(s.status) && (!p.supplier_id || s.supplier_id === p.supplier_id); });
    if (group === 'invoice') {
      var pit = {}; all_('PurchaseItems').forEach(function (i) { (pit[i.purchase_id] = pit[i.purchase_id] || []).push(i.name + ' x' + i.qty); });
      var pc = [col_('date', 'Date', 'date'), col_('invoice_no', 'Invoice'), col_('supplier_name', 'Supplier'), col_('items', 'Items'), col_('subtotal', 'Subtotal', 'money', 1), col_('discount', 'Discount', 'money', 1), col_('total', 'Total', 'money', 1), col_('paid', 'Paid', 'money', 1), col_('due', 'Due at purchase', 'money', 1), col_('due_now', 'Due now', 'money', 1), col_('user', 'Staff'), col_('status', 'Status')];
      var prow = pu.sort(function (a, b) { return a._row - b._row; }).map(function (s) { var o = Object.assign({}, s); o.items = (pit[s.id] || []).join(', '); o.due_now = purchaseDues[s.id] || 0; return o; });
      var prep = finishReport_('Purchase Report — Invoice-wise' + period, pc, prow);
      if (status !== 'cancelled' && prep.totals) { var pact = prow.filter(function (r) { return r.status === 'active'; }); Object.keys(prep.totals).forEach(function (k) { prep.totals[k] = round_(sum_(pact, function (r) { return r[k]; })); }); }
      return prep;
    }
    var pg = {};
    pu.filter(function (s) { return status === 'cancelled' || s.status === 'active'; }).forEach(function (s) {
      var k = bucket_(s.date, group), r = pg[k] = pg[k] || { period: k, invoices: 0, total: 0, paid: 0, due: 0, due_now: 0 };
      r.invoices++; r.total += s.total; r.paid += s.paid; r.due += s.due; r.due_now += purchaseDues[s.id] || 0;
    });
    return finishReport_('Purchase Report — ' + group + period, [col_('period', 'Period'), col_('invoices', 'Invoices', 'num', 1), col_('total', 'Total', 'money', 1), col_('paid', 'Paid', 'money', 1), col_('due', 'Due at purchase', 'money', 1), col_('due_now', 'Due now', 'money', 1)], Object.keys(pg).sort().map(function (k) { return pg[k]; }));
  }

  if (T === 'sales_returns') {
    var sr = sreturnsList_({ from: from, to: to, status: status === 'all' ? '' : status }, user, true).reverse();
    if (p.customer_id) sr = sr.filter(function (r) { return r.customer_id === p.customer_id; });
    return activeReportTotals_(finishReport_('Sales Returns' + period, [col_('date', 'Date', 'date'), col_('return_no', 'Return #'), col_('invoice_no', 'Invoice'), col_('customer_name', 'Customer'), col_('type', 'Type'), col_('items_text', 'Items'), col_('total', 'Value', 'money', 1), col_('refund', 'Cash Refund', 'money', 1), col_('user', 'Staff'), col_('status', 'Status')], sr), status);
  }
  if (T === 'purchase_returns') {
    var pr = preturnsList_({ from: from, to: to, status: status === 'all' ? '' : status }, user, true).reverse();
    if (p.supplier_id) pr = pr.filter(function (r) { return r.supplier_id === p.supplier_id; });
    return activeReportTotals_(finishReport_('Purchase Returns' + period, [col_('date', 'Date', 'date'), col_('return_no', 'Return #'), col_('invoice_no', 'Purchase'), col_('supplier_name', 'Supplier'), col_('items_text', 'Items'), col_('total', 'Value', 'money', 1), col_('received', 'Cash Received', 'money', 1), col_('user', 'Staff'), col_('status', 'Status')], pr), status);
  }

  if (T === 'daily_summary') {
    var days = {};
    function d_(k) { return days[k] = days[k] || { date: k, invoices: 0, items: 0, item_quantities: {}, sales: 0, returns: 0, purchases: 0, purchase_returns: 0, expenses: 0, profit: 0 }; }
    var sIt = {}; all_('SaleItems').forEach(function (i) { var u=i.unit || 'pcs', units=sIt[i.sale_id]=sIt[i.sale_id] || {}; units[u]=(units[u] || 0)+i.qty; });
    all_('Sales').forEach(function (s) { if (s.status === 'active' && ownSale(s) && inRange_(s.date, from, to)) { var r = d_(s.date); r.invoices++; Object.keys(sIt[s.id] || {}).forEach(function(u) { r.item_quantities[u]=(r.item_quantities[u] || 0)+sIt[s.id][u]; }); r.sales += s.total; r.profit += s.profit; } });
    all_('SalesReturns').forEach(function (s) { var os = saleOf(s.sale_id); if (s.status === 'active' && !!os && (can_(user, 'sales.all') || os.user_id === user.id) && branchSees_('SalesReturns', s.id) && inRange_(s.date, from, to)) { var r = d_(s.date); r.returns += s.total; r.profit -= returnProfit_(s); } });
    all_('Purchases').forEach(function (s) { if (s.status === 'active' && inRange_(s.date, from, to) && branchSees_('Purchases', s.id)) d_(s.date).purchases += s.total; });
    all_('PurchaseReturns').forEach(function (s) { if (s.status === 'active' && inRange_(s.date, from, to) && branchSees_('PurchaseReturns', s.id)) d_(s.date).purchase_returns += s.total; });
    var fmD = expenseForMonthMap_(); // in the month they are for, like Profit
    all_('Expenses').forEach(function (s) { var bd = expenseBookDate_(s, fmD); if (s.status === 'active' && inRange_(bd, from, to) && branchSees_('Expenses', s.id)) { var r = d_(bd); r.expenses += s.amount; r.profit -= s.amount; } });
    var adjustments = reportAdjustments_(from, to, function (d) { return d; });
    ['stock_adjust', 'rebates', 'writeoffs', 'customer_charges', 'supplier_charges'].forEach(function (kind) {
      var values = adjustments[kind], sign = kind === 'writeoffs' || kind === 'supplier_charges' ? -1 : 1;
      Object.keys(values).forEach(function (date) { var r = d_(date); r[kind] = round_(values[date]); r.profit += sign * r[kind]; });
    });
    var dc = [col_('date', 'Date', 'date'), col_('invoices', 'Invoices', 'num', 1), col_('items', 'Items Sold', 'text', 1), col_('sales', 'Sales', 'money', 1), col_('returns', 'Sales Returns', 'money', 1), col_('purchases', 'Purchases', 'money', 1), col_('purchase_returns', 'Purchase Returns', 'money', 1), col_('expenses', 'Expenses', 'money', 1)];
    if (cost) dc.push(col_('stock_adjust', 'Stock adjust', 'money', 1), col_('rebates', 'Supplier rebates', 'money', 1),
      col_('writeoffs', 'Dues written off', 'money', 1), col_('customer_charges', 'Customer charges', 'money', 1),
      col_('supplier_charges', 'Supplier charges', 'money', 1), col_('profit', 'Net Profit', 'money', 1));
    var dailyUnits = {}, dailyRows = Object.keys(days).sort().map(function(k) { var r=days[k]; r.items=unitQuantityText_(r.item_quantities); Object.keys(r.item_quantities).forEach(function(u) { dailyUnits[u]=(dailyUnits[u] || 0)+r.item_quantities[u]; }); return r; });
    var dailyReport = finishReport_('Daily Counts' + period,dc,dailyRows); dailyReport.totals.items=unitQuantityText_(dailyUnits); return dailyReport;
  }

  if (T === 'payment_methods') {
    var accs = indexBy_(all_('Accounts')), pm = {};
    all_('AccountTxns').forEach(function (t) {
      if (t.voided || !inRange_(t.date, from, to) || (p.account_id && t.account_id !== p.account_id) || !seesAccount(t.account_id)) return;
      if (t.ref_type === 'transfer' || t.ref_type === 'manual') return;
      var k = bucket_(t.date, group === 'invoice' ? 'daily' : group) + '|' + t.account_id;
      var r = pm[k] = pm[k] || { period: bucket_(t.date, group === 'invoice' ? 'daily' : group), account: accs[t.account_id] ? accs[t.account_id].name : '?', received: 0, paid: 0, net: 0 };
      if (t.direction === 'in') r.received += t.amount; else r.paid += t.amount;
      r.net = r.received - r.paid;
    });
    return finishReport_('Payment Method Summary' + period, [col_('period', 'Date'), col_('account', 'Account / Method'), col_('received', 'Received', 'money', 1), col_('paid', 'Paid Out', 'money', 1), col_('net', 'Net', 'money', 1)], Object.keys(pm).sort().map(function (k) { return pm[k]; }));
  }

  if (T === 'warranty') {
    var cl = claimsList_({ from: from, to: to, status: p.status === 'all' || !p.status ? '' : p.status }, user, true).reverse();
    var counts = {}; cl.forEach(function (c) { counts[c.status] = (counts[c.status] || 0) + 1; });
    return finishReport_('Warranty Report' + period, [col_('claim_no', 'Claim #'), col_('date', 'Received', 'date'), col_('invoice_no', 'Invoice'), col_('customer_name', 'Customer'), col_('phone', 'Phone'), col_('product_name', 'Product'), col_('serial', 'Serial'), col_('issue', 'Issue'), col_('vendor', 'Vendor'), col_('status', 'Status'), col_('delivered_date', 'Delivered', 'date')],
      cl.map(function (c) { var o = Object.assign({}, c); delete o.log; return stripCost_(o, user); }), { summary: counts });
  }

  if (T === 'expenses') {
    var ex = expensesList_({ from: from, to: to, status: status === 'all' ? '' : status }, user, true);
    if (group === 'category') {
      var eg = {}; ex.forEach(function (e) { if (e.status !== 'active') return; var r = eg[e.category] = eg[e.category] || { category: e.category, count: 0, amount: 0 }; r.count++; r.amount += e.amount; });
      return finishReport_('Expenses by Category' + period, [col_('category', 'Category'), col_('count', 'Entries', 'num', 1), col_('amount', 'Amount', 'money', 1)], Object.keys(eg).map(function (k) { return eg[k]; }));
    }
    return finishReport_('Expenses' + period, [col_('date', 'Date', 'date'), col_('category', 'Category'), col_('note', 'Note'), col_('account_name', 'Paid From'), col_('amount', 'Amount', 'money', 1), col_('user', 'Staff'), col_('status', 'Status')], ex.reverse());
  }

  if (T === 'product_sales') {
    var sm = indexBy_(all_('Sales').filter(function (s) { return s.status === 'active' && ownSale(s) && inRange_(s.date, from, to); })), pg2 = {};
    var reportItems = all_('SaleItems'), invoiceItems = {};
    var itemCosts = reportItemCosts_(reportItems,sm,'sale_id',function(s) { return s.cost; });
    reportItems.forEach(function(i) { (invoiceItems[i.sale_id] = invoiceItems[i.sale_id] || []).push(i); });
    reportItems.forEach(function (i) {
      if (!sm[i.sale_id]) return;
      var r = pg2[i.product_id] = pg2[i.product_id] || { name: i.name, unit: i.unit, qty: 0, revenue: 0, cost: 0, profit: 0 };
      var net = invoiceLineNet_(i, invoiceItems[i.sale_id], sm[i.sale_id]);
      r.qty += i.qty; r.revenue += net; r.cost += itemCosts[i.id] || 0; r.profit += net - (itemCosts[i.id] || 0);
    });
    var pcol = [col_('name', 'Product'), col_('unit', 'Unit'), col_('qty', 'Qty Sold', 'num', 1), col_('revenue', 'Revenue', 'money', 1)];
    if (cost) pcol.push(col_('profit', 'Profit', 'money', 1));
    var productRows = Object.keys(pg2).map(function(k) { return pg2[k]; }).sort(function(a,b) { return b.revenue-a.revenue; });
    var productReport = finishReport_('Product-wise Sales' + period, pcol, productRows), unitTotals = {};
    productRows.forEach(function(r) { var u=r.unit || 'pcs'; unitTotals[u]=(unitTotals[u] || 0)+r.qty; });
    productReport.totals.qty = Object.keys(unitTotals).sort().map(function(u) { return round_(unitTotals[u],4)+' '+u; }).join(' · ');
    return productReport;
  }
  if (T === 'service_sales') {
    return serviceSalesReport_(from, to, period, ownSale, cost);
  }
  fail_('Unknown report type');
}

function serviceSalesReport_(from, to, period, ownSale, showCost) {
  var catalog = indexBy_(all_('Products').filter(function (p) {
    return isService_(p) && nameKey_(p.name) !== nameKey_(DELIVERY_PRODUCT);
  }));
  var categories = indexBy_(all_('Categories')), rows = {};
  function row(id, unit) {
    var p = catalog[id], key = id + '|' + unit;
    return rows[key] || (rows[key] = { id: key, name: p.name, category: (categories[p.subcategory_id] || categories[p.category_id] || {}).name || '',
      unit: unit, qty: 0, returned_qty: 0, revenue: 0, refunds: 0, net: 0, cost: 0, profit: 0 });
  }
  var sales = indexBy_(all_('Sales').filter(function (s) { return s.status === 'active' && ownSale(s); }));
  var periodSales = indexBy_(Object.keys(sales).map(function (id) { return sales[id]; }).filter(function (s) { return inRange_(s.date, from, to); }));
  var lines = all_('SaleItems'), saleLines = {}, lineById = indexBy_(lines), seen = {};
  var costs = reportItemCosts_(lines, periodSales, 'sale_id', function (s) { return s.cost; });
  lines.forEach(function (i) { if (periodSales[i.sale_id]) (saleLines[i.sale_id] = saleLines[i.sale_id] || []).push(i); });
  lines.forEach(function (i) {
    var sale = periodSales[i.sale_id], p = catalog[i.product_id];
    if (!sale || !p) return;
    var r = row(i.product_id, i.unit || p.unit || 'pcs'); seen[i.product_id] = true;
    r.qty += num_(i.qty);
    r.revenue += invoiceLineNet_(i, saleLines[i.sale_id], sale);
    r.cost += costs[i.id] || 0;
  });
  var returns = indexBy_(all_('SalesReturns').filter(function (r) {
    return r.status === 'active' && sales[r.sale_id] && branchSees_('SalesReturns', r.id) && inRange_(r.date, from, to);
  }));
  var returnLines = all_('SalesReturnItems'), returnCosts = reportItemCosts_(returnLines, returns, 'return_id', function (r) { return round_(r.total - returnProfit_(r)); });
  returnLines.forEach(function (i) {
    var p = catalog[i.product_id], original = lineById[i.sale_item_id];
    if (!returns[i.return_id] || !p) return;
    var r = row(i.product_id, (original && original.unit) || p.unit || 'pcs'); seen[i.product_id] = true;
    r.returned_qty += num_(i.qty);
    r.refunds += num_(i.total);
    r.cost -= returnCosts[i.id] || 0;
  });
  Object.keys(catalog).forEach(function (id) { if (catalog[id].active && !seen[id]) row(id, catalog[id].unit || 'pcs'); });
  var list = Object.keys(rows).map(function (key) {
    var r = rows[key];
    r.qty = round_(r.qty, 4); r.returned_qty = round_(r.returned_qty, 4);
    r.revenue = round_(r.revenue); r.refunds = round_(r.refunds); r.cost = round_(r.cost);
    r.net = round_(r.revenue - r.refunds); r.profit = round_(r.net - r.cost);
    return r;
  }).sort(function (a, b) { return b.net - a.net || a.name.localeCompare(b.name); });
  var columns = [col_('name', 'Service'), col_('category', 'Category'), col_('unit', 'Unit'), col_('qty', 'Qty Sold', 'num', 1),
    col_('returned_qty', 'Qty Returned', 'num', 1), col_('revenue', 'Sales', 'money', 1), col_('refunds', 'Returns', 'money', 1), col_('net', 'Net Revenue', 'money', 1)];
  if (showCost) columns.push(col_('profit', 'Service Profit', 'money', 1));
  var report = finishReport_('Service Sales' + period, columns, list);
  ['qty', 'returned_qty'].forEach(function (key) {
    var units = {};
    list.forEach(function (r) { if (r[key]) units[r.unit] = (units[r.unit] || 0) + r[key]; });
    report.totals[key] = unitQuantityText_(units);
  });
  return report;
}
/* ============================================================================
 *  22. API ROUTER
 *      r(perm, handler, isWrite)   perm = null → any signed-in user
 * ========================================================================== */
function r_(perm, fn, write) { return { perm: perm, fn: fn, write: !!write }; }

var ROUTES = {
  ping:               { public: true, noLock: true, fn: function () { return { app: 'Karvio', version: APP_VERSION, time: now_(), apiCapabilities: API_CAPABILITIES }; } },
  // Expiry cleanup is idempotent housekeeping; a rejected public link must still stay deleted.
  'invoice.public':   { public: true, fn: invoicePublic_, write: false },
  'quote.public':     { public: true, fn: quotePublic_, write: false },
  'quote.send':       r_('pos', quoteSend_, true),
  'quotes.list':      r_('pos', quotesList_),
  'quote.save':       r_('pos', quoteSave_, true),
  'quote.delete':     r_('pos', quoteDelete_, true),
  login:              { public: true, lockIfDirty: true, fn: login_, write: false },
  'login.branches':   { public: true, fn: loginBranches_, write: false },
  logout:             r_(null, logout_),
  'password.change':  r_(null, changePassword_, true),
  bootstrap:          r_(null, bootstrap_),

  'products.list':    r_(null, function (p, u) { return productsList_(u); }),
  'product.save':     r_('products', productAdd_, true),
  'products.bulk':    r_('products', productsBulk_, true),
  'product.delete':   r_('products', productDelete_, true),
  'product.barcodes': r_('products', productBarcodes_, true),
  'serials.list':     r_(null, serialsList_),
  'serials.find':     r_(null, serialFind_),
  'imei.check':       r_('purchase', imeiCheck_),
  'buyback.find':     r_('buy_back', bbFind_),
  'buyback.create':   r_('buy_back', bbCreate_, true),
  'buyback.list':     r_('buy_back', bbList_),
  'buyback.detail':   r_('buy_back', bbDetail_),
  'buyback.cancel':   r_('buy_back', bbCancel_, true),
  'product.history':  r_(null, function (p, u) { if (!can_(u, 'pos') && !can_(u, 'purchase')) fail_('Permission denied'); return productHistory_(p, u); }),
  'sale.promise':     r_('pos', salePromise_, true),
  'customer.promise': r_('customers', customerPromise_, true),
  'pos.picks':        r_('pos', posPicks_),
  'audit.list':       r_('users', auditList_),
  'supplier.prices':  r_(null, supplierPrices_),
  'dayclose.get':     r_('accounts', dayCloseGet_),
  'shifts.list':      r_(null, shiftsList_),
  'branches.get':     r_('settings', branchesGet_),
  'branch.save':      r_('settings', branchSave_, true),
  'branch.assign':    r_('settings', branchAssign_, true),
  'branch.transfers': r_('products', branchTransfersList_),
  'branch.transfer.serials': r_('products', branchTransferSerials_),
  'branch.transfer.send':    r_('products', branchTransferSend_, true),
  'branch.transfer.receive': r_('products', function (p, u) { return branchTransferFinish_(p, u, true); }, true),
  'branch.transfer.cancel':  r_('products', function (p, u) { return branchTransferFinish_(p, u, false); }, true),
  'branch.report':    r_('reports', branchReport_),
  'branch.stock':     r_('reports', branchStock_),
  'approvals.list':   r_(null, approvalsList_),
  'approval.decide':  r_(null, approvalDecide_, true),
  daybook:            r_('accounts', daybook_),
  'dashboard.below_cost': r_(null, belowCostCard_),
  'dashboard.mine':   r_(null, dashboardMine_, true),
  'nav.favorites':    r_(null, navFavorites_, true),
  'notes.list':       r_(null, notesList_),
  'note.save':        r_(null, noteSave_, true),
  'note.delete':      r_(null, noteDelete_, true),
  'shift.mine':       r_(null, shiftMine_),
  'shift.open':       r_(null, shiftOpen_, true),
  'shift.close':      r_(null, shiftClose_, true),
  'dayclose.save':    r_('accounts', dayCloseSave_, true),
  'dayclose.reopen':  r_('accounts', dayCloseReopen_, true),
  'owner.money':      r_('accounts', ownerMoney_),
  'sessions.list':    r_('users', sessionsList_),
  'sessions.revoke':  r_('users', sessionsRevoke_, true),
  'report.pnl':       r_(null, profitLoss_),
  'report.balance':   r_(null, balanceSheet_),
  'report.orders':    r_('reports', reportOrders_),
  'stock.adjust':     r_('products', stockAdjust_, true),
  'stockcount.start': r_('products', stockCountStart_),
  'stockcount.apply': r_('products', stockCountApply_, true),
  'stockcount.history': r_('products', stockCountHistory_),
  'master.save':      r_('products', masterSave_, true),
  'master.delete':    r_('products', masterDelete_, true),
  'master.deleteMany':r_('products', function(p,u) {
    if (!MASTER[p.kind]) fail_('Unknown master type');
    if (!Array.isArray(p.ids) || !p.ids.length || p.ids.length > 200) fail_('Select 1 to 200 items');
    var seen = {};
    p.ids.forEach(function(id) { if (typeof id !== 'string' || !id || seen[id]) fail_('Invalid or duplicate selection'); seen[id] = true; });
    p.ids.forEach(function(id) { masterDelete_({kind:p.kind,id:id},u); });
    return {deleted:p.ids.length};
  }, true),
  'master.import':    r_('products', masterImport_, true),
  'price.update':     r_('products', priceUpdate_, true),
  'products.import.check': r_('products', productsImportCheck_),
  'products.import': r_('products', productsImport_, true),

  'customers.list':   r_(null, function (p, user) { return visibleCustomers_(user); }),
  'customer.save':    r_(null, function (p, u) { if (!p.id && !can_(u, 'customers') && !can_(u, 'pos')) fail_('Permission denied'); return customerSave_(p, u); }, true),
  'customer.quickAdd':r_('pos', customerQuickAdd_, true),
  'customer.statement': r_('customers', customerStatement_),
  'customer.statements': r_('customers', function (p, user) { return partyStatements_('customer', p, user); }),
  'customer.delete':  r_('customers', function (p, u) { return partyDelete_('customer', p, u); }, true),
  'customer.credit_limit': r_('customers', customerCreditLimit_, true),
  'supplier.statements': r_('suppliers', function (p, user) { return partyStatements_('supplier', p, user); }),
  'supplier.delete':  r_('suppliers', function (p, u) { return partyDelete_('supplier', p, u); }, true),
  'customer.payment': r_(null, customerCollect_, true),
  'customer.payments': r_('customers', customerPaymentsList_),
  'customer.payment_edit': r_('customers', customerPaymentEdit_, true),
  // Purchase staff pick suppliers too (bootstrap already gives them this list without opening balances).
  'suppliers.list':   r_(null, function (p, user) { if (!can_(user, 'suppliers') && !can_(user, 'purchase')) fail_('Permission denied: ' + PERMS.suppliers); return visibleSuppliers_(user); }),
  'supplier.save':    r_('suppliers', supplierSave_, true),
  'customers.import': r_('customers', function (p, u) { return partyImport_(p, u, 'customer'); }, true),
  'suppliers.import': r_('suppliers', function (p, u) { return partyImport_(p, u, 'supplier'); }, true),
  'supplier.statement': r_('suppliers', supplierStatement_),
  'supplier.payment': r_('suppliers', supplierPayment_, true),
  'supplier.payments': r_('suppliers', supplierPaymentsList_),
  'supplier.payment_edit': r_('suppliers', supplierPaymentEdit_, true),
  'supplier.rebate':  r_('suppliers', supplierRebate_, true),
  'rebate.options':   r_('suppliers', rebateOptions_),
  'rebate.promise':   r_('suppliers', rebatePromise_, true),
  'rebate.promise.cancel': r_('suppliers', rebatePromiseCancel_, true),
  'adjust.options':   r_(null, adjustOptions_),
  'adjust.list':      r_(null, adjustList_),
  'ledger.adjust':    r_(null, ledgerAdjust_, true),
  'ledger.report':    r_(null, ledgerReport_),

  'accounts.list':    r_('accounts', function (p, u) { return visibleAccounts_(u); }),
  'account.save':     r_('accounts', accountSave_, true),
  'account.delete':   r_('accounts', accountDelete_, true),
  'account.entry':    r_('accounts', accountEntry_, true),
  'account.ledger':   r_('accounts', accountLedger_),

  'purchase.check_serials': r_('purchase', purchaseCheckSerials_),
  'purchase.create':  r_('purchase', purchaseCreate_, true),
  'purchase.detail':  r_('purchase', purchaseDetail_),
  'purchase.warranty': r_('purchase', purchaseWarranty_, true),
  'purchase.edit':    r_('purchase', purchaseEdit_, true),
  'purchases.list':   r_('purchase', purchasesList_),
  'po.list':          r_('purchase', poList_),
  'po.detail':        r_('purchase', poDetail_),
  'po.save':          r_('purchase', poSave_, true),
  'po.cancel':        r_('purchase', poCancel_, true),
  'purchases.details': r_('purchase', purchasesDetails_),
  'preturn.create':   r_('purchase', preturnCreate_, true),
  'preturns.list':    r_('purchase', preturnsList_),

  'pos.product_history': r_('pos', function (p, u) { return productHistory_(p, u, true); }),
  'pos.supplier_warranty': r_('pos', posSupplierWarranty_),
  'sale.create':      r_('pos', function (p, u) { shiftGate_(u); return saleCreate_(p, u); }, true),
  'orders.list':      r_('pos', ordersList_),
  'courier.challan.save': r_('pos', orderChallanSave_, true),
  'courier.manual.save': r_('pos', function (p, u) { return manualCourierSave_(p, u, false); }, true),
  'courier.manual.paid': r_('pos', function (p, u, token, approvalPreview) { need_(u, 'expenses'); return manualCourierSave_(p, u, true, approvalPreview); }, true),
  'order.save':       r_('pos', orderSave_, true),
  'order.confirm':    r_('pos', orderConfirm_, true),
  'order.ship':       r_('pos', orderShip_, true),
  'order.deliver':    r_('pos', orderDeliver_, true),
  'order.settle':     r_('pos', function (p, u) { need_(u, 'customers'); return orderSettle_(p, u); }, true),
  'order.return':     r_('pos', orderReturn_, true),
  'order.cancel':     r_('pos', orderCancel_, true),
  'courier.call':     r_(null, courierCall_, true),
  'courier.reset':    r_('pos', courierReset_, true),
  'sale.detail':      r_('pos', saleDetail_),
  'sale.vat':         r_('pos', saleVatSet_, true),
  'sale.edit':        r_('pos', function (p, u) { return stripCost_(saleEdit_(p, u), u); }, true),
  'sales.details':    r_('pos', function (p, u) { var ids = Array.isArray(p.ids) ? p.ids : []; if (ids.length > 200) fail_('Export at most 200 invoices per request; use batched export'); if (!ids.length) fail_('Select at least one invoice'); return ids.map(function (id) { return saleDetail_({ id: id }, u); }); }),
  'sales.list':       r_('pos', salesList_),
  'sreturn.create':   r_('sales.return', function (p, u) { return stripCost_(sreturnCreate_(p, u), u); }, true),
  'sale.exchange':    r_('sales.return', function (p, u) { return stripCost_(saleExchange_(p, u), u); }, true),
  'sreturns.list':    r_('sales.return', function (p, u) { return stripCost_(sreturnsList_(p, u), u); }),

  'expense.create':   r_('expenses', expenseCreate_, true),
  'expense.recurring':        r_('expenses', recurringList_),
  'expense.recurring.save':   r_('expenses', recurringSave_, true),
  'expense.limit':            r_('expenses', function (p) { return expenseLimitInfo_(p); }),
  'expense.recurring.record': r_('expenses', recurringRecord_, true),
  'expense.update':   r_('expenses', expenseUpdate_, true),
  'expense.categories': r_('expenses', expenseCategoriesSave_, true),
  'expense.categories.usage': r_('expenses', expenseCategoryUsage_),
  'expenses.list':    r_('expenses', expensesList_),

  'reverse':          r_('cancel', reverse_, true),

  'warranty.lookup':  r_('warranty', warrantyLookup_),
  'claim.create':     r_('warranty', function (p, u) { return stripCost_(claimCreate_(p, u), u); }, true),
  'claim.update':     r_('warranty', function (p, u) { return stripCost_(claimUpdate_(p, u), u); }, true),
  'claims.list':      r_('warranty', function (p, u) { return stripCost_(claimsList_(p), u); }),
  'claim.restock':    r_('warranty', function (p, u) { return stripCost_(claimRestock_(p, u), u); }, true),
  'repairs.meta':     r_('repairs', repairsMeta_),
  'repairs.list':     r_('repairs', repairsList_),
  'repair.get':       r_('repairs', repairGet_),
  'repair.save':      r_('repairs', repairSave_, true),
  'repair.status':    r_('repairs', repairStatus_, true),
  'repair.deliver':   r_('repairs', repairDeliver_, true),
  'repair.cancel':    r_('repairs', repairCancel_, true),
  'repair.seen':      r_('repairs', repairSeen_, true),
  'services.meta':    r_('service', servicesMeta_),
  'services.list':    r_('service', servicesList_),
  'service.get':      r_('service', serviceGet_),
  'service.save':     r_('service', serviceSave_, true),
  'service.status':   r_('service', serviceStatus_, true),
  'service.complete': r_('service', serviceComplete_, true),
  'service.cancel':   r_('service', serviceCancel_, true),
  'service.type.save': r_('service', serviceTypeSave_, true),
  'service.type.delete': r_('service', serviceTypeDelete_, true),

  'history':          r_(null, function (p, u) { return stripCost_(itemHistory_(p, u), u); }),
  'history.doc':      r_(null, function (p, u) { return stripCost_(historyDoc_route_(p, u), u); }),
  'dashboard':        r_(null, dashboard_),
  'reports':          r_('reports', reports_),
  'commission.get':   r_(null, commissionGet_),
  'warranty.ending':  r_('warranty', warrantyEndingList_),
  'warranty.remind':  r_('warranty', warrantyRemind_, true),
  'hr.month':         r_('staff_salary', hrMonthView_),
  'hr.attendance':    r_('staff_salary', hrAttSave_, true),
  'hr.attendance.fill': r_('staff_salary', hrAttFill_, true),
  'hr.setup':         r_('staff_salary', hrSetupSave_, true),
  'hr.adjust':        r_('staff_salary', hrAdjust_, true),
  'hr.pay':           r_('staff_salary', hrPay_, true),
  'hr.pay.all':       r_('staff_salary', hrPayAll_, true),
  'hr.slip':          r_(null, hrSlip_),
  'hr.mine':          r_(null, hrMine_),
  'commission.save':  r_(null, commissionSave_, true),
  'party.card':       r_(null, partyCard_),
  'profit.report':    r_('reports', profitReport_),

  'users.list':       r_('users', usersList_),
  'user.save':        r_('users', userSave_, true),
  'user.activity':    r_('users', userActivityInfo_),
  'users.limit':      r_('users', userLimitInfo_),
  'user.delete':      r_('users', userDelete_, true),
  'rolePerms.save':   r_('users', rolePermsSave_, true),
  'settings.get':     r_(null, settingsGet_),
  'settings.save':    r_('settings', settingsSave_, true),
  // Not journaled (it empties every table); runs under the script lock after recovery. Administrator account only.
  'database.reset':   r_('settings', databaseReset_, false),
  'database.info':    r_('settings', databaseInfo_, false),
  'database.export':  r_('settings', databaseExport_, false),
  'database.restore': r_('settings', databaseRestore_, false),
  'sale.link':        r_('pos', saleLink_, true),
  'campaign.list':    r_('campaign', campaignList_),
  'campaign.save':    r_('campaign', campaignSave_, true),
  'sms.test':         r_('settings', smsTest_),
  'sms.balance':      r_('settings', smsBalance_),
  'summary.preview':  r_('settings', summaryPreview_),
  'summary.send':     r_('settings', summarySend_, true),
  'customer.remind':  r_('customers', dueReminder_, true),
  'sms.log':          r_('settings', smsLog_)
};

function doGet() {
  return json_({ ok: true, data: { app: 'Karvio', version: APP_VERSION, message: 'Karvio API is running. Send POST requests (text/plain JSON body).' } });
}

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'Invalid JSON body' }); }
  try {
    // Own routes only: 'constructor', 'toString' … are unknown actions, not inherited functions.
    var route = typeof req.action === 'string' && Object.prototype.hasOwnProperty.call(ROUTES, req.action) ? ROUTES[req.action] : null;
    if (!route) fail_('Unknown action: ' + req.action);
    var user = null, info = null;
    var run = function () {
      _branch = ''; _reqUser = null; _creditOk = !!(req.payload && req.payload.credit_override === true);
      if (!route.public) { user = authUser_(req.token); need_(user, route.perm); if (req.action !== 'logout') branchClosedFail_(user); _reqUser = user; _branch = branchFor_(user, req.branch); }
      if (route.write) {
        info = requestInfo_(req, user);
        var saved = info && findReceipt_(info.key);
        if (saved) {
          if (saved.meta.payload !== info.payload) fail_('This request ID was already used with different data. Start a new operation.');
          // Saved while working in another branch: say so instead of showing that branch's document as if it were made here.
          if (saved.meta.branch !== undefined && String(saved.meta.branch || '') !== String(_branch || '')) fail_('This was already saved in ' + (saved.meta.branch ? branchName_(saved.meta.branch) : 'the shop before branches') + '. Switch to that branch to see it, or start a new one here.');
          return saved.data;
        }
      }
      // Work an admin must approve first (Users & Roles → Approvals): checked in full, then held — nothing is saved.
      var kind = user && APPROVAL_ROUTE[req.action];
      var result = kind && approvalNeeded_(user, kind) ? approvalHold_(kind, req, route, user) : route.fn(req.payload || {}, user, req.token);
      branchFlush_();
      return result;
    };
    var data;
    if (route.noLock) data = run();
    // Sign-in only reads Users; without an unfinished transaction it needs no lock.
    else if (route.lockIfDirty && journalClean_()) { _mem = {}; data = run(); }
    // Reads acquire the same lock and recover unfinished commits before exposing business data.
    else data = withLock_(run, route.write, function () { return info; }, route.public ? 5000 : 0);
    return json_({ ok: true, data: data });
  } catch (err) {
    var msg = String(err && err.message ? err.message : err);
    return json_({ ok: false, error: msg.replace(/^Error:\s*/, ''), auth: msg.indexOf('AUTH:') === 0, retryable: !!err.retryable, uncertain: !!err.uncertain });
  }
}

