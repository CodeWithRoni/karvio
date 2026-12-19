// Sales invoices and warranty claims as full A4 documents: print, PDF (one per page) and Excel.
import { serialsText, snLabel, hasImei2, imeiText } from './imei';
import { useStore } from './store';
import { unitPrice, money, qty, fdate, fdatetime, splitList, today, cap1, round2, isLifetime, isLifetimeDate, sellerName } from './format';
import { printHtml, esc, shopContacts } from './export';
import { invoiceVat } from './vat';
import { pdfPages } from './pdfPages';
import { invoiceQr, logoImg } from './qr';
import { footerLine } from './platform';

const css = `
  .sdoc{font:12px/1.45 'Manrope','Hind Siliguri',system-ui,sans-serif;color:#111;background:#fff;padding:0 2px}
  .sdoc *{box-sizing:border-box}
  .sdoc .top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #0d1b2a;padding-bottom:10px;margin-bottom:12px}
  .sdoc h1{margin:0;font-size:20px}.sdoc h2{margin:0;font-size:21px;letter-spacing:.04em;color:#0d1b2a;text-align:right}
  .sdoc .meta{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:12px}
  .sdoc .box{border:1px solid #ccd3dc;border-radius:6px;padding:8px 10px}
  .sdoc .box b.t{display:block;font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;color:#222;margin-bottom:3px}
  .sdoc table{width:100%;border-collapse:collapse}.sdoc th,.sdoc td{border:1px solid #ccd3dc;padding:5px 7px;text-align:left;vertical-align:top}
  .sdoc{-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .sdoc th{background:#e6eaf0;color:#000;font-weight:700;font-size:11.5px;border-color:#8a94a3}
  .sdoc .r{text-align:right}.sdoc .sm{font-size:10.5px;color:#444}.sdoc .sn{font-family:Consolas,monospace;font-size:10.5px;word-break:break-all}
  .sdoc .tot{margin-left:auto;width:290px;margin-top:10px}.sdoc .tot td{border:0;padding:3px 0}.sdoc .tot .g td{font-weight:800;font-size:14px;border-top:2px solid #0d1b2a;padding-top:6px}
  .sdoc .cx{margin:8px 0;padding:6px 10px;border:2px solid #c0392b;color:#c0392b;font-weight:800;text-align:center}
  .sdoc .log li{margin:3px 0}.sdoc .foot{margin-top:18px;display:flex;justify-content:space-between;font-size:11px;color:#444}
  .sdoc .brandbox{display:flex;gap:12px;align-items:center}.doc-logo{max-height:60px;max-width:150px;object-fit:contain;flex:none}
  .inv-qr{display:flex;gap:12px;align-items:center;margin-top:14px;padding:8px 10px;border:1px solid #ccd3dc;border-radius:6px;font-size:11px;line-height:1.5;break-inside:avoid}
  .inv-qr-code{width:78px;height:78px;flex:none}.inv-qr-code svg{width:100%;height:100%;display:block}
  .sdoc .sgrid{display:grid;grid-template-columns:1fr 1fr;gap:4px 18px;margin-bottom:12px}.sdoc .sgrid b.t{margin-bottom:0}
  .sdoc .nw{white-space:nowrap}.sdoc .top>div:last-child{white-space:nowrap;flex:none}
  .sdoc .ps-sum{margin:12px 0 0 auto;width:300px}.sdoc .ps-sum div{display:flex;justify-content:space-between;padding:3px 0;border-bottom:1px dashed #ccd3dc}.sdoc .ps-sum div.big{border:0;border-top:2px solid #0d1b2a;margin-top:4px;padding-top:6px;font-size:13.5px;font-weight:800}
  .sdoc tr.b td{font-weight:800;background:#eef1f6}.sdoc tfoot.qtot td{border:0;font-weight:700;padding:4px 7px}.sdoc tfoot.qtot tr.big td{font-size:14px;border-top:2px solid #0d1b2a}.sdoc .note-box{margin-top:12px}
`;
const head = (title, right, settings = useStore.getState().settings) => { const s = settings; return `<div class="top"><div class="brandbox">${logoImg(s)}<div><h1>${esc(s.shop_name || 'Karvio')}</h1><div>${esc(s.shop_address || '')}</div><div>${shopContacts(s)}</div></div></div><div><h2>${title}</h2><div style="text-align:right">${right}</div></div></div>`; };
const pays = (x) => { try { return Array.isArray(x.payments) ? x.payments : JSON.parse(x.payments || '[]'); } catch { return []; } };
const sers = (v) => splitList(String(v || '').replace(/\n/g, ','));
// Invoice templates (Settings → Invoice). They restyle the same content.
const tplCss = `
  .sdoc.tpl-modern{color:#000;-webkit-print-color-adjust:exact;print-color-adjust:exact}.sdoc.tpl-modern *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .sdoc.tpl-modern .top{border:0;border-bottom:3px solid #12b5b0;background:#fff;color:#000;padding:0 0 10px;border-radius:0}
  .sdoc.tpl-modern .top h1{color:#000;font-size:22px;font-weight:800}.sdoc.tpl-modern .top h2{color:#000;font-weight:800}.sdoc.tpl-modern .top .sm{color:#000}
  .sdoc.tpl-modern th{background:#dff1f1;color:#000;font-weight:700;border-color:#333}.sdoc.tpl-modern .tot .g td{border-top-color:#12b5b0;color:#000}
  .sdoc.tpl-modern .box{border-color:#12b5b0;background:#f4fbfb}.sdoc.tpl-modern .box b.t{color:#000;font-weight:800}
  /* Modern sale invoice: the Business footer — QR + note and the signature at the bottom of the last page, print date / page in the page margin */
  .sdoc.fitend .bitems tr{break-inside:avoid;page-break-inside:avoid}.sdoc.fitend .bitems thead{display:table-header-group}
  .sdoc.fitend .btail{break-inside:avoid;page-break-inside:avoid}
  .sdoc.fitend .mend{display:flex;justify-content:space-between;align-items:flex-end;gap:28px;padding-top:48px}
  .sdoc.fitend .mend .bleft{flex:1;min-width:0;max-width:62%;display:flex;flex-direction:column;gap:8px}
  .sdoc.fitend .mend .inv-qr{margin:0;border-color:#000}.sdoc.fitend .mend .note-line{margin:0;line-height:1.45}
  .sdoc.fitend .bsign{flex:none;width:230px;margin-left:auto;border-top:1px solid #000;text-align:center;padding-top:5px}
  .sdoc.fitend .bsignw{flex:none;width:230px;margin-left:auto;display:flex;flex-direction:column;align-items:center}.sdoc.fitend .bsignw .bsign{margin-left:0;width:100%}
  .sdoc .bstamp{display:block;object-fit:contain;margin:0 0 3px}
  .sdoc.fitend .bfoot{display:flex;justify-content:space-between;border-top:1px solid #777;margin-top:22px;padding-top:5px;font-size:11px;color:#000}
  @media print{.sdoc.fitend .bfoot{display:none}}
  .sdoc.tpl-minimal .top{border-bottom:1px solid #111}.sdoc.tpl-minimal th{background:#fff;color:#111;border-bottom:2px solid #111}
  .sdoc.tpl-minimal th,.sdoc.tpl-minimal td{border-left:0;border-right:0}.sdoc.tpl-minimal .box{border:0;padding:0}.sdoc.tpl-minimal .tot .g td{border-top:1px solid #111}
  .sdoc .note-line{margin-top:14px;text-align:left;white-space:pre-wrap;font-size:11.5px}
`;
const pageCss = (paper) => paper === 'a5' ? '@page{size:A5;margin:8mm}.sdoc{font-size:10.5px}.sdoc h1{font-size:16px}.sdoc h2{font-size:16px}' : '@page{size:A4;margin:12mm}';
const isBiz = (list = []) => list.length ? list.some(d => (d.shop || useStore.getState().settings).invoice_template === 'business') : useStore.getState().settings.invoice_template === 'business';
// Classic, Modern and Minimal sale invoices end like Business: QR + note and the signature (with the stamp) at the
// bottom of the last page, print date / time / page in the page margin.
const isFitEnd = (list = []) => list.some(d => ((d.shop || useStore.getState().settings).invoice_template || 'classic') !== 'business');
const wrap = (blocks, paper = 'a4', biz = false, fit = biz) => `<style>${fit && paper !== 'a5' ? bizPageCss() : pageCss(paper) + (fit ? '.bdoc,.fitend{--bdoc-h:194mm;--bdoc-w:132mm}' : '')}body{margin:0}${css}${tplCss}${biz ? bizCss : ''}.sdoc+.sdoc,.bdoc+.bdoc{page-break-before:always;break-before:page}</style>${blocks.join('')}`;
/** The template chosen in Settings → Invoice. Every A4 document (returns, purchases, claims, statements, quotations,
 *  job cards) follows it; Business documents are drawn by bizDocHtml, the others restyle the classic layout. */
export const docTplName = () => { const t = useStore.getState().settings.invoice_template || 'classic'; return ['classic', 'modern', 'minimal', 'business'].includes(t) ? t : 'classic'; };
const docTpl = () => { const t = docTplName(); return t === 'business' ? 'classic' : t; };
export const isBizTpl = () => docTplName() === 'business';
/** Opening tag of a classic / modern / minimal document. */
export const docOpen = () => `<div class="sdoc tpl-${esc(docTpl())}">`;
export const docHead = (title, right) => head(title, right);
/** A4 documents in the chosen template: one per page, ready to print / show / turn into a PDF. */
export const docWrap = (blocks) => wrap(blocks, 'a4', isBizTpl());
export const printDocs = (blocks) => printHtml(docWrap(blocks), fitBizEnd);
// A PDF is cut into pages after it is drawn, so its footer cannot know the page count: no "Page 1 of 1" there.
const PDF_FOOT = '.bdoc .bfoot span:last-child,.fitend .bfoot span:last-child{display:none}';
export const pdfDocs = (blocks, filename) => pdfPages(blocks, css + tplCss + (isBizTpl() ? bizCss + PDF_FOOT : ''), filename);
const noteHtml = (settings = useStore.getState().settings) => { const n = String(settings.invoice_note || '').trim(); return n ? `<div class="note-line"><b>Note:</b> ${esc(n)}</div>` : ''; };

/* ---------------- "Business" template: centred letterhead, grey bill bar, boxed info, page footer ---------------- */
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const w99 = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`);
const w999 = (n) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', w99(n % 100)].filter(Boolean).join(' ');
/** Taka in words, Bangladesh style (Crore / Lakh / Thousand): 12500 → "Twelve Thousand Five Hundred Only". */
export function amountInWords(v) {
  const amt = Math.abs(Number(v) || 0), t = Math.floor(amt), ps = Math.round((amt - t) * 100);
  const part = (n) => {
    if (!n) return '';
    const out = []; let r = n;
    if (r >= 1e7) { out.push(`${part(Math.floor(r / 1e7))} Crore`); r %= 1e7; }
    if (r >= 1e5) { out.push(`${w99(Math.floor(r / 1e5))} Lakh`); r %= 1e5; }
    if (r >= 1e3) { out.push(`${w99(Math.floor(r / 1e3))} Thousand`); r %= 1e3; }
    if (r) out.push(w999(r));
    return out.join(' ');
  };
  const words = part(t) || 'Zero';
  return `${words}${ps ? ` and ${w99(ps)} Paisa` : ''} Only`;
}
const bizCss = `
  .bdoc{font:12.5px/1.4 'Times New Roman',Times,'Hind Siliguri',serif;color:#000;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact;padding:0 2px}
  .bdoc *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .bdoc *{box-sizing:border-box}
  .bdoc .blogo{display:block;margin:0 auto 6px;max-height:56px;max-width:180px}.bdoc .inv-qr{margin:0 0 10px;border-color:#000}
  .bdoc .bh{text-align:center;margin-bottom:8px}.bdoc .bh h1{margin:0 0 4px;font-size:30px;font-weight:700}.bdoc .bh div{font-size:11.5px}
  .bdoc .bbar{background:#b5b5b5;border:1px solid #8f8f8f;text-align:center;font-weight:700;font-size:14px;padding:5px}
  .bdoc .binfo{display:grid;grid-template-columns:1.15fr 1fr;gap:20px;background:#ececec;border:1px solid #b5b5b5;border-top:0;padding:10px 12px;margin-bottom:12px}
  .bdoc .binfo table{width:100%;border-collapse:collapse}.bdoc .binfo td{padding:2px 0;vertical-align:top;border:0}
  .bdoc .binfo td.k{font-weight:700;width:118px;white-space:nowrap}.bdoc .binfo td.c{width:18px}
  .bdoc .bitems{width:100%;border-collapse:collapse}.bdoc .bitems th,.bdoc .bitems td{border:1px solid #333;padding:6px 7px;vertical-align:top}
  .bdoc .bitems th{background:#d6d6d6;font-weight:700;text-align:center}.bdoc .bitems td.r{text-align:right}.bdoc .bitems td.cn{text-align:center}
  .bdoc .bitems thead{display:table-header-group}.bdoc .bitems tr{break-inside:avoid;page-break-inside:avoid}
  .bdoc .sn{font-size:11px;margin-top:2px;word-break:break-all}
  .bdoc .btail{margin-top:8px;break-inside:avoid;page-break-inside:avoid}
  .bdoc .bsum{display:flex;justify-content:space-between;align-items:flex-start;gap:24px}
  .bdoc .btot td{padding:2px 0 2px 12px;border:0}.bdoc .btot td.k{font-weight:700;padding-left:0}.bdoc .btot td.r{text-align:right;min-width:110px}
  .bdoc .bdue{border:1.5px solid #000;padding:8px 10px;margin-top:10px;width:300px}.bdoc .bdue td{padding:2px 0;border:0}.bdoc .bdue td.k{font-weight:700}.bdoc .bdue td.r{text-align:right}
  .bdoc .bend{display:flex;justify-content:space-between;align-items:flex-end;gap:28px;padding-top:56px}
  .bdoc .bend .bleft{flex:1;min-width:0;max-width:62%;display:flex;flex-direction:column;gap:8px}
  .bdoc .bend .bleft .inv-qr{margin:0}
  .bdoc .bend .note-line{margin:0;text-align:left;white-space:pre-wrap;font-size:11.5px;line-height:1.45}
  .bdoc .bsign{flex:none;width:230px;margin-left:auto;border-top:1px solid #000;text-align:center;padding-top:5px}
  .bsignw{flex:none;width:230px;margin-left:auto;display:flex;flex-direction:column;align-items:center}.bsignw .bsign{margin-left:0;width:100%}
  .bstamp{display:block;object-fit:contain;margin:0 0 3px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .bdoc .cx{margin:8px 0;padding:6px 10px;border:2px solid #c0392b;color:#c0392b;font-weight:800;text-align:center}
  .bdoc .bfoot{display:flex;justify-content:space-between;border-top:1px solid #777;margin-top:22px;padding-top:5px;font-size:11px}
  @media print{.bdoc .bfoot{display:none}}
  .bdoc .bitems tr.bb td{background:#ececec;font-weight:700}
  .bdoc .bblock{border:1px solid #333;padding:8px 10px;margin-bottom:10px}.bdoc .bblock b.t{display:block;font-weight:700;margin-bottom:3px}
  .bdoc .bblock ul{margin:2px 0 0;padding-left:18px}.bdoc .bblock li{margin:2px 0}
  .bdoc .bfootnote{margin-top:8px;font-size:11.5px}
  .bdoc .bbar.inv{display:flex;justify-content:center;align-items:center;position:relative;letter-spacing:.08em}
  .bdoc .bbar .stp{position:absolute;right:8px;font-size:11px;letter-spacing:.06em;border:1.5px solid #000;padding:1px 8px;border-radius:3px;background:#fff}
  .bdoc .bbar .stp.due{border-color:#b00020;color:#b00020}
  .bdoc .btotw{display:flex;flex-direction:column;align-items:stretch}
  .bdoc .btotw .btot{border:1.5px solid #000;border-collapse:collapse;min-width:270px}.bdoc .btotw .btot td{padding:4px 10px;border-bottom:1px solid #bbb}
  .bdoc .btotw .btot tr.g td{background:#d6d6d6;font-size:14.5px;font-weight:800;border-bottom:0}
  .bdoc .stamp{display:inline-block;margin-top:12px;border:3px double #1b7f3b;color:#1b7f3b;font-weight:800;font-size:18px;letter-spacing:.2em;padding:2px 14px;transform:rotate(-8deg)}
  .bdoc .stamp.due{border-color:#b00020;color:#b00020}
`;
const m2 = (v, _x) => (Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** The super admin's line ("karvio.bd · For Software: …"), or '' when it is turned off. */
const softwareLine = () => footerLine(useStore.getState().invoiceFooter);
/** Footer printed in the bottom margin of every A4 page, with "Page X of Y". */
const bizPageCss = () => {
  const now = new Date(), q = (t) => JSON.stringify(t);
  const box = 'font:10.5px "Times New Roman",Times,serif;color:#000;border-top:1px solid #777;padding-top:4px;vertical-align:top';
  // Empty top margin boxes stop the browser printing its own date / page title at the top.
  return `@page{size:A4;margin:12mm 12mm 16mm;
    @top-left{content:' '}@top-center{content:' '}@top-right{content:' '}
    @bottom-left{content:${q(`Print Date: ${fdate(today())}\u00a0\u00a0\u00a0\u00a0Print Time: ${now.toLocaleTimeString('en-US')}`)};${box}}
    @bottom-center{content:${q(softwareLine() || ' ')};${softwareLine() ? box : ''}}
    @bottom-right{content:"Page " counter(page) " of " counter(pages);${box}}}
    .bdoc,.fitend{--bdoc-h:269mm;--bdoc-w:186mm}`;
};
/** The signature line, with the shop's stamp / seal above it on documents that ask for a company stamp. */
function signBlock(st, label) {
  const img = /company stamp/i.test(label) && /^data:image\/(png|jpeg|webp);base64,/.test(String(st.invoice_stamp || '')) ? st.invoice_stamp : '';
  const mm = Math.min(45, Math.max(20, Number(st.invoice_stamp_mm) || 30));
  return `<div class="bsignw">${img ? `<img class="bstamp" src="${img}" alt="" style="width:${mm}mm;height:${mm}mm">` : ''}<div class="bsign">${esc(label)}</div></div>`;
}
function businessInvoiceHtml(d) {
  const st = d.shop || useStore.getState().settings;
  const vt = invoiceVat(d, st);
  const s = d.sale, c = d.customer || {};
  const row = (k, v) => `<tr><td class="k">${k}</td><td class="c">:</td><td>${v}</td></tr>`;
  const rows = d.items.map((i, n) => {
    const sn = sers(i.serials);
    return `<tr><td class="cn">${n + 1}</td><td>${esc(i.name)}${sn.length ? `<div class="sn">${hasImei2(sn, d.imei2) ? 'IMEI: ' : ''}${esc(serialsText(sn, d.imei2))}</div>` : ''}${i.returned_qty ? `<div class="sn">Returned: ${esc(qty(i.returned_qty))}</div>` : ''}</td>
      <td class="cn">${isLifetime(i.warranty_days) ? 'Lifetime' : Number(i.warranty_days) > 0 ? esc(i.warranty_days) : '—'}</td><td class="r">${esc(unitPrice(i.price, true))}</td><td class="cn">${esc(qty(i.qty))}${i.unit && i.unit !== 'pcs' ? ' ' + esc(i.unit) : ''}</td><td class="r">${esc(m2(i.total, false))}</td></tr>`;
  }).join('');
  const total = Number(s.total) || 0, paid = Number(s.live_invoice ? (s.paid_now ?? s.paid) : s.paid) || 0;
  let snapshot = null;
  try { snapshot = typeof s.balance_snapshot === 'string' ? JSON.parse(s.balance_snapshot || 'null') : s.balance_snapshot; } catch {}
  const recorded = snapshot && Number.isFinite(Number(snapshot.previous)) && Number.isFinite(Number(snapshot.outstanding));
  const outstanding = s.live_invoice ? Number(s.due_now ?? s.due) || 0 : recorded ? Number(snapshot.outstanding) : !s.customer_id ? Number(s.due) || 0 : null;
  const prev = recorded ? Number(snapshot.previous) : !s.customer_id ? 0 : null;
  const user = esc(sellerName(s)), pl = pays(s);
  // PAID / DUE: from what is still owed on this invoice (not the customer's other dues)
  const owing = Number(s.live_invoice ? s.due_now ?? s.due : s.status === 'cancelled' ? 0 : s.due_now ?? s.due) > 0.004;
  const mark = s.status === 'cancelled' ? '' : owing ? 'DUE' : 'PAID';
  const phone = c.phones ? esc(splitList(c.phones).join(', ')) : '';
  const walkIn = !s.customer_id || !s.customer_name || /^walk-?in/i.test(String(s.customer_name).trim());
  const now = new Date();
  return `<div class="bdoc">
    <div class="bh">${logoImg(st, 'doc-logo blogo')}<h1>${esc(st.shop_name || 'Karvio')}</h1>${st.shop_address ? `<div>${esc(st.shop_address)}</div>` : ''}${shopContacts(st) ? `<div>${shopContacts(st)}</div>` : ''}</div>
    <div class="bbar inv">INVOICE / BILL${mark ? `<span class="stp${owing ? ' due' : ''}">${mark}</span>` : ''}</div>
    <div class="binfo">
      <table>${row('Sold To', `<b>${walkIn ? 'CASH' : esc(s.customer_name)}</b>`)}${!walkIn && c.addresses ? row('Address', esc(String(c.addresses).split('|').map((x) => x.trim()).filter(Boolean).join('; '))) : ''}${row('Contact No', walkIn ? esc(st.shop_tel || st.shop_phone || '—') : phone || '—')}${row('Invoice No', esc(s.invoice_no))}</table>
      <table>${row('Date', `${esc(fdate(s.date || s.created_at))}${s.created_at ? `, ${esc(new Date(s.created_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }))}` : ''}`)}${row('Sold By', user)}${row('Payment', pl.length ? pl.map((x) => `${esc(x.account_name || 'Paid')} ${esc(m2(x.amount))}`).join(' · ') : 'Due')}${vt && vt.bin ? row(`${esc(vt.label)} Reg. (BIN)`, `<b>${esc(vt.bin)}</b>`) : ''}</table>
    </div>
    ${s.status === 'cancelled' ? `<div class="cx">CANCELLED — ${esc(s.cancel_reason || '')}</div>` : ''}
    <table class="bitems"><thead><tr><th style="width:38px">S/L</th><th>Item Descriptions</th><th style="width:72px">Warranty Days</th><th style="width:96px">Unit Price</th><th style="width:72px">Quantity</th><th style="width:100px">Total</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="btail"><div class="bsum">
      <div><div><b>Amount In Words :</b> Taka ${esc(amountInWords(total))}</div>
        <table class="bdue">
          <tr><td class="k">${s.live_invoice ? 'Previous balance at sale' : 'Previous Due'}</td><td>:</td><td class="r">${prev === null ? 'Not recorded' : esc(m2(prev, false))}</td></tr>
          <tr><td class="k">Sales Amount</td><td>:</td><td class="r">${esc(m2(total, false))}</td></tr>
          ${s.live_invoice && s.returned_total > 0 ? `<tr><td class="k">Returned value</td><td>:</td><td class="r">${esc(m2(s.returned_total))}</td></tr><tr><td class="k">Net invoice amount</td><td>:</td><td class="r">${esc(m2(s.net_total))}</td></tr>` : ''}
          <tr><td class="k">${s.live_invoice ? 'Paid now' : 'Collected Amount'}</td><td>:</td><td class="r">${esc(m2(paid, false))}</td></tr>
          <tr><td class="k">${s.live_invoice ? 'Invoice due now' : 'Outstanding Amount'}</td><td>:</td><td class="r">${outstanding === null ? 'Not recorded' : esc(m2(outstanding, false))}</td></tr>
          ${s.next_payment_date && (s.due_now ?? s.due) > 0 ? `<tr><td class="k">Next Payment Date</td><td>:</td><td class="r">${esc(fdate(s.next_payment_date))}</td></tr>` : ''}
        </table></div>
      <div class="btotw"><table class="btot">
        <tr><td class="k">TOTAL :</td><td class="r">${esc(m2(s.subtotal, false))}</td></tr>
        <tr><td class="k">Discount :</td><td class="r">${esc(m2(s.discount || 0, false))}</td></tr>
        <tr class="g"><td class="k">GRAND TOTAL${vt ? ` (incl. ${esc(vt.label)})` : ''} :</td><td class="r"><b>${esc(m2(total, false))}</b></td></tr>
        ${vt ? `<tr><td class="k">${esc(vt.label)} ${esc(String(vt.rate))}% included :</td><td class="r">${esc(m2(vt.vat, false))}</td></tr><tr><td class="k">Price without ${esc(vt.label)} :</td><td class="r">${esc(m2(vt.net, false))}</td></tr>` : ''}
      </table>${mark ? `<div style="text-align:right;padding-right:30px"><span class="stamp${owing ? ' due' : ''}">${mark}</span></div>` : ''}</div>
    </div>
    <div class="bspace"></div>
    <div class="bend"><div class="bleft">${invoiceQr(s.invoice_no, st)}${noteHtml(st)}</div>${signBlock(st, 'Authorised Signature And Company Stamp')}</div></div>
    <div class="bfoot"><span>Print Date: ${esc(fdate(today()))}</span><span>Print Time: ${esc(now.toLocaleTimeString('en-US'))}</span>${softwareLine() ? `<span>${esc(softwareLine())}</span>` : ''}<span>Page 1 of 1</span></div>
  </div>`;
}

/**
 * Any A4 document in the Business look (centred letterhead, grey title bar, grey info box, boxed table, totals,
 * signature at the bottom of the last page). m = {
 *   title, left: [[label, html]], right: [[label, html]], cancelled, blocks: html before the table,
 *   cols: [{ label, w, cls: 'r' | 'cn' }], rows: [[cell html…] | { span: [label, value] }], empty,
 *   words: amount in words, due: [[label, value]] (boxed, left), totals: [[label, value, bold]],
 *   foot: html under the totals (left), note: true = the invoice note, qr: invoice number, sign }
 */
export function bizDocHtml(m) {
  const st = useStore.getState().settings, n = m.cols.length;
  const info = (list) => `<table>${(list || []).map(([k, v]) => `<tr><td class="k">${esc(k)}</td><td class="c">:</td><td>${v === '' || v == null ? '—' : v}</td></tr>`).join('')}</table>`;
  const cell = (c, v) => `<td${c.cls ? ` class="${c.cls}"` : ''}>${v ?? ''}</td>`;
  const body = (m.rows || []).map((r) => (Array.isArray(r) ? `<tr>${r.map((v, i) => cell(m.cols[i] || {}, v)).join('')}</tr>`
    : `<tr class="bb"><td colspan="${n - 1}">${r.span[0]}</td><td class="r">${r.span[1]}</td></tr>`)).join('') || `<tr><td colspan="${n}" class="cn">${esc(m.empty || 'Nothing to show')}</td></tr>`;
  const left = [m.words != null ? `<div><b>Amount In Words :</b> ${esc(amountInWords(m.words))}</div>` : '',
    m.due && m.due.length ? `<table class="bdue">${m.due.map(([k, v]) => `<tr><td class="k">${esc(k)}</td><td>:</td><td class="r">${v}</td></tr>`).join('')}</table>` : ''].join('');
  const tot = m.totals && m.totals.length ? `<table class="btot">${m.totals.map(([k, v, b]) => `<tr><td class="k">${esc(k)} :</td><td class="r">${b ? `<b>${v}</b>` : v}</td></tr>`).join('')}</table>` : '';
  const now = new Date();
  return `<div class="bdoc">
    <div class="bh">${logoImg(st, 'doc-logo blogo')}<h1>${esc(st.shop_name || 'Karvio')}</h1>${st.shop_address ? `<div>${esc(st.shop_address)}</div>` : ''}${shopContacts(st) ? `<div>${shopContacts(st)}</div>` : ''}</div>
    <div class="bbar">${esc(m.title)}</div>
    <div class="binfo">${info(m.left)}${info(m.right)}</div>
    ${m.cancelled != null ? `<div class="cx">CANCELLED — ${esc(m.cancelled || '')}</div>` : ''}
    ${m.blocks || ''}
    <table class="bitems"><thead><tr>${m.cols.map((c) => `<th${c.w ? ` style="width:${c.w}px"` : ''}>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>
    <div class="btail"><div class="bsum"><div>${left}${m.foot || ''}</div>${tot}</div>
    <div class="bspace"></div>
    <div class="bend"><div class="bleft">${m.qr ? invoiceQr(m.qr, st) : ''}${m.note ? noteHtml(st) : ''}</div>${signBlock(st, m.sign || 'Authorised Signature And Company Stamp')}</div></div>
    <div class="bfoot"><span>Print Date: ${esc(fdate(today()))}</span><span>Print Time: ${esc(now.toLocaleTimeString('en-US'))}</span>${softwareLine() ? `<span>${esc(softwareLine())}</span>` : ''}<span>Page 1 of 1</span></div>
  </div>`;
}
export const m2fmt = (v) => m2(v);

/* ---------------- Sales invoices ---------------- */
export function invoicePaymentSummary({ sale, returns }) {
  const current = sale.status !== 'cancelled' && (sale.live_invoice || sale.due_now != null);
  const due = Number(current ? (sale.due_now ?? sale.due) : sale.due) || 0;
  const returned = current ? round2(sale.returned_total ?? (returns || []).reduce((sum, r) =>
    sum + (r.status === 'active' ? Number(r.total) || 0 : 0), 0)) : 0;
  const net = round2(sale.net_total ?? Math.max((Number(sale.total) || 0) - returned, 0));
  const paid = current ? (sale.paid_now ?? round2(Math.max(net - due, 0))) : sale.paid;
  return { current, due, returned, net, paid };
}

export function saleInvoiceHtml(d) {
  const s = d.sale, c = d.customer || {};
  const rows = d.items.map((i, n) => {
    const sn = sers(i.serials);
    return `<tr><td>${n + 1}</td><td><b>${esc(i.name)}</b>${sn.length ? `<div class="sn">${snLabel(sn, d.imei2)}: ${esc(serialsText(sn, d.imei2))}</div>` : ''}${i.warranty_expiry ? `<div class="sm">${isLifetime(i.warranty_days) ? 'Lifetime warranty' : `Warranty ${esc(i.warranty_days)} days — till ${esc(fdate(i.warranty_expiry))}`}${i.warranty_type === 'invoice' ? ' (keep this invoice)' : ''}</div>` : ''}${i.returned_qty ? `<div class="sm">Returned: ${esc(qty(i.returned_qty))}</div>` : ''}</td>
      <td>${esc(i.unit || 'pcs')}</td><td class="r">${esc(qty(i.qty))}</td><td class="r">${esc(unitPrice(i.price))}</td><td class="r">${esc(money(i.total, false))}</td></tr>`;
  }).join('');
  const pl = pays(s);
  const st = d.shop || useStore.getState().settings;
  const tpl = st.invoice_template || 'classic';
  if (tpl === 'business') return businessInvoiceHtml(d);
  const payment = invoicePaymentSummary(d);
  const vt = invoiceVat(d, st);
  const fit = tpl !== 'business';
  return `<div class="sdoc tpl-${esc(tpl)}${fit ? ' fitend' : ''}">${head(vt ? `${esc(vt.label.toUpperCase())} INVOICE` : 'INVOICE', `<b>${esc(s.invoice_no)}</b><br>${esc(fdatetime(s.created_at || s.date))}<br><span class="sm">Served by ${esc(sellerName(s))}</span>${vt && vt.bin ? `<br><span class="sm">${esc(vt.label)} reg. (BIN): <b>${esc(vt.bin)}</b></span>` : ''}`, st)}
    ${s.status === 'cancelled' ? `<div class="cx">CANCELLED — ${esc(s.cancel_reason || '')}</div>` : ''}
    <div class="meta">
      <div class="box"><b class="t">Customer</b><b>${esc(s.customer_name || 'Cash')}</b>${c.phones ? `<div>Phone: ${esc(splitList(c.phones).join(', '))}</div>` : ''}${c.addresses ? `<div>${esc(String(c.addresses).split('|').join('; '))}</div>` : ''}</div>
      <div class="box"><b class="t">${payment.current ? 'Payments at sale' : 'Payment'}</b>${pl.length ? pl.map((x) => `<div>${esc(x.account_name || 'Paid')}: <b>${esc(money(x.amount, false))}</b></div>`).join('') : ''}${s.credit_used ? `<div>Advance used: <b>${esc(money(s.credit_used, false))}</b></div>` : ''}${!pl.length && !s.credit_used ? '<div>Sold on due</div>' : ''}${s.note ? `<div class="sm">Note: ${esc(s.note)}</div>` : ''}</div>
    </div>
    <table${fit ? ' class="bitems"' : ''}><thead><tr><th style="width:28px">#</th><th>Product / serial / warranty</th><th style="width:56px">Unit</th><th class="r" style="width:60px">Qty</th><th class="r" style="width:90px">Price</th><th class="r" style="width:96px">Amount</th></tr></thead><tbody>${rows}</tbody></table>
    ${fit ? '<div class="btail">' : ''}<table class="tot">
      <tr><td>Subtotal</td><td class="r">${esc(money(s.subtotal, false))}</td></tr>
      ${s.discount ? `<tr><td>Discount</td><td class="r">-${esc(money(s.discount, false))}</td></tr>` : ''}
      <tr class="g"><td>Total${vt ? ` (incl. ${esc(vt.label)})` : ''}</td><td class="r">${esc(money(s.total))}</td></tr>
      ${vt ? `<tr><td>${esc(vt.label)} ${esc(String(vt.rate))}% included</td><td class="r">${esc(money(vt.vat, false))}</td></tr><tr><td>Price without ${esc(vt.label)}</td><td class="r">${esc(money(vt.net, false))}</td></tr>` : ''}
      ${payment.returned > 0 ? `<tr><td>Returned value</td><td class="r">${esc(money(payment.returned, false))}</td></tr><tr><td>Net invoice amount</td><td class="r">${esc(money(payment.net, false))}</td></tr>` : ''}
      <tr><td>${payment.current ? 'Paid now' : 'Paid'}</td><td class="r">${esc(money(payment.paid, false))}</td></tr>
      ${payment.due > 0 ? `<tr><td><b>Due</b></td><td class="r"><b>${esc(money(payment.due))}</b></td></tr>` : ''}
      ${d.customer && d.customer.balance !== undefined ? `<tr><td>${d.customer.balance < 0 ? 'Customer advance' : 'Total balance due'}</td><td class="r">${esc(money(Math.abs(d.customer.balance), false))}</td></tr>` : ''}
      ${s.next_payment_date && (s.due_now ?? s.due) > 0 ? `<tr><td>Next payment date</td><td class="r">${esc(fdate(s.next_payment_date))}</td></tr>` : ''}
    </table>
    ${d.returns && d.returns.length ? `<p class="sm">Returns: ${esc(d.returns.map((r) => `${r.return_no} (${money(r.total, false)}, ${r.status})`).join(', '))}</p>` : ''}
    ${fit ? `<div class="bspace"></div><div class="mend"><div class="bleft">${invoiceQr(s.invoice_no, st)}${noteHtml(st)}</div>${signBlock(st, 'Authorised Signature And Company Stamp')}</div></div>
    <div class="bfoot"><span>Print Date: ${esc(fdate(today()))}</span><span>Print Time: ${esc(new Date().toLocaleTimeString('en-US'))}</span>${softwareLine() ? `<span>${esc(softwareLine())}</span>` : ''}<span>Page 1 of 1</span></div></div>`
    : `${invoiceQr(s.invoice_no, st)}${noteHtml(st)}
    <div class="foot"><span>Printed ${esc(new Date().toLocaleString())}</span><span>Customer signature: ____________________</span></div></div>`}`;
}
export const printSales = (list, paper) => printHtml(wrap(list.map(saleInvoiceHtml), paper, isBiz(list), isBiz(list) || isFitEnd(list)), fitBizEnd);
/**
 * Business invoices: push the note + signature row down so it sits at the bottom of the LAST printed page,
 * right above the print-date line. Works out where the browser will break the item table (rows never split,
 * the header row repeats on each page) and sizes the empty space before the row to fill that page.
 */
export function fitBizEnd(doc) {
  const MM = 96 / 25.4, SAFE = 10;
  doc.querySelectorAll('.bdoc,.fitend').forEach((el) => {
    const cs = doc.defaultView.getComputedStyle(el);
    const P = parseFloat(cs.getPropertyValue('--bdoc-h')) * MM, W = parseFloat(cs.getPropertyValue('--bdoc-w')) * MM;
    const tbl = el.querySelector('.bitems'), tail = el.querySelector('.btail'), sp = el.querySelector('.bspace');
    if (!P || !W || !tbl || !tail || !sp) return;
    Object.assign(el.style, { width: W + 'px', boxSizing: 'border-box' }); sp.style.height = '0px';
    const box = (n) => n.getBoundingClientRect(), top = box(el).top;
    const th = tbl.tHead ? box(tbl.tHead).height : 0, rows = [...(tbl.tBodies[0]?.rows || [])];
    let pos = box(tbl).top - top + th, onPage = 0, lastBottom = box(tbl).top + th;
    for (const r of rows) {
      const h = box(r).height;
      if (pos + h > P && onPage) { pos = th; onPage = 0; }
      pos += h; onPage++; lastBottom = box(r).bottom;
    }
    let start = pos + (box(tail).top - lastBottom);
    const T = box(tail).height;
    if (start + T > P) start = 0; // the whole totals + signature block moves to a new page
    sp.style.height = Math.max(0, Math.floor(P - start - T - SAFE)) + 'px';
    Object.assign(el.style, { width: '', boxSizing: '' });
  });
}
/** One sale invoice as the full document printSales prints (A4 / A5, with the chosen template). */
export const saleDocHtml = (d, paper = 'a4') => wrap([saleInvoiceHtml(d)], paper, isBiz([d]), isBiz([d]) || isFitEnd([d]));
export const pdfSales = (list, filename) => pdfPages(list.map(saleInvoiceHtml), css + tplCss + (isBiz(list) ? bizCss + PDF_FOOT : isFitEnd(list) ? PDF_FOOT : ''), filename);
export async function excelSales(list, filename) {
  const XLSX = await import('xlsx');
  const a = [['Invoice #', 'Date', 'Status', 'Customer', 'Phone', 'Address', 'Subtotal', 'Discount', 'Total', 'Paid', 'Due', 'Payment', 'Served by', 'Note']];
  const b = [['Invoice #', 'Date', 'Customer', 'Phone', 'Product', 'Unit', 'Qty', 'Price', 'Amount', 'Serial numbers', 'Warranty days', 'Warranty till', 'Returned qty']];
  list.forEach((d) => {
    const s = d.sale, c = d.customer || {}, ph = splitList(c.phones || '').join(', ');
    a.push([s.invoice_no, String(s.date).slice(0, 10), s.status, s.customer_name, ph, String(c.addresses || '').split('|').join('; '), s.subtotal, s.discount, s.total, s.paid, s.due, pays(s).map((x) => `${x.account_name || ''} ${x.amount}`).join('; '), sellerName(s), s.note || '']);
    d.items.forEach((i) => b.push([s.invoice_no, String(s.date).slice(0, 10), s.customer_name, ph, i.name, i.unit || 'pcs', i.qty, i.price, i.total, serialsText(sers(i.serials), d.imei2), isLifetime(i.warranty_days) ? 'Lifetime' : i.warranty_days || '', isLifetime(i.warranty_days) ? 'Lifetime' : i.warranty_expiry ? String(i.warranty_expiry).slice(0, 10) : '', i.returned_qty || 0]));
  });
  const wb = XLSX.utils.book_new();
  const sa = XLSX.utils.aoa_to_sheet(a); sa['!cols'] = a[0].map((h, i) => ({ wch: [3, 5, 11].includes(i) ? 30 : 13 }));
  const sb = XLSX.utils.aoa_to_sheet(b); sb['!cols'] = b[0].map((h, i) => ({ wch: [2, 4, 9].includes(i) ? 34 : 13 }));
  XLSX.utils.book_append_sheet(wb, sa, 'Invoices'); XLSX.utils.book_append_sheet(wb, sb, 'Items & serials');
  XLSX.writeFile(wb, filename);
}

/* ---------------- Warranty claims ---------------- */
export function claimHtml(c) {
  if (isBizTpl()) return bizDocHtml({
    title: 'Warranty Claim',
    left: [['Customer', `<b>${esc(c.customer_name || '—')}</b>`], ['Contact No', esc(c.phone || '')], ['Invoice No', esc(c.invoice_no || '')]],
    right: [['Claim No', `<b>${esc(c.claim_no)}</b>`], ['Received', esc(fdate(c.date))], ['Status', `<b>${esc(c.status)}</b>`]],
    blocks: `<div class="bblock"><b class="t">Problem reported</b>${esc(c.issue || '—')}${c.vendor ? `<div style="margin-top:6px"><b class="t">Vendor / service centre</b>${esc(c.vendor)}</div>` : ''}</div>`,
    cols: [{ label: 'S/L', w: 38, cls: 'cn' }, { label: 'Product' }, { label: 'Serial No', w: 170 }, { label: 'Warranty Till', w: 110, cls: 'cn' }, { label: 'Warranty', w: 96, cls: 'cn' }],
    rows: [['1', esc(c.product_name || ''), `<span class="sn">${esc(c.serial ? imeiText(c.serial, c.imei2 ? { [c.serial]: c.imei2 } : null) : '—')}</span>`, esc(isLifetimeDate(c.expiry) ? 'Lifetime' : fdate(c.expiry) || 'N/A'), `<b>${c.in_warranty ? 'In warranty' : 'EXPIRED'}</b>`]],
    foot: `<div class="bblock" style="margin-top:10px;min-width:420px"><b class="t">Progress</b><ul>${(c.log || []).map((l) => `<li><b>${esc(l.status)}</b> — ${esc(fdatetime(l.ts))} · ${esc(l.user || '')}${l.note ? ` — ${esc(l.note)}` : ''}</li>`).join('') || '<li>—</li>'}</ul></div>`,
    note: true, sign: 'Customer Signature'
  });
  const log = (c.log || []).map((l) => `<li><b>${esc(l.status)}</b> — ${esc(fdatetime(l.ts))} · ${esc(l.user || '')}${l.note ? ` — ${esc(l.note)}` : ''}</li>`).join('');
  return `<div class="sdoc tpl-${esc(docTpl())}">${head('WARRANTY CLAIM', `<b>${esc(c.claim_no)}</b><br>Received ${esc(fdate(c.date))}<br>Status: <b>${esc(c.status)}</b>`)}
    <div class="meta">
      <div class="box"><b class="t">Customer</b><b>${esc(c.customer_name || '—')}</b><div>${esc(c.phone || '')}</div><div class="sm">Invoice: ${esc(c.invoice_no || '—')}</div></div>
      <div class="box"><b class="t">Product</b><b>${esc(c.product_name || '')}</b><div class="sn">${c.imei2 ? 'IMEI' : 'Serial'}: ${esc(c.serial ? imeiText(c.serial, c.imei2 ? { [c.serial]: c.imei2 } : null) : '—')}</div><div>Warranty till: ${esc(isLifetimeDate(c.expiry) ? 'Lifetime' : fdate(c.expiry) || 'N/A')} — <b>${c.in_warranty ? 'In warranty' : 'EXPIRED'}</b></div></div>
    </div>
    <div class="box" style="margin-bottom:12px"><b class="t">Problem reported</b>${esc(c.issue || '—')}${c.vendor ? `<div style="margin-top:6px"><b class="t">Vendor / service centre</b>${esc(c.vendor)}</div>` : ''}</div>
    <div class="box"><b class="t">Progress</b><ul class="log" style="margin:4px 0 0;padding-left:18px">${log || '<li>—</li>'}</ul></div>
    <div class="foot"><span>Printed ${esc(new Date().toLocaleString())}</span><span>Customer signature: ____________________</span></div></div>`;
}
export const printClaims = (list) => printDocs(list.map(claimHtml));
export const claimDocHtml = (c) => docWrap([claimHtml(c)]);

/* ---------------- Sales return / exchange ---------------- */
/** d = { ret, items, customer } from history.doc (type sreturn) */
export function salesReturnHtml(d) {
  const r = d.ret, c = d.customer || {};
  const rows = d.items.map((i, n) => {
    const sn = sers(i.serials);
    return `<tr><td>${n + 1}</td><td><b>${esc(i.name)}</b>${sn.length ? `<div class="sn">${snLabel(sn, d.imei2)}: ${esc(serialsText(sn, d.imei2))}</div>` : ''}</td>
      <td class="r">${esc(qty(i.qty))}</td><td class="r">${esc(unitPrice(i.price))}</td><td class="r">${esc(money(i.total, false))}</td></tr>`;
  }).join('');
  const title = r.type === 'exchange' ? 'EXCHANGE' : 'SALES RETURN';
  const adjusted = Number(r.total) - Number(r.refund || 0);
  if (isBizTpl()) return bizDocHtml({
    title: r.type === 'exchange' ? 'Sales Exchange' : 'Sales Return',
    left: [['Customer', `<b>${esc(r.customer_name || 'CASH')}</b>`], ['Address', esc(String(c.addresses || '').split('|').map((x) => x.trim()).filter(Boolean).join('; '))], ['Contact No', esc(splitList(c.phones || '').join(', '))], ['Original Invoice', esc(r.invoice_no || '')]],
    right: [['Return No', `<b>${esc(r.return_no)}</b>`], ['Date', esc(fdate(r.date || r.created_at))], ['Entered By', esc(cap1(r.user || ''))], ['Type', r.type === 'exchange' ? 'Exchange' : 'Return']],
    cancelled: r.status === 'cancelled' ? r.cancel_reason || '' : null,
    cols: [{ label: 'S/L', w: 38, cls: 'cn' }, { label: 'Item Descriptions' }, { label: 'Unit Price', w: 96, cls: 'r' }, { label: 'Quantity', w: 72, cls: 'cn' }, { label: 'Total', w: 100, cls: 'r' }],
    rows: d.items.map((i, n) => { const sn = sers(i.serials); return [n + 1, `${esc(i.name)}${sn.length ? `<div class="sn">${esc(serialsText(sn, d.imei2))}</div>` : ''}`, esc(unitPrice(i.price, true)), esc(qty(i.qty)), esc(m2(i.total))]; }),
    words: Number(r.total) || 0,
    totals: [['Return Value', esc(m2(r.total)), true], [`Refunded${r.refund_account ? ` (${r.refund_account})` : ''}`, esc(m2(r.refund || 0))], ...(adjusted > 0.004 ? [['Adjusted to Balance', esc(m2(adjusted))]] : [])],
    foot: r.note ? `<div class="bfootnote"><b>Note:</b> ${esc(r.note)}</div>` : '',
    note: true
  });
  return `<div class="sdoc tpl-${esc(docTpl())}">${head(title, `<b>${esc(r.return_no)}</b><br>${esc(fdatetime(r.created_at || r.date))}<br><span class="sm">By ${esc(r.user || '')}</span>`)}
    ${r.status === 'cancelled' ? `<div class="cx">CANCELLED — ${esc(r.cancel_reason || '')}</div>` : ''}
    <div class="meta">
      <div class="box"><b class="t">Customer</b><b>${esc(r.customer_name || 'Cash')}</b>${c.phones ? `<div>Phone: ${esc(splitList(c.phones).join(', '))}</div>` : ''}${c.addresses ? `<div>${esc(String(c.addresses).split('|').join('; '))}</div>` : ''}</div>
      <div class="box"><b class="t">Original invoice</b><b>${esc(r.invoice_no || '—')}</b><div>${r.type === 'exchange' ? 'Exchange — value kept as customer credit' : 'Return'}</div>${r.note ? `<div class="sm">Note: ${esc(r.note)}</div>` : ''}</div>
    </div>
    <table><thead><tr><th style="width:28px">#</th><th>Product / serial</th><th class="r" style="width:60px">Qty</th><th class="r" style="width:90px">Price</th><th class="r" style="width:96px">Value</th></tr></thead><tbody>${rows}</tbody></table>
    <table class="tot">
      <tr class="g"><td>Return value</td><td class="r">${esc(money(r.total))}</td></tr>
      <tr><td>Refunded${r.refund_account ? ` (${esc(r.refund_account)})` : ''}</td><td class="r">${esc(money(r.refund || 0, false))}</td></tr>
      ${Number(r.total) - Number(r.refund || 0) > 0.004 ? `<tr><td>Adjusted to customer balance</td><td class="r">${esc(money(Number(r.total) - Number(r.refund || 0), false))}</td></tr>` : ''}
    </table>
    <div class="foot"><span>Printed ${esc(new Date().toLocaleString())}</span><span>Customer signature: ____________________</span></div></div>`;
}
export const salesReturnDocHtml = (d) => docWrap([salesReturnHtml(d)]);
/** Several sales returns, each on its own page (Reports hub → Individual report). */
export const printSalesReturns = (list) => printDocs(list.map(salesReturnHtml));
export const pdfSalesReturns = (list, filename) => pdfDocs(list.map(salesReturnHtml), filename);
/** Sales returns / exchanges as a workbook: one row per slip, and their items. */
export async function excelSalesReturns(list, filename) {
  const XLSX = await import('xlsx');
  const a = [['Return #', 'Type', 'Date', 'Status', 'Invoice', 'Customer', 'Phone', 'Return value', 'Refunded', 'Refund account', 'Adjusted to balance', 'Entered by', 'Note', 'Cancel reason']];
  const b = [['Return #', 'Date', 'Invoice', 'Customer', 'Product', 'Qty', 'Price', 'Value', 'Serial numbers']];
  list.forEach((d) => {
    const r = d.ret, c = d.customer || {}, ph = splitList(c.phones || '').join(', '), adj = round2(Number(r.total) - Number(r.refund || 0));
    a.push([r.return_no, r.type === 'exchange' ? 'Exchange' : 'Return', String(r.date || r.created_at).slice(0, 10), r.status, r.invoice_no || '', r.customer_name || 'Cash', ph, Number(r.total) || 0, Number(r.refund) || 0, r.refund_account || '', adj > 0 ? adj : 0, r.user || '', r.note || '', r.cancel_reason || '']);
    d.items.forEach((i) => b.push([r.return_no, String(r.date || r.created_at).slice(0, 10), r.invoice_no || '', r.customer_name || 'Cash', i.name, i.qty, i.price, i.total, serialsText(sers(i.serials), d.imei2)]));
  });
  const wb = XLSX.utils.book_new();
  const sa = XLSX.utils.aoa_to_sheet(a); sa['!cols'] = a[0].map((h, i) => ({ wch: [5, 12, 13].includes(i) ? 30 : 14 }));
  const sb = XLSX.utils.aoa_to_sheet(b); sb['!cols'] = b[0].map((h, i) => ({ wch: [3, 4, 8].includes(i) ? 32 : 13 }));
  XLSX.utils.book_append_sheet(wb, sa, 'Returns'); XLSX.utils.book_append_sheet(wb, sb, 'Items & serials');
  XLSX.writeFile(wb, filename);
}
export const pdfClaims = (list, filename) => pdfDocs(list.map(claimHtml), filename);
export async function excelClaims(list, filename) {
  const XLSX = await import('xlsx');
  const a = [['Claim #', 'Received', 'Status', 'Product', 'Serial', 'Invoice', 'Customer', 'Phone', 'Problem', 'Coverage', 'Warranty till', 'Vendor', 'Progress']];
  list.forEach((c) => a.push([c.claim_no, String(c.date).slice(0, 10), c.status, c.product_name, c.serial || '', c.invoice_no || '', c.customer_name || '', c.phone || '', c.issue || '', c.in_warranty ? 'In warranty' : 'Expired', c.expiry ? String(c.expiry).slice(0, 10) : '', c.vendor || '',
    (c.log || []).map((l) => `${String(l.ts).slice(0, 16)} ${l.status}${l.note ? ` (${l.note})` : ''}`).join(' | ')]));
  const wb = XLSX.utils.book_new();
  const sa = XLSX.utils.aoa_to_sheet(a); sa['!cols'] = a[0].map((h, i) => ({ wch: [3, 8, 12].includes(i) ? 36 : 14 }));
  XLSX.utils.book_append_sheet(wb, sa, 'Warranty claims');
  XLSX.writeFile(wb, filename);
}
