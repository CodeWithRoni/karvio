// Excel / PDF / Print exports shared by every table and report.
import { useStore } from './store';
import { money, fdate } from './format';
import { logoImg } from './qr';
import bengaliRegular from '@fontsource/hind-siliguri/files/hind-siliguri-bengali-400-normal.woff2?url';
import bengaliBold from '@fontsource/hind-siliguri/files/hind-siliguri-bengali-600-normal.woff2?url';

export const printFonts = `@font-face{font-family:'Hind Siliguri';font-weight:400;src:url('${bengaliRegular}')}@font-face{font-family:'Hind Siliguri';font-weight:600 900;src:url('${bengaliBold}')}`;

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function cell(col, row) {
  const v = col.value ? col.value(row) : row[col.key];
  if (v === undefined || v === null) return '';
  if (col.type === 'money') return money(v, false, col.precision);
  if (col.type === 'date') return fdate(v);
  return String(v);
}
function rawCell(col, row) {
  const v = col.value ? col.value(row) : row[col.key];
  if (col.type === 'money' || col.type === 'num') return Number(v) || 0;
  if (col.type === 'date') return v ? String(v).slice(0, 10) : '';
  return v ?? '';
}
const fileBase = (title, meta = {}) => slug([slug(readable(title)) || 'report', meta.period].filter(Boolean).join(' '));
function slug(s) { return String(s || 'export').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }

/* ---------- Report header shared by Print, PDF and Excel ----------
 * meta: { period, filters: [text], summary: [[label, value]], isOut(row) → cancelled / not counted, note }
 * Rows may carry __kind 'section' (a heading line across the table) or 'strong' (a bold subtotal) and __indent. */
const isNum = (c) => c.type === 'money' || c.type === 'num';
const ISO = /\b(\d{4}-\d{2}-\d{2})\b/g;
/** Titles read like the rest of the app: 19 Dec 2026, and an en dash instead of an arrow (PDF fonts have no arrow). */
export const readable = (t) => String(t || '').replace(ISO, (d) => fdate(d)).replace(/\s*(→|->)\s*/g, ' – ');
const metaOf = (m) => (typeof m === 'string' ? { filters: m ? [m] : [] } : m || {});
const who = () => { const u = useStore.getState().user || {}; return u.name || u.username || ''; };
const printedLine = () => `Printed ${new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}${who() ? ` by ${who()}` : ''}`;
const metaLines = (meta) => [meta.period ? (/^(\d|All dates|Start)/.test(readable(meta.period)) ? `Period: ${readable(meta.period)}` : readable(meta.period)) : '', ...(meta.filters || []).filter(Boolean).map(readable)].filter(Boolean);
// Columns that hold numbers / codes / dates should not break across lines.
const noWrap = (c) => c.type === 'date' || isNum(c) || /(^|_)(no|ref|invoice|receipt|date|sku|phone|code)$|^(invoice|ref_no|return_no|receipt|sku|phone|date)/i.test(c.key || '');
const countLine = (rows, meta) => { const out = meta.isOut ? rows.filter((r) => !r.__kind && meta.isOut(r)).length : 0, n = rows.filter((r) => r.__kind !== 'section').length; return `${n} ${n === 1 ? 'row' : 'rows'}${out ? ` · ${out} cancelled (struck through, not in the totals)` : ''}`; };
const totalText = (totals, c) => (totals[c.key] === undefined ? '' : typeof totals[c.key] === 'string' ? totals[c.key] : money(totals[c.key], false, c.precision));

function headerHtml(title, meta) {
  const s = useStore.getState().settings;
  const lines = metaLines(meta);
  return `<div class="rp-head"><div class="rp-shop">${logoImg(s, 'rp-logo')}<div><b>${esc(s.shop_name || 'Karvio')}</b>${s.shop_address ? `<div>${esc(s.shop_address)}</div>` : ''}${shopContacts(s) ? `<div>${shopContacts(s)}</div>` : ''}</div></div>
    <div class="rp-title"><h1>${esc(readable(title))}</h1>${lines.map((l) => `<div>${esc(l)}</div>`).join('')}<div class="rp-when">${esc(printedLine())}</div></div></div>
    ${(meta.summary || []).length ? `<div class="rp-sum">${meta.summary.map(([k, v]) => `<div><small>${esc(k)}</small><b>${esc(v)}</b></div>`).join('')}</div>` : ''}`;
}
const REPORT_CSS = `
  .rp-head{display:flex;justify-content:space-between;align-items:flex-start;gap:18px;border-bottom:2px solid #000;padding-bottom:8px;margin-bottom:10px}
  .rp-shop{display:flex;gap:10px;align-items:center}.rp-logo{max-height:46px;max-width:120px;object-fit:contain}
  .rp-shop b{font-size:16px;color:#000}.rp-shop div{font-size:10px;color:#222}
  .rp-title{text-align:right}.rp-title h1{font-size:15px;margin:0 0 2px;color:#000}.rp-title div{font-size:10.5px;color:#111}.rp-title .rp-when{color:#444;font-size:9.5px}
  .rp-sum{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 10px}.rp-sum div{border:1px solid #999;border-radius:5px;padding:4px 10px;min-width:110px}
  .rp-sum small{display:block;font-size:9.5px;color:#333}.rp-sum b{font-size:13px;color:#000}
  .rp-table{width:100%;border-collapse:collapse}.rp-table th,.rp-table td{border:1px solid #9aa3ae;padding:4px 6px;text-align:left;vertical-align:top;color:#000}
  .rp-table th{background:#e6eaf0;font-weight:700;font-size:10.5px}.rp-table .r{text-align:right}.rp-table .nw{white-space:nowrap}
  .rp-table tr{break-inside:avoid;page-break-inside:avoid}.rp-table thead{display:table-header-group}
  .rp-table tr.out td{color:#777;text-decoration:line-through}
  .rp-table tr.sec td{background:#f1f3f6;font-weight:800;text-transform:uppercase;font-size:10px;letter-spacing:.03em}
  .rp-table tr.strong td{font-weight:800}.rp-table tfoot td{font-weight:800;background:#eef1f5;border-top:2px solid #000}
  .rp-count{margin-top:6px;font-size:10px;color:#333}
  *{-webkit-print-color-adjust:exact;print-color-adjust:exact}`;
function tableHtml(columns, rows, totals, meta) {
  const head = columns.map((c) => `<th class="${isNum(c) ? 'r ' : ''}${noWrap(c) ? 'nw' : ''}">${esc(c.label)}</th>`).join('');
  const body = rows.map((r) => {
    if (r.__kind === 'section') return `<tr class="sec"><td colspan="${columns.length}" style="padding-left:${6 + 12 * (r.__indent || 0)}px">${esc(r.__label ?? cell(columns[0], r))}</td></tr>`;
    const cls = [meta.isOut && meta.isOut(r) ? 'out' : '', r.__kind === 'strong' ? 'strong' : ''].filter(Boolean).join(' ');
    return `<tr${cls ? ` class="${cls}"` : ''}>${columns.map((c, i) => `<td class="${isNum(c) ? 'r ' : ''}${noWrap(c) ? 'nw' : ''}"${i === 0 && r.__indent ? ` style="padding-left:${6 + 12 * r.__indent}px"` : ''}>${esc(cell(c, r))}</td>`).join('')}</tr>`;
  }).join('');
  const foot = totals ? `<tfoot><tr>${columns.map((c, i) => `<td class="${isNum(c) ? 'r nw' : ''}">${i === 0 ? 'Total' : esc(totalText(totals, c))}</td>`).join('')}</tr></tfoot>` : '';
  return `<table class="rp-table"><thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="${columns.length}">No data</td></tr>`}</tbody>${foot}</table>`;
}
const landscapeFor = (columns) => columns.length > 7;

/** Excel: shop / report / period lines on top, a frozen header with filters, real dates and number formats. */
export async function exportExcel(title, columns, rows, totals, meta0) {
  const meta = metaOf(meta0);
  const XLSX = await import('xlsx');
  const s = useStore.getState().settings;
  const anyOut = meta.isOut && rows.some((r) => !r.__kind && meta.isOut(r));
  const top = [[s.shop_name || 'Karvio'], [readable(title)], ...metaLines(meta).map((l) => [l]), [printedLine()], ...(anyOut ? [['Cancelled rows are listed but not counted in the totals.']] : []), ...(meta.summary || []).length ? [[meta.summary.map(([k, v]) => `${k}: ${v}`).join('   ·   ')]] : [], []];
  const headRow = top.length;
  const dataRows = rows.map((r) => {
    if (r.__kind === 'section') return [r.__label ?? cell(columns[0], r)];
    return columns.map((c, i) => { const v = rawCell(c, r); return i === 0 && r.__indent && typeof v === 'string' ? `${'   '.repeat(r.__indent)}${v}` : v; });
  });
  const data = [...top, columns.map((c) => c.label), ...dataRows];
  if (totals) data.push(columns.map((c, i) => (i === 0 ? 'Total' : totals[c.key] ?? '')));
  const ws = XLSX.utils.aoa_to_sheet(data);
  // Real dates and number formats
  columns.forEach((c, ci) => {
    for (let ri = headRow + 1; ri <= headRow + rows.length + (totals ? 1 : 0); ri++) {
      const ref = XLSX.utils.encode_cell({ r: ri, c: ci }), x = ws[ref];
      if (!x) continue;
      if (c.type === 'date' && typeof x.v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.v)) { const [y, m, d] = x.v.split('-').map(Number); ws[ref] = { t: 'n', v: (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 864e5, z: 'dd mmm yyyy' }; }
      else if (x.t === 'n' && isNum(c)) x.z = Number.isInteger(x.v) ? '#,##0' : c.type === 'money' ? '#,##0.00' : '#,##0.###';
    }
  });
  ws['!cols'] = columns.map((c) => ({ wch: Math.max(10, Math.min(45, c.label.length + 4, ...rows.slice(0, 200).map((r) => String(cell(c, r)).length + 2))) }));
  ws['!merges'] = top.slice(0, -1).map((_, i) => ({ s: { r: i, c: 0 }, e: { r: i, c: Math.max(0, columns.length - 1) } }));
  if (rows.length) ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: headRow, c: 0 }, e: { r: headRow + rows.length, c: columns.length - 1 } }) };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, String(readable(title)).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Report');
  const bytes = freezeHeader(XLSX, XLSX.write(wb, { type: 'array', bookType: 'xlsx' }), headRow + 1);
  saveBlob(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${fileBase(title, meta)}.xlsx`);
}
/** SheetJS (community) cannot write frozen panes: add the pane to the sheet XML. Any failure keeps the plain file. */
function freezeHeader(XLSX, bytes, rows) {
  try {
    const cfb = XLSX.CFB.read(new Uint8Array(bytes), { type: 'array' });
    const i = cfb.FullPaths.findIndex((p) => p.endsWith('xl/worksheets/sheet1.xml'));
    const f = cfb.FileIndex[i], xml = new TextDecoder().decode(f.content);
    const cell = `A${rows + 1}`, pane = `<sheetView workbookViewId="0"><pane ySplit="${rows}" topLeftCell="${cell}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="${cell}" sqref="${cell}"/></sheetView>`;
    if (!xml.includes('<sheetView workbookViewId="0"/>')) return bytes;
    f.content = new TextEncoder().encode(xml.replace('<sheetView workbookViewId="0"/>', pane)); f.size = f.content.length;
    return XLSX.CFB.write(cfb, { fileType: 'zip', type: 'array' });
  } catch { return bytes; }
}
function saveBlob(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

/** PDF: a text PDF (selectable, small) with the report header, page numbers and dark, readable text.
 *  Bengali needs the browser's text shaping, so Bengali reports are drawn from the same HTML as Print. */
export async function exportPdf(title, columns, rows, totals, meta0) {
  const meta = metaOf(meta0);
  const s = useStore.getState().settings;
  if (/[\u0980-\u09ff]/.test(JSON.stringify([title, s.shop_name, s.shop_address, metaLines(meta), meta.summary, columns.map((c) => c.label), rows.map((r) => columns.map((c) => cell(c, r)))]))) {
    return exportBengaliPdf(title, columns, rows, totals, meta);
  }
  const [{ jsPDF }, auto] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const autoTable = auto.default;
  const latin = (t) => String(t ?? '').replace(/[→]/g, '-').replace(/[^\x00-\xff\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026]/g, '');
  const land = landscapeFor(columns);
  const doc = new jsPDF({ orientation: land ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 32;
  // Header: logo + shop on the left, report on the right
  let x = M;
  const logo = String(s.shop_logo || ''), lm = logo.match(/^data:image\/(png|jpeg);base64,/);
  if (lm) { try { const p = doc.getImageProperties(logo), h = 34, w = Math.min(90, (p.width / p.height) * h); doc.addImage(logo, lm[1] === 'png' ? 'PNG' : 'JPEG', M, M - 4, w, h); x = M + w + 8; } catch { /* no logo */ } }
  doc.setTextColor(0); doc.setFont('helvetica', 'bold'); doc.setFontSize(14); doc.text(latin(s.shop_name || 'Karvio'), x, M + 8);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(40);
  const shopLines = [s.shop_address, [['Phone', s.shop_phone], ['Tel', s.shop_tel], ['Email', s.shop_email], ['Web', s.shop_web]].filter(([, v]) => v && String(v).trim()).map(([k, v]) => `${k}: ${String(v).trim()}`).join('  ·  ')].filter(Boolean).map(latin);
  shopLines.forEach((l, i) => doc.text(doc.splitTextToSize(l, W / 2 - 20)[0], x, M + 20 + i * 10));
  doc.setTextColor(0); doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
  doc.text(latin(readable(title)), W - M, M + 8, { align: 'right' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  const right = [...metaLines(meta), printedLine()].map(latin);
  right.forEach((l, i) => { doc.setTextColor(i === right.length - 1 ? 90 : 20); doc.text(doc.splitTextToSize(l, W / 2 - 20)[0], W - M, M + 21 + i * 10.5, { align: 'right' }); });
  let y = Math.max(M + 20 + shopLines.length * 10, M + 21 + right.length * 10.5) + 2;
  doc.setDrawColor(0); doc.setLineWidth(1.2); doc.line(M, y, W - M, y); y += 10;
  // Summary boxes
  const sum = meta.summary || [];
  if (sum.length) {
    const bw = Math.min(140, (W - 2 * M - 8 * (sum.length - 1)) / sum.length);
    sum.forEach(([k, v], i) => { const bx = M + i * (bw + 8); doc.setDrawColor(150); doc.setLineWidth(0.6); doc.roundedRect(bx, y, bw, 30, 3, 3); doc.setTextColor(60); doc.setFontSize(7.5); doc.text(latin(k), bx + 6, y + 11); doc.setTextColor(0); doc.setFont('helvetica', 'bold'); doc.setFontSize(10.5); doc.text(latin(v), bx + 6, y + 24); doc.setFont('helvetica', 'normal'); });
    y += 40;
  }
  const out = (r) => !r.__kind && meta.isOut && meta.isOut(r);
  const body = rows.map((r) => (r.__kind === 'section'
    ? [{ content: latin(r.__label ?? cell(columns[0], r)), colSpan: columns.length, styles: { fontStyle: 'bold', fillColor: [241, 243, 246], cellPadding: { top: 4, bottom: 4, left: 5 + 10 * (r.__indent || 0), right: 4 } } }]
    : columns.map((c, i) => ({ content: latin(cell(c, r)), styles: { ...(r.__kind === 'strong' ? { fontStyle: 'bold' } : {}), ...(out(r) ? { textColor: 120 } : {}), ...(i === 0 && r.__indent ? { cellPadding: { top: 3, bottom: 3, left: 5 + 10 * r.__indent, right: 4 } } : {}) } }))));
  const foot = totals ? [columns.map((c, i) => latin(i === 0 ? 'Total' : totalText(totals, c)))] : undefined;
  autoTable(doc, {
    startY: y, head: [columns.map((c) => latin(c.label))], body, foot, theme: 'grid', showFoot: 'lastPage',
    margin: { left: M, right: M, top: M, bottom: M + 8 },
    styles: { fontSize: land ? 8 : 8.5, cellPadding: 3.5, textColor: 15, lineColor: [160, 168, 178], lineWidth: 0.5, overflow: 'linebreak' },
    headStyles: { fillColor: [230, 234, 240], textColor: 0, fontStyle: 'bold' },
    footStyles: { fillColor: [238, 241, 245], textColor: 0, fontStyle: 'bold' },
    columnStyles: Object.fromEntries(columns.map((c, i) => [i, { ...(isNum(c) ? { halign: 'right' } : {}), ...(noWrap(c) ? { cellWidth: 'wrap' } : {}) }])),
    didParseCell: (d) => { if (d.section !== 'body' && isNum(columns[d.column.index] || {})) d.cell.styles.halign = 'right'; },
    didDrawCell: (d) => {
      // Cancelled rows: a line through the text
      if (d.section === 'body' && out(rows[d.row.index] || {}) && d.cell.text.join('')) { doc.setDrawColor(120); doc.setLineWidth(0.5); const yy = d.cell.y + d.cell.height / 2; doc.line(d.cell.x + 3, yy, d.cell.x + d.cell.width - 3, yy); }
    }
  });
  const endY = doc.lastAutoTable.finalY + 12;
  doc.setFontSize(8); doc.setTextColor(50);
  if (endY < H - M) doc.text(latin(countLine(rows, meta)), M, endY);
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i); doc.setFontSize(7.5); doc.setTextColor(90);
    doc.text(latin(`${s.shop_name || 'Karvio'} · ${readable(title)}`), M, H - 16);
    doc.text(`Page ${i} of ${pages}`, W - M, H - 16, { align: 'right' });
  }
  doc.save(`${fileBase(title, meta)}.pdf`);
}

async function exportBengaliPdf(title, columns, rows, totals, meta) {
  const { pdfPages } = await import('./pdfPages');
  const land = landscapeFor(columns);
  return pdfPages([`<div class="rp-doc">${headerHtml(title, meta)}${tableHtml(columns, rows, totals, meta)}<div class="rp-count">${esc(countLine(rows, meta))}</div></div>`],
    `.rp-doc{font:12px/1.45 'Hind Siliguri',system-ui,sans-serif;color:#000}${REPORT_CSS}`, `${fileBase(title, meta)}.pdf`, { landscape: land, footer: `${useStore.getState().settings.shop_name || 'Karvio'} · ${readable(title)}` });
}

/** Opens a print window with a clean A4 report: header, filters, table, totals, row count, page numbers. */
export function printTable(title, columns, rows, totals, meta0) {
  const meta = metaOf(meta0);
  const s = useStore.getState().settings;
  const foot = `${esc(s.shop_name || 'Karvio')} · ${esc(readable(title))}`.replace(/"/g, '');
  return printHtml(`
    <style>
      body{font:11px/1.4 system-ui,'Hind Siliguri',sans-serif;margin:0;color:#000}
      @page{size:A4 ${landscapeFor(columns) ? 'landscape' : 'portrait'};margin:12mm 10mm 14mm;
        @bottom-left{content:"${foot}";font:8.5px system-ui,sans-serif;color:#555}
        @bottom-right{content:"Page " counter(page) " of " counter(pages);font:8.5px system-ui,sans-serif;color:#555}}
      ${REPORT_CSS}
    </style>
    ${headerHtml(title, meta)}${tableHtml(columns, rows, totals, meta)}<div class="rp-count">${esc(countLine(rows, meta))}</div>`);
}

/** Print arbitrary HTML via a hidden iframe (works in browsers, Electron and Tauri). */
export async function printHtml(html, prepare) {
  const f = document.createElement('iframe');
  Object.assign(f.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
  document.body.appendChild(f);
  const d = f.contentDocument;
  d.open(); d.write(`<!doctype html><html><head><meta charset="utf-8"><style>${printFonts}</style></head><body>${html}</body></html>`); d.close();
  try {
    await d.fonts.load("400 12px 'Hind Siliguri'", 'বাংলা');
    await d.fonts.load("600 12px 'Hind Siliguri'", 'বাংলা');
    await d.fonts.ready;
    await new Promise((resolve) => f.contentWindow.requestAnimationFrame(() => f.contentWindow.requestAnimationFrame(resolve)));
    if (prepare) { try { prepare(d); } catch { /* layout helper only: print anyway */ } }
    f.contentWindow.addEventListener('afterprint', () => f.remove(), { once: true });
    f.contentWindow.focus();
    f.contentWindow.print();
    setTimeout(() => f.remove(), 60000);
  } catch (e) { f.remove(); throw e; }
}
export { esc };

/** Shop contact lines for printed headers: phone, tel, email, website, social (only the filled ones). */
export function shopContacts(st, sep = ' · ') {
  const parts = [['Phone', st.shop_phone], ['Tel', st.shop_tel], ['Email', st.shop_email], ['Web', st.shop_web], ['Social', st.shop_social]]
    .filter(([, v]) => v && String(v).trim()).map(([k, v]) => `${k}: ${esc(String(v).trim())}`);
  return parts.join(sep);
}
