import { lazy, Suspense, useEffect, useState } from 'react';
import { BrowserRouter, HashRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { PATH_ROUTES, currentRoute } from './lib/routing';
import { useStore } from './lib/store';
import { endpoint } from './lib/api';
import { loadAccent, applyAccent } from './lib/accent';
import { loadFont, applyFont } from './lib/font';
import Layout from './components/Layout';
import { Loading, Toasts, Btn } from './components/ui';
import Login from './pages/Login';
import { NativeShell } from './components/NativeShell';
import SelectPopup from './components/SelectPopup';

// Route-level code splitting keeps the first load fast. Once signed in, the pages are fetched quietly in the
// background (preloadPages), so opening a page for the first time does not wait for its file.
const loaders = [];
const page = (load) => { loaders.push(load); return lazy(load); };
let preloaded = false;
function preloadPages() {
  if (preloaded || navigator.connection?.saveData) return;
  preloaded = true;
  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 300));
  const next = (i) => { if (i < loaders.length) idle(() => loaders[i]().catch(() => {}).finally(() => next(i + 1))); };
  setTimeout(() => next(0), 1500);
}
const Dashboard = page(() => import('./pages/Dashboard'));
const POS = page(() => import('./pages/POS'));
const Sales = page(() => import('./pages/Sales'));
const Quotation = page(() => import('./pages/Quotation'));
const Customers = page(() => import('./pages/Customers'));
const Collection = page(() => import('./pages/Collection'));
const Payment = page(() => import('./pages/Payment'));
const LedgerAdjustment = page(() => import('./pages/LedgerAdjustment'));
const LedgerReport = page(() => import('./pages/LedgerReport'));
const Suppliers = page(() => import('./pages/Suppliers'));
const Products = page(() => import('./pages/Products'));
const Purchases = page(() => import('./pages/Purchases'));
const PriceManager = page(() => import('./pages/PriceManager'));
const Barcodes = page(() => import('./pages/Barcodes'));
const Warranty = page(() => import('./pages/Warranty'));
const Repairs = page(() => import('./pages/Repairs'));
const Service = page(() => import('./pages/Service'));
const AdvancedSearch = page(() => import('./pages/AdvancedSearch'));
const CashBank = page(() => import('./pages/CashBank'));
const Shifts = page(() => import('./pages/Shifts'));
const DayBook = page(() => import('./pages/DayBook'));
const StockCount = page(() => import('./pages/StockCount'));
const OnlineOrders = page(() => import('./pages/OnlineOrders'));
const Courier = page(() => import('./pages/Courier'));
const BranchTransfer = page(() => import('./pages/BranchTransfer'));
const BranchReport = page(() => import('./pages/BranchReport'));
const BranchStock = page(() => import('./pages/BranchStock'));
const ProductSetup = page(() => import('./pages/ProductSetup'));
const Approvals = page(() => import('./pages/Approvals'));
const Expenses = page(() => import('./pages/Expenses'));
const Profit = page(() => import('./pages/Profit'));
const Reports = page(() => import('./pages/Reports'));
const Campaign = page(() => import('./pages/Campaign'));
const Users = page(() => import('./pages/Users'));
const Activity = page(() => import('./pages/Activity'));
const StaffSalary = page(() => import('./pages/StaffSalary'));
const BuyBack = page(() => import('./pages/BuyBack'));
const MyAttendance = page(() => import('./pages/MyAttendance'));
const Settings = page(() => import('./pages/Settings'));
const ErpColor = page(() => import('./pages/ErpColor'));
const PurchaseOrders = page(() => import('./pages/PurchaseOrders'));
const PublicInvoice = lazy(() => import('./pages/PublicInvoice'));
const PublicQuote = lazy(() => import('./pages/PublicQuote'));

const Router = PATH_ROUTES ? BrowserRouter : HashRouter;
/** /i/<key> (or #/i/<key>): a customer's invoice link (from the sale SMS) — shown without signing in. */
const linkToken = () => (/^\/i\/([A-Za-z0-9]{1,64})\/?$/.exec(currentRoute()) || [])[1] || '';
/** /q/<key> (or #/q/<key>): a quotation link (from the PC builder SMS) — shown without signing in, valid 3 days. */
const quoteToken = () => (/^\/q\/([A-Za-z0-9]{1,64})\/?$/.exec(currentRoute()) || [])[1] || '';

// The hash listener switches to public views after this render. Do not erase
// a valid public URL through the private router's fallback in the meantime.
function UnknownRoute() {
  return linkToken() || quoteToken() ? null : <Navigate to="/" replace />;
}
/** An old page address: open the new one, keeping ?filters. */
function Moved({ to }) {
  const { search } = useLocation();
  return <Navigate replace to={to + search} />;
}

function Guard({ perm, children }) {
  const can = useStore((s) => s.can);
  if (perm && !can(perm)) return <div className="empty"><b>You don't have access to this page</b><div>Ask an admin to grant the permission in Users & roles.</div></div>;
  return children;
}

/** Buy Back is for a mobile phone shop: shown only when Settings → Shop type → "Mobile phone shop" is ticked. */
function PhoneShopOnly({ children }) {
  const on = useStore((s) => s.settings?.imei_on === 'true');
  if (!on) return <div className="empty"><b>Buy Back is for mobile phone shops</b><div>Turn on “Mobile phone shop — use IMEI” in Settings → Shop to use it.</div></div>;
  return children;
}

export default function App() {
  const { theme, token, user, booting, bootError, boot, logout } = useStore();
  const [connected, setConnected] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setConnected(navigator.onLine);
    window.addEventListener('online', update); window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);
  const [pub, setPub] = useState(linkToken);
  const [pubQuote, setPubQuote] = useState(quoteToken);
  useEffect(() => {
    // Capture also covers lazy pages, portal dialogs and future native inputs.
    // Blur before the browser's wheel step; keep the wheel passive so the page scrolls.
    const guard = () => {
      const active = document.activeElement;
      const steppedInput = active instanceof HTMLInputElement && ['number', 'range', 'date', 'time', 'datetime-local', 'month', 'week'].includes(active.type);
      const closedSelect = active instanceof HTMLSelectElement && active.size <= 1;
      if (steppedInput || closedSelect) active.blur();
    };
    document.addEventListener('wheel', guard, {capture:true, passive:true});
    return () => document.removeEventListener('wheel', guard, true);
  }, []);
  useEffect(() => { const h = () => { setPub(linkToken()); setPubQuote(quoteToken()); }; window.addEventListener('hashchange', h); window.addEventListener('popstate', h); return () => { window.removeEventListener('hashchange', h); window.removeEventListener('popstate', h); }; }, []);

  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  // ERP Color: each user's own colour on this device, switched at sign-in.
  const accent = useStore((st) => st.accent), who = user?.username;
  useEffect(() => { useStore.setState({ accent: loadAccent(who), font: loadFont(who) }); }, [who]);
  useEffect(() => { applyAccent(accent); }, [accent]);
  const font = useStore((st) => st.font);
  useEffect(() => { applyFont(font); }, [font]);
  useEffect(() => { if (!pub && !pubQuote && token && !user && endpoint()) boot().catch(() => {}); }, [pub, pubQuote, token, user, boot]);
  useEffect(() => { if (user && !pub && !pubQuote) preloadPages(); }, [user, pub, pubQuote]);

  let body;
  if (pubQuote) body = <Suspense fallback={<Loading />}><PublicQuote token={pubQuote} /></Suspense>;
  else if (pub) body = <Suspense fallback={<Loading />}><PublicInvoice token={pub} /></Suspense>;
  else if (!token || !endpoint()) body = <Login />;
  else if (!user) {
    body = (
      <div className="auth"><div className="auth-card">
        {bootError ? <><div className="errbox">{bootError}</div><div className="row"><Btn kind="primary" onClick={() => boot().catch(() => {})}>Try again</Btn><Btn onClick={logout}>Sign out</Btn></div></> : <Loading label={booting ? 'Loading your shop' : 'Starting'} />}
      </div></div>
    );
  } else {
    body = (
      <Router future={{ v7_startTransition: true }}>
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<Dashboard />} />
              <Route path="pos" element={<Guard perm="pos"><POS /></Guard>} />
              <Route path="sales" element={<Guard perm="pos"><Sales /></Guard>} />
              <Route path="sales/:id" element={<Guard perm="pos"><Sales /></Guard>} />
              <Route path="sales-returns" element={<Guard perm="sales.return"><Sales key="returns" mode="returns" /></Guard>} />
              <Route path="sales-exchanges" element={<Guard perm="sales.return"><Sales key="exchanges" mode="exchanges" /></Guard>} />
              <Route path="buy-back" element={<Guard perm="buy_back"><PhoneShopOnly><BuyBack /></PhoneShopOnly></Guard>} />
              <Route path="quotation" element={<Guard perm="pos"><Quotation /></Guard>} />
              <Route path="customers" element={<Guard perm={{ any: ['customers.view', 'customers', 'collect'] }}><Customers /></Guard>} />
              <Route path="customers/:id" element={<Guard perm={{ any: ['customers.view', 'customers', 'collect'] }}><Customers /></Guard>} />
              <Route path="collection" element={<Guard perm="customers"><Collection /></Guard>} />
              <Route path="collection/:id" element={<Guard perm="customers"><Collection /></Guard>} />
              <Route path="payment" element={<Guard perm="suppliers"><Payment /></Guard>} />
              <Route path="payment/:id" element={<Guard perm="suppliers"><Payment /></Guard>} />
              <Route path="customer-ledger-adjustment" element={<Guard perm="*"><LedgerAdjustment kind="customer" /></Guard>} />
              <Route path="supplier-ledger-adjustment" element={<Guard perm="*"><LedgerAdjustment kind="supplier" /></Guard>} />
              <Route path="customer-ledger-report" element={<Guard perm="*"><LedgerReport kind="customer" /></Guard>} />
              <Route path="supplier-ledger-report" element={<Guard perm="*"><LedgerReport kind="supplier" /></Guard>} />
              <Route path="suppliers" element={<Guard perm="suppliers"><Suppliers /></Guard>} />
              <Route path="suppliers/:id" element={<Guard perm="suppliers"><Suppliers /></Guard>} />
              <Route path="products" element={<Guard perm={{ any: ['products.view', 'products'] }}><Products /></Guard>} />
              <Route path="product-setup" element={<Guard perm="products"><ProductSetup /></Guard>} />
              <Route path="approvals/:kind" element={<Approvals />} />
              <Route path="barcodes" element={<Guard perm="barcodes"><Barcodes /></Guard>} />
              <Route path="price-manager" element={<Guard perm="products"><PriceManager /></Guard>} />
              <Route path="purchases" element={<Guard perm="purchase"><Purchases /></Guard>} />
              <Route path="purchase-returns" element={<Guard perm="purchase"><Purchases key="returns" mode="returns" /></Guard>} />
              <Route path="purchase-new" element={<Guard perm="purchase"><Purchases key="new" mode="new" /></Guard>} />
              <Route path="purchase-orders" element={<Guard perm="purchase"><PurchaseOrders /></Guard>} />
              <Route path="warranty" element={<Guard perm="warranty"><Warranty /></Guard>} />
              <Route path="repairs" element={<Guard perm="repairs"><Repairs /></Guard>} />
              <Route path="repairs/:id" element={<Guard perm="repairs"><Repairs /></Guard>} />
              <Route path="service" element={<Guard perm="service"><Service /></Guard>} />
              <Route path="service/:id" element={<Guard perm="service"><Service /></Guard>} />
              <Route path="advanced-search" element={<AdvancedSearch />} />
              <Route path="cash-bank" element={<Guard perm="accounts"><CashBank /></Guard>} />
              {/* old addresses (bookmarks) open the renamed pages */}
              {[['stock', '/products'], ['pc-builder', '/quotation'], ['history', '/advanced-search'], ['prices', '/price-manager'], ['accounts', '/cash-bank']].map(([from, to]) => <Route key={from} path={from} element={<Moved to={to} />} />)}
              <Route path="branch-transfer" element={<Guard perm="products"><BranchTransfer /></Guard>} />
              <Route path="branch-stock" element={<Guard perm="reports"><BranchStock /></Guard>} />
              <Route path="branch-report" element={<Guard perm="reports"><BranchReport /></Guard>} />
              <Route path="online-orders" element={<Guard perm="pos"><OnlineOrders /></Guard>} />
              <Route path="courier" element={<Guard perm="pos"><Courier key="info" mode="info" /></Guard>} />
              <Route path="delivery-challan" element={<Guard perm="pos"><Courier key="challan" mode="challan" /></Guard>} />
              <Route path="delivery-report" element={<Guard perm="pos"><Courier key="report" mode="report" /></Guard>} />
              <Route path="stock-count" element={<Guard perm="products"><StockCount /></Guard>} />
              <Route path="daybook" element={<Guard perm="accounts"><DayBook /></Guard>} />
              <Route path="shifts" element={<Guard perm={{ any: ['pos', 'accounts'] }}><Shifts /></Guard>} />
              <Route path="profit" element={<Guard perm={['reports', 'cost']}><Profit /></Guard>} />
              <Route path="expenses" element={<Guard perm="expenses"><Expenses /></Guard>} />
              <Route path="reports" element={<Guard perm="reports"><Reports /></Guard>} />
              <Route path="sms-campaign" element={<Guard perm="campaign"><Campaign /></Guard>} />
              <Route path="users" element={<Guard perm="users"><Users /></Guard>} />
              <Route path="activity" element={<Guard perm="users"><Activity /></Guard>} />
              <Route path="staff-salary" element={<Guard perm="staff_salary"><StaffSalary /></Guard>} />
              <Route path="my-attendance" element={<MyAttendance />} />
              <Route path="settings" element={<Settings />} />
              <Route path="erp-color" element={<ErpColor />} />
              <Route path="*" element={<UnknownRoute />} />
            </Route>
          </Routes>
        </Suspense>
      </Router>
    );
  }
  return <><div className="online-app" inert={!connected ? '' : undefined} aria-hidden={!connected ? true : undefined}>{body}<Toasts /><NativeShell /><SelectPopup /></div>{!connected && <div role="alertdialog" aria-modal="true" aria-labelledby="connection-title" style={{position:'fixed',inset:0,zIndex:100000,display:'grid',placeItems:'center',background:'#0d1b2a',padding:24}}><div className="auth-card"><h2 id="connection-title">Internet connection required</h2><p>Karvio works online only. Reconnect to continue. Your current form stays open.</p></div></div>}</>;
}
