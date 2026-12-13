// Page addresses. The VPS build (VITE_ROUTER=path) uses plain addresses: https://shop.karvio.bd/pos.
// The desktop/mobile apps and the GitHub Pages build keep "#/pos", which needs no server help.
export const PATH_ROUTES = import.meta.env.VITE_ROUTER === 'path';

/** With plain addresses, an old "#/page?x" address (bookmarks, links already sent by SMS) becomes "/page?x". */
export function hashToPath() {
  if (!PATH_ROUTES) return false;
  const h = window.location.hash;
  if (!h.startsWith('#/')) return false;
  const [path, query = ''] = h.slice(1).split('?');
  const sp = new URLSearchParams(window.location.search);
  new URLSearchParams(query).forEach((v, k) => sp.set(k, v));
  const qs = sp.toString();
  window.history.replaceState(window.history.state, '', path + (qs ? `?${qs}` : ''));
  return true;
}

/** Keep converting while the page is open: "#/page" links and location.hash = '#/page' still work. */
export function watchHashLinks() {
  if (!PATH_ROUTES) return;
  hashToPath();
  window.addEventListener('hashchange', () => { if (hashToPath()) window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state })); });
}

/** The page part of the address ("/pos"), in either kind of address. */
export const currentRoute = () => (PATH_ROUTES ? window.location.pathname : (window.location.hash.replace(/^#/, '') || '/').split('?')[0]) || '/';
