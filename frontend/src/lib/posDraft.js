import { useStore } from './store';
import { endpoint } from './api';

// Active carts: one per tab AND shop/user/branch. Held sales remain shared.
const branchNow = () => useStore.getState().branches?.current || '';
const baseKey = () => { const user = useStore.getState().user; return user?.id ? `erp_pos_draft:${encodeURIComponent(endpoint())}:${encodeURIComponent(user.id)}` : null; };
export function posDraftKey() {
  const base = baseKey(), b = branchNow();
  return base ? (b ? `${base}:${encodeURIComponent(b)}` : base) : null;
}
// A database reset/restore must invalidate even drafts in tabs that were not on POS.
const resetVersion = (key) => localStorage.getItem(`erp_drafts_reset:${key.split(':')[1]}`) || '';
export function loadPosDraft() {
  try {
    const key = posDraftKey(); if (!key) return null;
    const own = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (own?.resetVersion === resetVersion(key)) return own.draft ?? null;
    // Never silently import a pre-upgrade shared cart into a new tab.
    return null;
  } catch { return null; }
}
/** key: the cart's own key, taken when POS opened, so a branch switch cannot overwrite another cart. */
export function savePosDraft(draft, key = posDraftKey()) {
  if (!key) throw new Error('Sign in before saving a cart');
  sessionStorage.setItem(key, JSON.stringify({ resetVersion: resetVersion(key), draft }));
}

// Same storage key as before: held sales are intentionally shared, not tab-specific.
const holdKey = (draftKey = posDraftKey()) => (draftKey ? draftKey.replace('erp_pos_draft:', 'erp_pos_holds:') : null);
export function loadHolds(draftKey = posDraftKey()) {
  try { const k = holdKey(draftKey); const v = k ? JSON.parse(localStorage.getItem(k) || '[]') : []; return Array.isArray(v) ? v : []; } catch { return []; }
}
export function saveHolds(list, draftKey) {
  const k = holdKey(draftKey); if (!k) throw new Error('Sign in before holding a sale');
  localStorage.setItem(k, JSON.stringify(list.slice(0, 20)));
}
export function watchHolds(draftKey, callback) {
  const key = holdKey(draftKey);
  const handler = (event) => { if (event.storageArea === localStorage && (event.key === key || event.key === null)) callback(loadHolds(draftKey)); };
  window.addEventListener('storage', handler);
  return () => window.removeEventListener('storage', handler);
}
// Read the latest list inside a cross-tab lock; never overwrite a list captured by another tab's render.
export async function updateHolds(update, draftKey = posDraftKey()) {
  const key = holdKey(draftKey); if (!key) throw new Error('Sign in before holding a sale');
  const version = resetVersion(draftKey);
  const run = () => {
    if (version !== resetVersion(draftKey)) throw new Error('Shop data was reset; try again');
    const next = update(loadHolds(draftKey));
    if (next.length > 20) throw new Error('20 sales are already on hold; finish or remove one first');
    saveHolds(next, draftKey);
    return next;
  };
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(`karvio:hold:${key}`, { ifAvailable: true }, (lock) => {
      if (!lock) throw new Error('Another tab is changing held sales; try again');
      return run();
    });
  }
  return run(); // older webviews: latest-list fallback, without a cross-document atomic lock
}
