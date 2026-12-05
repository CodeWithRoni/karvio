// VAT on invoices (Settings → Invoice → VAT). Prices already include VAT: the invoice shows the VAT part and the
// price without VAT, and the shop's VAT registration number (BIN). Totals, payments and profit never change.
export const vatSettings = (st = {}) => ({
  on: st.vat_enabled === 'true' || st.vat_enabled === true,
  rate: Number(st.vat_rate) || 0,
  label: String(st.vat_label || 'VAT').trim() || 'VAT',
  bin: String(st.vat_bin || '').trim(),
  mode: st.vat_mode === 'choose' ? 'choose' : 'always'
});
/** The VAT shown on this invoice, or null. With the "choose" mode, detail.vat === true asks for it (POS tick / Print with VAT). */
export function invoiceVat(detail, st) {
  const v = vatSettings(st);
  if (!v.on || !(v.rate > 0) || (v.mode === 'choose' && detail?.vat !== true)) return null;
  const total = Number(detail?.sale?.total) || 0;
  const vat = Math.round((total * v.rate / (100 + v.rate)) * 100) / 100;
  return { ...v, vat, net: Math.round((total - vat) * 100) / 100 };
}
