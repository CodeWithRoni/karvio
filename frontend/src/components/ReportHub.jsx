import { useState } from 'react';
import { shopStorageKey } from '../lib/shopStorage';
import { addDays, fdate, money, qty } from '../lib/format';
import { Btn, useApi } from './ui';

const GROUPS = [
  ['Sales & Service', ['sales', 'service_sales', 'sales_returns', 'daily_summary', 'product_sales', 'below_cost']],
  ['Stock & Warranty', ['stock_summary', 'slow_stock', 'warranty']],
  ['Purchase & Supplier', ['purchases', 'purchase_returns', 'supplier_prices', 'supplier_rebates']],
  ['Accounts & Dues', ['payment_methods', 'expenses', 'due_collections', 'supplier_payments', 'aging', 'individual', 'profit_loss', 'balance_sheet']],
  ['Staff', ['staff', 'commission']],
  ['Orders & Courier', ['online_orders', 'courier']]
];

export function useReportPreferences() {
  const key = shopStorageKey('karvio_reports');
  const [prefs, setPrefs] = useState(() => {
    try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
  });
  return [prefs, (next) => {
    setPrefs(next);
    try { if (key) localStorage.setItem(key, JSON.stringify(next)); } catch { /* session preferences still work */ }
  }];
}

export function ReportDirectory({ reports, favorites, onFavorite, onOpen }) {
  const [query, setQuery] = useState('');
  const matches = reports.filter(([, label]) => query.trim().toLowerCase().split(/\s+/).every((word) => label.toLowerCase().includes(word)))
    .sort((a, b) => a[1].localeCompare(b[1]));
  const known = new Set(GROUPS.flatMap(([, ids]) => ids));
  const sections = [...GROUPS, ['Other reports', reports.map(([id]) => id).filter((id) => !known.has(id))]];
  const pinned = matches.filter(([id]) => favorites.includes(id));
  return (
    <section className="report-directory" aria-label="Browse reports">
      <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search reports by name" aria-label="Search reports by name"
        onKeyDown={(e) => { if (e.key === 'Enter' && matches.length) onOpen(matches[0][0]); }} />
      {pinned.length > 0 && <div className="report-favorites"><h2>Favorites</h2><div>{pinned.map(([id, label]) => <Btn key={id} onClick={() => onOpen(id)}>{label}</Btn>)}</div></div>}
      <div className="report-groups">
        {sections.map(([name, ids]) => {
          const rows = matches.filter(([id]) => ids.includes(id));
          return rows.length > 0 && <section className="card report-group" key={name}><h2>{name}</h2>
            <ul>{rows.map(([id, label]) => <li key={id}>
              <button type="button" className="report-entry" onClick={() => onOpen(id)}>{label}</button>
              <button type="button" className="report-star" aria-label={`Favorite: ${label}`} aria-pressed={favorites.includes(id)} onClick={() => onFavorite(id)}>{favorites.includes(id) ? '★' : '☆'}</button>
            </li>)}</ul>
          </section>;
        })}
      </div>
      {!matches.length && <p className="muted">No reports match your search.</p>}
    </section>
  );
}

function Metric({ label, value, children }) {
  return <div className="card report-metric"><span>{label}</span><strong>{value}</strong>{children}</div>;
}

function priorPeriod({ from, to }) {
  if (!from || !to) return null;
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  return days > 0 ? { from: addDays(from, -days), to: addDays(from, -1) } : null;
}

function dailyTotals(rows, dateKey) {
  const totals = new Map();
  for (const row of rows) {
    if (row.status && row.status !== 'active') continue;
    const date = row[dateKey];
    if (date) totals.set(date, (totals.get(date) || 0) + Number(row.total || 0));
  }
  return totals;
}

function SalesTrend({ range, previous, currentRows, priorRows }) {
  const days = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86400000) + 1;
  if (!(days > 0 && days <= 31)) return null;
  const current = dailyTotals(currentRows, 'date');
  const prior = dailyTotals(priorRows, 'period');
  const points = Array.from({ length: days }, (_, i) => {
    const date = addDays(range.from, i), oldDate = previous && addDays(previous.from, i);
    return { date, oldDate, value: current.get(date) || 0, old: prior.get(oldDate) || 0 };
  });
  const max = Math.max(1, ...points.flatMap((p) => [p.value, p.old]));
  return <section className="card report-trend" aria-label="Sales trend">
    <h2>Sales trend</h2>
    <p className="muted">{fdate(range.from)} – {fdate(range.to)}{previous && <> · Previous {fdate(previous.from)} – {fdate(previous.to)}</>}</p>
    <div className="report-bars" aria-hidden="true">{points.map((p) => <div key={p.date} title={`${fdate(p.date)} · ${money(p.value)}${p.oldDate ? ` | ${fdate(p.oldDate)} · ${money(p.old)}` : ''}`}>
      <i style={{ height: `${Math.max(0, p.value / max) * 100}%` }} />
      {previous && <i style={{ height: `${Math.max(0, p.old / max) * 100}%` }} />}
    </div>)}</div>
    <details><summary>Daily totals</summary><ul>{points.map((p) => <li key={p.date}>{fdate(p.date)} · {money(p.value)}{p.oldDate && <> · Previous {money(p.old)}</>}</li>)}</ul></details>
  </section>;
}

export function SalesOverview({ report, payload, canCost, invoiceView, dueOnly, onDue, onService, refresh }) {
  const [compare, setCompare] = useState(false);
  const previous = payload.status === 'cancelled' ? null : priorPeriod(payload);
  const showPrevious = compare && !!previous;
  const prior = useApi('reports', { ...payload, ...previous, group: 'daily' }, [refresh], { skip: !showPrevious });
  const totals = report.totals || {};
  const previousTotal = prior.data?.totals?.total;
  const change = showPrevious && !prior.loading && !prior.error && previousTotal > 0 ? ((totals.total - previousTotal) / previousTotal * 100).toFixed(1) : null;
  const active = payload.status !== 'cancelled';
  const showService = active && !payload.customer_id && !payload.vat_only;
  const service = useApi('reports', { type: 'service_sales', from: payload.from, to: payload.to }, [refresh], { skip: !showService });
  const serviceRows = showService && !service.loading && !service.error ? service.data?.rows : null;
  const serviceMetric = canCost ? 'profit' : 'net';
  return <section className="report-overview" aria-label="Sales summary">
    <div className="report-metrics">
      <Metric label={active ? 'Invoice sales' : 'Cancelled invoice total'} value={money(totals.total || 0)}>
        {change !== null && <small>{Number(change) > 0 ? '+' : ''}{change}% vs previous period</small>}
      </Metric>
      {invoiceView && active && totals.total_received != null
        ? <Metric label="Total Received" value={money(totals.total_received)}>
            <small>Paid at sale {money(totals.paid || 0)} · Collected later {money(totals.collected_later || 0)}</small>
          </Metric>
        : <Metric label="Paid at sale" value={money(totals.paid || 0)} />}
      <Metric label="Outstanding due" value={money(totals.due_now || 0)}>
        {invoiceView && <Btn size="sm" aria-pressed={dueOnly} onClick={onDue}>{dueOnly ? 'Show all invoices' : 'View due invoices'}</Btn>}
      </Metric>
      {canCost && <Metric label="Invoice profit" value={money(totals.profit || 0)}><Btn size="sm" onClick={onService}>Service report</Btn></Metric>}
    </div>
    {previous && <div className="report-compare">
      <Btn size="sm" aria-pressed={showPrevious} onClick={() => setCompare((x) => !x)}>{showPrevious ? 'Hide comparison' : 'Compare with previous period'}</Btn>
      {showPrevious && <span className="muted">{fdate(previous.from)} – {fdate(previous.to)} · {prior.loading ? 'Loading…' : prior.error ? 'Comparison unavailable' : money(previousTotal || 0)}</span>}
    </div>}
    <div className="report-insights">
      {active && invoiceView && <SalesTrend range={payload} previous={showPrevious && !prior.loading && !prior.error ? previous : null} currentRows={report.rows || []} priorRows={prior.data?.rows || []} />}
      {serviceRows && <section className="card report-trend">
        <h2>{canCost ? 'Service profit' : 'Net service revenue'}</h2>
        <p className="report-service-total">{money(service.data.totals?.[serviceMetric] || 0)}</p>
        <ul className="report-service-list">{[...serviceRows].sort((a, b) => (b[serviceMetric] || 0) - (a[serviceMetric] || 0)).slice(0, 3).map((row, i) => <li key={row.product_id || i}><span>{row.product || row.name}</span><b>{money(row[serviceMetric] || 0)}</b></li>)}</ul>
        <Btn size="sm" onClick={onService}>Open Service report</Btn>
      </section>}
    </div>
  </section>;
}

export function StockOverview({ report, canCost, onStockFilter, onWarranty }) {
  const units = report.quantities || [];
  const amounts = (field) => units.filter((u) => u[field] != null).map((u) => `${qty(u[field])} ${u.unit}`).join(' · ') || '—';
  const lots = report.quantity_scope === 'lots';
  return <div className="report-metrics report-stock-metrics">
    <Metric label={lots ? 'Remaining lot quantity' : 'Available stock'} value={amounts(lots ? 'stock' : 'available')} />
    {!lots && canCost && <Metric label="Stock value at cost" value={money(report.totals?.cost || 0)} />}
    <Metric label="Supplier warranty expiring" value={amounts('expiring')}><Btn size="sm" onClick={onWarranty}>View lots due in 30 days</Btn></Metric>
    <Metric label="Stock without recent sales" value="3 months"><Btn size="sm" onClick={onStockFilter}>View matching stock</Btn></Metric>
  </div>;
}
