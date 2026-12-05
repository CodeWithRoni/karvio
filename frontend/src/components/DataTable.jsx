import { useEffect, useMemo, useState } from 'react';
import { money, fdate, qty as fqty } from '../lib/format';
import { exportExcel, exportPdf, printTable } from '../lib/export';
import { Empty } from './ui';
import { Bone } from './Skeleton';
import { Pager, DEFAULT_PAGE_SIZE } from './Pager';
import { isChunkError, isReloading, reloadForUpdate } from '../lib/chunkReload';

/**
 * Dense data table with search, sort, pagination and Excel / PDF / Print export.
 * columns: [{ key, label, type: 'text'|'money'|'num'|'date', render?(row), value?(row), sum?, total?(rows), className? }]
 * selectable: tick rows; Excel / PDF / Print then export only the ticked rows.
 * docExport: { excel(rows), pdf(rows), print(rows) } — full documents (e.g. invoices) for the ticked rows.
 * docAll: use docExport for the whole (filtered) table when nothing is ticked, too.
 */
export default function DataTable({ columns, rows, loading, title = 'Export', exportable = true, searchable = true, onRowClick, empty, totals: totalsProp, toolbar, rowClass, selectable = exportable, docExport, docAll = false, keepOrder = false, sumFilter, selectionActions }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(() => new Set());
  useEffect(() => { setSel(new Set()); }, [rows]);
  const [sort, setSort] = useState(null);
  const sortColumn = sort && columns.find((c) => c.key === sort.key && !c.noSort);
  useEffect(() => { if (sort && !sortColumn) setSort(null); }, [sort, sortColumn]);
  // the column the table is ordered by when nobody picked one: Date / Period / Time, newest first (keepOrder = as given)
  const autoCol = keepOrder ? null : columns.find((c) => !c.noSort && (c.key === 'date' || c.key === 'period' || c.key === 'ts'));
  const [page, setPage] = useState(0);
  const [exporting, setExporting] = useState(false);
  // Every table opens with 20 rows per page; the size can be changed under the table (20 / 50 / 100 / custom).
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const download = async (fn) => {
    if (exporting) return;
    setExporting(true);
    try { await fn(); }
    catch (e) { if (isReloading() || (isChunkError(e) && reloadForUpdate())) return; const { useStore } = await import('../lib/store'); useStore.getState().toast(`Export failed: ${e.message}`, 'err'); }
    finally { setExporting(false); }
  };

  const filtered = useMemo(() => {
    let r = rows || [];
    if (q) {
      const ql = q.toLowerCase();
      r = r.filter((row) => columns.some((c) => String(c.value ? c.value(row) : row[c.key] ?? '').toLowerCase().includes(ql)));
    }
    if (!sortColumn && autoCol) {
      // Newest first by default: the date column, descending (a table that comes oldest-first is turned round,
      // so rows of the same day are newest first too; created_at / time break the remaining ties).
      const k = autoCol.key, d = (row) => String(row?.[k] ?? ''), t = (row) => String(row?.created_at || row?.time || '');
      const asc = r.length > 1 && d(r[0]) + t(r[0]) < d(r[r.length - 1]) + t(r[r.length - 1]);
      r = (asc ? [...r].reverse() : [...r]).sort((a, b) => d(b).localeCompare(d(a)) || t(b).localeCompare(t(a)));
    }
    if (sortColumn) {
      const c = sortColumn;
      const get = (row) => (c.value ? c.value(row) : row[c.key]);
      const numeric = c.type === 'money' || c.type === 'num';
      r = [...r].sort((a, b) => {
        const x = get(a), y = get(b);
        const d = numeric ? (Number(x) || 0) - (Number(y) || 0) : String(x ?? '').localeCompare(String(y ?? ''), undefined, { numeric: true });
        return sort.dir * d;
      });
    }
    return r;
  }, [rows, q, sort, sortColumn, columns, autoCol]);

  const totals = useMemo(() => {
    if (totalsProp !== undefined && !q) return totalsProp;
    if (!columns.some((c) => c.sum)) return null;
    const t = {};
    columns.forEach((c) => { if (c.sum) t[c.key] = c.total ? c.total(filtered.filter((r) => !sumFilter || sumFilter(r))) : filtered.filter((r) => !sumFilter || sumFilter(r)).reduce((a, r) => a + (Number(c.value ? c.value(r) : r[c.key]) || 0), 0); });
    return t;
  }, [filtered, columns, totalsProp, sumFilter, q]);

  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const cur = Math.min(page, pages - 1);
  const slice = filtered.slice(cur * pageSize, cur * pageSize + pageSize);
  const expCols = columns.filter((c) => !c.noExport);
  const picked = filtered.filter((r) => sel.has(r));
  const allOnPage = slice.length > 0 && slice.every((r) => sel.has(r));
  const toggle = (r) => setSel((s0) => { const s1 = new Set(s0); if (s1.has(r)) s1.delete(r); else s1.add(r); return s1; });
  const togglePage = () => setSel((s0) => { const s1 = new Set(s0); slice.forEach((r) => (allOnPage ? s1.delete(r) : s1.add(r))); return s1; });
  // Ticked rows win; with nothing ticked the whole (filtered) table is exported.
  const outRows = picked.length ? picked : filtered;
  const outTotals = picked.length && totals ? Object.fromEntries(Object.keys(totals).map((k) => { const c = columns.find((x) => x.key === k); return [k, c?.total ? c.total(picked.filter((r) => !sumFilter || sumFilter(r))) : picked.filter((r) => !sumFilter || sumFilter(r)).reduce((a, r) => a + (Number(c && c.value ? c.value(r) : r[k]) || 0), 0)]; })) : totals;
  const run = (kind) => {
    if ((picked.length || docAll) && docExport && docExport[kind]) return download(() => docExport[kind](picked.length ? picked : filtered));
    if (kind === 'excel') return download(() => exportExcel(title, expCols, outRows, outTotals));
    if (kind === 'pdf') return download(() => exportPdf(title, expCols, outRows, outTotals));
    return download(() => printTable(title, expCols, outRows, outTotals));
  };

  const fmt = (c, row) => {
    if (c.render) return c.render(row);
    const v = c.value ? c.value(row) : row[c.key];
    if (v === undefined || v === null || v === '') return '';
    if (c.type === 'money') return money(v, false, c.precision);
    if (c.type === 'num') return fqty(v);
    if (c.type === 'date') return fdate(v);
    return String(v);
  };

  return (
    <div className={`dt ${selectable ? 'dt-sel' : ''}`}>
      {(searchable || exportable || toolbar) && (
        <div className="dt-bar">
          {searchable && <input className="dt-search" type="search" placeholder="Search this table" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} aria-label="Search table" />}
          <div className="dt-tools">
            {toolbar}
            {/* Extra buttons for the ticked rows, e.g. "Delete selected" (the page decides what they do). */}
            {selectionActions && picked.length > 0 && selectionActions(picked, () => setSel(new Set()))}
            {exportable && selectable && <span className="muted dt-selinfo">{picked.length ? <>{picked.length} selected <button className="link" onClick={() => setSel(new Set())}>Clear</button></> : 'Tick rows to export only those'}</span>}
            {exportable && (
              <div className="seg" role="group" aria-label="Export">
                <button disabled={exporting} onClick={() => run('excel')} title={picked.length ? 'Excel of the selected rows' : 'Download Excel'}>Excel</button>
                <button disabled={exporting} onClick={() => run('pdf')} title={picked.length ? 'PDF of the selected rows' : 'Download PDF'}>{exporting ? 'Preparing…' : 'PDF'}</button>
                <button disabled={exporting} onClick={() => run('print')} title={picked.length ? 'Print the selected rows' : 'Print'}>Print</button>
              </div>
            )}
          </div>
        </div>
      )}
      <div className="dt-scroll">
        <table>
          <thead>
            <tr>
              {selectable && <th style={{ width: 36 }}><input type="checkbox" className="dt-check" checked={allOnPage} onChange={togglePage} aria-label="Select all rows on this page" /></th>}
              {columns.map((c) => (
                <th key={c.key} className={`${c.type === 'money' || c.type === 'num' ? 'r' : ''} ${c.className || ''}`}
                  aria-sort={sort?.key === c.key ? (sort.dir > 0 ? 'ascending' : 'descending') : !sort && autoCol?.key === c.key ? 'descending' : undefined}>
                  {c.noSort ? c.label : (
                    <button onClick={() => setSort((s) => (s?.key === c.key ? (s.dir > 0 ? { key: c.key, dir: -1 } : null) : { key: c.key, dir: 1 }))}>
                      {c.label}{sort?.key === c.key ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}{!sort && autoCol?.key === c.key && <span className="dt-auto" aria-hidden="true" title="Newest first"> ▼</span>}
                    </button>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {/* First load: grey placeholder rows shaped like the table, instead of a blank box. */}
            {loading && !rows.length && Array.from({ length: 6 }, (_, r) => (
              <tr key={`sk${r}`} className="sk-row" aria-hidden="true">{selectable && <td><Bone w={14} h={14} r={4} /></td>}{columns.map((c, i) => <td key={c.key}><Bone w={['72%', '55%', '86%', '48%', '64%'][(r + i) % 5]} style={c.type === 'money' || c.type === 'num' ? { marginLeft: 'auto', width: '50%' } : undefined} /></td>)}</tr>
            ))}
            {slice.map((row, i) => (
              <tr key={row.id || i} onClick={onRowClick ? () => onRowClick(row) : undefined} className={`${onRowClick ? 'click' : ''} ${rowClass ? rowClass(row) : ''} ${sel.has(row) ? 'picked' : ''}`}
                tabIndex={onRowClick ? 0 : undefined} onKeyDown={onRowClick ? (e) => e.key === 'Enter' && onRowClick(row) : undefined}>
                {selectable && <td className="dt-cbx" onClick={(e) => e.stopPropagation()}><input type="checkbox" className="dt-check" checked={sel.has(row)} onChange={() => toggle(row)} aria-label="Select row" /></td>}
                {columns.map((c) => <td key={c.key} data-label={typeof c.label === 'string' ? c.label : undefined} className={`${c.type === 'money' || c.type === 'num' ? 'r num' : ''} ${c.className || ''}`}>{fmt(c, row)}</td>)}
              </tr>
            ))}
          </tbody>
          {totals && filtered.length > 0 && (
            <tfoot>
              <tr>{selectable && <td className="dt-cbx" />}{columns.map((c, i) => <td key={c.key} data-label={i === 0 || typeof c.label !== 'string' ? undefined : c.label} data-empty={i !== 0 && totals[c.key] === undefined ? '' : undefined} className={c.type === 'money' || c.type === 'num' ? 'r num' : ''}>{i === 0 ? 'Total' : totals[c.key] !== undefined ? (typeof totals[c.key] === 'string' ? totals[c.key] : c.type === 'money' ? money(totals[c.key], false) : fqty(totals[c.key])) : ''}</td>)}</tr>
            </tfoot>
          )}
        </table>
        {loading && !rows.length && <span className="sr-only" role="status">Loading…</span>}
        {!loading && !filtered.length && (q ? <Empty icon="search" title="No rows match your search">Try fewer words, or clear the search box.</Empty> : (empty || <Empty title="No records for this view">Change the dates or filters above to see more.</Empty>))}
      </div>
      <Pager page={cur} pageSize={pageSize} total={filtered.length} onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(0); }} />
    </div>
  );
}
