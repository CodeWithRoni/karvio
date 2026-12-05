// After an update the server holds new file names for the parts of the app that load on demand (PDF export,
// QR, Excel import, pages). A page opened before the update still asks for the old names; when one is missing
// the browser fails with "Failed to fetch dynamically imported module". Then the page reloads itself once to
// get the new version (at most once in 30 seconds, so a real network problem still shows its error).
const KEY = 'karvio_chunk_reload';
const NOTE = 'karvio_chunk_note';
let reloading = false;
/** True while the page is reloading for an update: callers skip their error message. */
export const isReloading = () => reloading;
export const isChunkError = (e) => /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading (CSS )?chunk .* failed/i
  .test(String((e && (e.message || e.reason?.message)) || e || ''));

/** Reloads the page to pick up the new version; false when it already did so a moment ago. */
export function reloadForUpdate() {
  try {
    const last = Number(sessionStorage.getItem(KEY) || 0);
    if (Date.now() - last < 30000) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
    sessionStorage.setItem(NOTE, '1');
  } catch { /* private mode: reload anyway */ }
  reloading = true;
  window.location.reload();
  return true;
}

/** Call once at start-up. `notify(text)` shows a message after a reload made here. */
export function watchChunkErrors(notify) {
  // Vite dispatches this for every on-demand file it cannot load; preventing it stops the error while the page reloads.
  window.addEventListener('vite:preloadError', (e) => { if (reloadForUpdate()) e.preventDefault(); });
  window.addEventListener('unhandledrejection', (e) => { if (isChunkError(e.reason)) reloadForUpdate(); });
  let noted = false;
  try { noted = sessionStorage.getItem(NOTE) === '1'; sessionStorage.removeItem(NOTE); } catch { /* private mode */ }
  if (noted && notify) setTimeout(() => notify('Karvio was updated, so the page reloaded. Please do that again.'), 1200);
}
