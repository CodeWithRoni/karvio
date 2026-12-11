import { endpoint } from './api';

/** The line at the bottom of every business invoice. The Karvio super admin sets it for all shops (admin → Settings);
 *  a shop cannot change it. Other backends keep this default. */
export const FOOTER_DEFAULT = { on: true, site: 'karvio.bd', text: 'For Software: 01913354321' };
const CACHE = 'karvio_platform';

/** The Karvio server's API ends in /api (the website on the same address, or the shop-address apps). */
export function selfHostedApi(url = endpoint()) {
  return /(^|[a-z0-9])\/api\/?$/i.test(url) && (url.startsWith('/') || url.startsWith('https://'));
}
const valid = (f) => f && typeof f === 'object' && typeof f.on === 'boolean' && typeof f.site === 'string' && typeof f.text === 'string';

/** The last footer this device heard about (so a print works at once, and offline). */
export function cachedFooter() {
  try { const f = JSON.parse(localStorage.getItem(CACHE))?.invoice_footer; return valid(f) ? f : FOOTER_DEFAULT; } catch { return FOOTER_DEFAULT; }
}
/** Ask the Karvio server once per sign-in; nothing to do on other backends. */
export async function loadPlatform(set) {
  const url = endpoint();
  if (!selfHostedApi(url)) return;
  try {
    const r = await fetch(url.replace(/\/?$/, '/platform'), { credentials: 'omit' });
    const j = r.ok ? await r.json() : null;
    const f = j?.ok ? j.data?.invoice_footer : null;
    if (!valid(f)) return;
    set({ invoiceFooter: f });
    try { localStorage.setItem(CACHE, JSON.stringify({ invoice_footer: f })); } catch { /* storage blocked */ }
  } catch { /* keep the last known line */ }
}
/** "karvio.bd · For Software: 01913354321", or '' when the line is off. */
export function footerLine(f) {
  if (!valid(f) || !f.on) return '';
  return [f.site.trim(), f.text.trim()].filter(Boolean).join(' · ');
}
