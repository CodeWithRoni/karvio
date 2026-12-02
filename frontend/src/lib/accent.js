// ERP Color: each user picks the colour of the whole ERP for themselves, on this device (like Light / Dark).
// The colour drives buttons, the active menu item, highlights and focus rings, and lends a faint tint to the
// light and dark backgrounds. Empty = Karvio's own yellow.
export const KARVIO = '#f2c230';
export const PRESETS = [
  ['#f2c230', 'Karvio yellow'], ['#f59e0b', 'Amber'], ['#f97316', 'Orange'], ['#ef4444', 'Red'],
  ['#ec4899', 'Pink'], ['#a855f7', 'Purple'], ['#6366f1', 'Indigo'], ['#3b82f6', 'Blue'],
  ['#0ea5e9', 'Sky'], ['#14b8a6', 'Teal'], ['#22c55e', 'Green'], ['#84cc16', 'Lime'], ['#64748b', 'Slate']
];
const KEY = (user) => `erp_accent:${user || ''}`;
const LAST = 'erp_accent_last';
export const validHex = (v) => /^#[0-9a-f]{6}$/i.test(String(v || ''));

/** This user's colour on this device ('' = Karvio yellow). Before sign-in: the last colour used here. */
export function loadAccent(user) {
  try {
    const v = user ? localStorage.getItem(KEY(user)) : localStorage.getItem(LAST);
    return validHex(v) ? v.toLowerCase() : '';
  } catch { return ''; }
}
export function saveAccent(user, hex) {
  const v = validHex(hex) && hex.toLowerCase() !== KARVIO ? hex.toLowerCase() : '';
  try {
    if (user) { if (v) localStorage.setItem(KEY(user), v); else localStorage.removeItem(KEY(user)); }
    if (v) localStorage.setItem(LAST, v); else localStorage.removeItem(LAST);
  } catch { /* private mode: this session only */ }
  return v;
}
/** Dark or light text, whichever reads better on the colour. */
export function inkFor(hex) {
  const n = parseInt(String(hex).slice(1), 16), c = [n >> 16, (n >> 8) & 255, n & 255].map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  const L = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return (L + 0.05) / 0.05 >= 1.05 / (L + 0.05) ? '#141414' : '#ffffff';
}
export function applyAccent(hex) {
  const el = document.documentElement;
  if (!validHex(hex)) { delete el.dataset.accent; el.style.removeProperty('--accent'); el.style.removeProperty('--accent-ink'); return; }
  el.dataset.accent = '1';
  el.style.setProperty('--accent', hex);
  el.style.setProperty('--accent-ink', inkFor(hex));
}
