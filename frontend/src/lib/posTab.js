// sessionStorage survives a reload but browsers may clone it on Duplicate Tab/window.open.
// Claim the copied tab identity before React reads any POS drafts.
const ID_KEY = 'erp_pos_tab_id';
const DRAFT_PREFIX = 'erp_pos_draft:';
const newId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
let initialization;
function removeClonedDrafts(storage) {
  for (let i = storage.length - 1; i >= 0; i--) {
    const key = storage.key(i);
    if (key?.startsWith(DRAFT_PREFIX)) storage.removeItem(key);
  }
}
function claimLock(id) {
  // The unresolved promise keeps the lock for this document; the browser releases it on unload.
  return new Promise((resolve, reject) => {
    navigator.locks.request(`karvio:pos-tab:${id}`, { ifAvailable: true }, (lock) => {
      resolve(!!lock);
      if (lock) return new Promise(() => {});
    }).catch(reject);
  });
}
let channel;
function claimChannel(id, checkExisting) {
  // Fallback for environments without Web Locks. Keep the responder alive until unload.
  return new Promise((resolve) => {
    const c = new BroadcastChannel(`karvio:pos-tab:${id}`);
    let timer;
    const probe = () => c.postMessage('probe');
    const respond = (event) => { if (event.data === 'probe') c.postMessage('occupied'); };
    const finish = (owned) => {
      clearTimeout(timer);
      if (owned) { c.onmessage = respond; channel = c; }
      else c.close();
      resolve(owned);
    };
    if (!checkExisting) return finish(true);
    c.onmessage = (event) => { if (event.data === 'occupied') finish(false); else respond(event); };
    timer = setTimeout(() => finish(true), 180);
    probe();
  });
}
async function initialize() {
  const storage = window.sessionStorage;
  let id = storage.getItem(ID_KEY);
  const copied = !!id;
  if (!id) { id = newId(); storage.setItem(ID_KEY, id); }
  if (navigator.locks?.request) {
    try {
      if (await claimLock(id)) return;
      removeClonedDrafts(storage);
      id = newId(); storage.setItem(ID_KEY, id);
      if (await claimLock(id)) return;
    } catch { /* unsupported origin/webview: try the channel fallback */ }
  }
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      if (await claimChannel(id, copied)) return;
      removeClonedDrafts(storage);
      id = newId(); storage.setItem(ID_KEY, id);
      await claimChannel(id, false);
      return;
    } catch { /* fall through to conservative behavior */ }
  }
  // Without cross-document primitives, retain on explicit reload; do not trust a cloned session on navigation.
  if (copied && performance.getEntriesByType?.('navigation')?.[0]?.type !== 'reload') {
    removeClonedDrafts(storage); storage.setItem(ID_KEY, newId());
  }
}
export function initPosTab() {
  return initialization ||= initialize().catch(() => { /* storage blocked: POS still opens, draft persistence unavailable */ });
}
