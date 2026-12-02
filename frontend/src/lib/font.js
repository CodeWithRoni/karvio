// ERP font: each user picks the font, its weight and italic for the whole ERP, on this device (like ERP Color).
// Bangla text always falls back to Hind Siliguri. Default = Karvio's own Manrope, normal weight.
export const FONTS = [
  ['', 'Manrope', "'KV Manrope', 'Manrope'", 'Karvio default'],
  ['inter', 'Inter', "'KV Inter'", 'Clean and very readable'],
  ['roboto', 'Roboto', "'KV Roboto'", 'Android and Google'],
  ['poppins', 'Poppins', "'KV Poppins'", 'Round and friendly'],
  ['open-sans', 'Open Sans', "'KV Open Sans'", 'Calm and open'],
  ['montserrat', 'Montserrat', "'KV Montserrat'", 'Wide and bold'],
  ['nunito', 'Nunito', "'KV Nunito'", 'Soft rounded ends'],
  ['noto-sans', 'Noto Sans', "'KV Noto Sans'", 'Plain and neutral']
];
export const WEIGHTS = [[100, 'Thin'], [300, 'Light'], [400, 'Normal'], [500, 'Medium'], [600, 'Semi bold'], [700, 'Bold'], [800, 'Extra bold'], [900, 'Black']];
const REST = "'Hind Siliguri', system-ui, -apple-system, 'Segoe UI', sans-serif";
const KEY = (user) => `erp_font:${user || ''}`;
const LAST = 'erp_font_last';
export const DEFAULT_FONT = { font: '', weight: 400, italic: false };
const clean = (v) => {
  const font = FONTS.some(([id]) => id === v?.font) ? v.font : '';
  const weight = WEIGHTS.some(([w]) => w === Number(v?.weight)) ? Number(v.weight) : 400;
  return { font, weight, italic: v?.italic === true };
};
export const isDefaultFont = (v) => !v.font && v.weight === 400 && !v.italic;

export function loadFont(user) {
  try { return clean(JSON.parse(localStorage.getItem(user ? KEY(user) : LAST) || 'null')); } catch { return { ...DEFAULT_FONT }; }
}
export function saveFont(user, v) {
  const c = clean(v), s = isDefaultFont(c) ? '' : JSON.stringify(c);
  try {
    if (user) { if (s) localStorage.setItem(KEY(user), s); else localStorage.removeItem(KEY(user)); }
    if (s) localStorage.setItem(LAST, s); else localStorage.removeItem(LAST);
  } catch { /* private mode: this session only */ }
  return c;
}
export const familyOf = (id) => `${(FONTS.find(([x]) => x === id) || FONTS[0])[2]}, ${REST}`;
export function applyFont(v) {
  const el = document.documentElement, c = clean(v);
  if (!isDefaultFont(c)) el.style.setProperty('--font', familyOf(c.font)); else el.style.removeProperty('--font');
  if (c.weight !== 400) { el.dataset.fw = '1'; el.style.setProperty('--fw', String(c.weight)); } else { delete el.dataset.fw; el.style.removeProperty('--fw'); }
  if (c.italic) el.dataset.italic = '1'; else delete el.dataset.italic;
}
