import { useEffect, useState } from 'react';
import { useStore } from '../lib/store';
import { api, getApiConfig, setApiConfig, testConnection, endpoint, isOffline, setToken } from '../lib/api';
import { SHOP_DOMAIN, shopApiUrl, shopOf } from '../config';
import { Btn, Field } from '../components/ui';
import { readBrand } from '../lib/brand';

export default function Login() {
  const login = useStore((s) => s.login);
  const [cfg, setCfg] = useState(getApiConfig());
  // Shop-address apps: the shop this device is connected to, and the name typed on the connect screen.
  const [shop, setShop] = useState(() => shopOf(endpoint()));
  const [shopInput, setShopInput] = useState(() => shopOf(endpoint()));
  const [showApi, setShowApi] = useState(!endpoint());
  const [f, setF] = useState({ username: '', password: '' });
  const [busy, setBusy] = useState(false);
  // why the last session ended (e.g. outside working hours) — shown once
  const [err, setErr] = useState(() => { const n = useStore.getState().authNote || ''; return /sign in again|please sign in/i.test(n) ? '' : n; });
  useEffect(() => { if (useStore.getState().authNote) useStore.setState({ authNote: '' }); }, []);
  const [ok, setOk] = useState('');
  // Branches: picked on the sign-in screen (the list comes from Settings → Branches; the first one is the main branch).
  const [branches, setBranches] = useState([]);
  const [branch, setBranch] = useState(() => { try { return localStorage.getItem('karvio_branch') || ''; } catch { return ''; } });
  useEffect(() => {
    let live = true;
    if (endpoint() && !showApi) api('login.branches').then((r) => { if (!live || !r?.on) return setBranches([]); setBranches(r.list); setBranch((b) => (r.list.some((x) => x.id === b) ? b : r.list[0]?.id || '')); }).catch(() => {});
    return () => { live = false; };
  }, [showApi, cfg.scriptUrl]);
  const [setup, setSetup] = useState(false);
  const [owner, setOwner] = useState({name:'',setup_key:'',password:'',confirm:''});
  // Forgotten Administrator password: the one-time reset key from Karvio support and a new password.
  const [forgot, setForgot] = useState(false);
  const [reset, setReset] = useState({reset_key:'',password:'',confirm:''});
  const resetOwner = async e => {
    e.preventDefault();setErr('');setOk('');
    if(reset.password!==reset.confirm){setErr('The passwords do not match.');return;}
    setBusy(true);
    try {
      await api('owner.reset',{reset_key:reset.reset_key.trim(),new_password:reset.password});
      setReset({reset_key:'',password:'',confirm:''});setForgot(false);
      setF({username:'admin',password:''});setOk('Password changed. Sign in as admin with your new password.');
    }catch(error){setErr(error.message);}
    setBusy(false);
  };
  useEffect(() => {
    let active=true;
    if (!isOffline() && endpoint()) testConnection(endpoint()).then(r=>{if(active)setSetup(r.backend==='supabase'&&r.requiresSetup===true);}).catch(()=>{});
    return ()=>{active=false;};
  }, []);
  const initialize = async e => {
    e.preventDefault();setErr('');
    if(owner.password!==owner.confirm){setErr('The passwords do not match.');return;}
    setBusy(true);
    try {
      await api('owner.initialize',{name:owner.name,setup_key:owner.setup_key,password:owner.password});
      setOwner({name:'',setup_key:'',password:'',confirm:''});setSetup(false);
      setF({username:'admin',password:''});setOk('Owner account created. Sign in with your chosen password.');
    }catch(error){setErr(error.message);}
    setBusy(false);
  };

  const saveApi = async (e) => {
    e.preventDefault(); setErr(''); setOk(''); setBusy(true);
    try {
      const url = (cfg.proxyUrl || cfg.scriptUrl || '').trim();
      if (!url) throw new Error('Paste your shop API URL first.');
      const r = await testConnection(url);
      setApiConfig(cfg); setOk(`Connected to ${r.app} v${r.version}`); setSetup(r.backend==='supabase'&&r.requiresSetup===true); setShowApi(false);
    } catch (e2) { setErr(e2.message); }
    setBusy(false);
  };
  const connectShop = async (e) => {
    e.preventDefault(); setErr(''); setOk('');
    const name = shopInput.trim().toLowerCase().replace(new RegExp(`\\.${SHOP_DOMAIN.replace(/\./g, '\\.')}$`), '');
    if (!/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(name)) { setErr('Type your shop address: English letters, numbers and dashes, as given by Karvio.'); return; }
    setBusy(true);
    const url = shopApiUrl(name);
    try {
      const r = await testConnection(url);
      setToken(null); // a sign-in from another shop is never sent here
      const next = { ...cfg, scriptUrl: url, proxyUrl: '' };
      setApiConfig(next); setCfg(next); setShop(name); setShowApi(false);
      setSetup(r.backend === 'supabase' && r.requiresSetup === true);
    } catch (e2) {
      const m = String(e2?.message || '');
      setErr(/paused|subscription/i.test(m) ? m
        : /internet|offline/i.test(m) ? m
        : `No Karvio shop found at ${name}.${SHOP_DOMAIN}. Check the address, or ask Karvio for it.`);
    }
    setBusy(false);
  };
  const submit = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { await login(f.username, f.password, branches.length ? branch : ''); } catch (e2) { setErr(e2.message); setBusy(false); }
  };

  // After the first sign-in on this device, the shop's own name and logo greet staff here.
  const brand = !showApi && !setup && !isOffline() ? readBrand(endpoint()) : null;
  const initials = brand ? brand.name.split(/\s+/).filter(Boolean).slice(0, 3).map((w) => w[0]).join('').toUpperCase() : '';
  return (
    <div className={`auth ${brand ? 'branded' : ''}`}>
      {brand && (
        <div className="auth-brand">
          {brand.logo ? <img className="auth-shop-logo" src={brand.logo} alt="" /> : <div className="auth-initials" aria-hidden="true">{initials}</div>}
          <h2>{brand.name}</h2>
          {(brand.address || brand.phone) && <p>{[brand.address, brand.phone].filter(Boolean).join(' · ')}</p>}
          <ul>{['Point of sale with barcode and serial tracking', 'Warranty claims, repairs and service jobs', 'Customer dues, accounts and daily reports'].map((t) => <li key={t}><span aria-hidden="true">✓</span>{t}</li>)}</ul>
        </div>
      )}
      <div className="auth-card">
        {!brand && <img className="auth-logo" src={`${import.meta.env.BASE_URL}karvio-logo.png`} alt="Karvio" />}
        {showApi && SHOP_DOMAIN ? (
          <>
            <h1>Connect your shop</h1>
            <p className="muted">Type your shop's Karvio address. You only do this once on this device.</p>
            <form onSubmit={connectShop}>
              <Field label="Shop address">
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input value={shopInput} onChange={(e) => { setShopInput(e.target.value); setErr(''); }} placeholder="yourshop" autoFocus autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="url" maxLength={60} style={{ flex: 1, minWidth: 0 }} aria-describedby="shop-domain" />
                  <span id="shop-domain" className="muted" style={{ whiteSpace: 'nowrap' }}>.{SHOP_DOMAIN}</span>
                </div>
              </Field>
              {err && <div className="errbox">{err}</div>}
              <Btn kind="primary" size="lg" busy={busy} type="submit">Connect</Btn>
              {shop && <button type="button" className="link" onClick={() => { setShopInput(shop); setErr(''); setShowApi(false); }}>Back to {shop}.{SHOP_DOMAIN}</button>}
            </form>
          </>
        ) : showApi ? (
          <>
            <h1>Connect your shop</h1>
            <p className="muted">Paste your shop's Karvio server address (Supabase). You can change it later in Settings.</p>
            <form onSubmit={saveApi}>
              <Field label="Shop API URL"><input value={cfg.scriptUrl || ''} onChange={(e) => setCfg({ ...cfg, scriptUrl: e.target.value })} placeholder="https://…/functions/v1/karvio-api" autoFocus /></Field>
              <Field label="Custom proxy domain (optional)" hint="Only if you route the API through your own domain."><input value={cfg.proxyUrl || ''} onChange={(e) => setCfg({ ...cfg, proxyUrl: e.target.value })} placeholder="https://api.yourshop.com" /></Field>
              {err && <div className="errbox">{err}</div>}
              <Btn kind="primary" size="lg" busy={busy} type="submit">Test & save connection</Btn>
              {endpoint() && <button type="button" className="link" onClick={() => setShowApi(false)}>Back to sign in</button>}
            </form>
          </>
        ) : forgot ? (
          <>
            <h1>Forgot password</h1>
            <p className="muted">For the Administrator account (admin). Ask Karvio support for a one-time reset key, then choose a new password. Every device is signed out. Other users: ask your Administrator to reset your password.</p>
            <form onSubmit={resetOwner}>
              <Field label="Reset key"><input value={reset.reset_key} onChange={e=>{setReset({...reset,reset_key:e.target.value});setErr('');}} required autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus /></Field>
              <Field label="New password (at least 12 characters)"><input type="password" value={reset.password} onChange={e=>setReset({...reset,password:e.target.value})} required minLength={12} autoComplete="new-password" /></Field>
              <Field label="Confirm new password"><input type="password" value={reset.confirm} onChange={e=>setReset({...reset,confirm:e.target.value})} required minLength={12} autoComplete="new-password" /></Field>
              {err && <div className="errbox">{err}</div>}
              <Btn kind="primary" size="lg" busy={busy} type="submit">Set new password</Btn>
              <button type="button" className="link" onClick={() => { setForgot(false); setErr(''); }}>Back to sign in</button>
            </form>
          </>
        ) : setup ? (
          <>
            <h1>Set up your fresh shop</h1>
            <p className="muted">Create your Administrator account. Username: admin. Your shop starts with no old products or transactions.</p>
            <form onSubmit={initialize}>
              <Field label="Your name"><input value={owner.name} onChange={e=>setOwner({...owner,name:e.target.value})} required maxLength={100} autoComplete="name" /></Field>
              <Field label="One-time setup key"><input type="password" value={owner.setup_key} onChange={e=>setOwner({...owner,setup_key:e.target.value})} required autoComplete="off" /></Field>
              <Field label="Choose a password (at least 12 characters)"><input type="password" value={owner.password} onChange={e=>setOwner({...owner,password:e.target.value})} required minLength={12} autoComplete="new-password" /></Field>
              <Field label="Confirm password"><input type="password" value={owner.confirm} onChange={e=>setOwner({...owner,confirm:e.target.value})} required minLength={12} autoComplete="new-password" /></Field>
              {err && <div className="errbox">{err}</div>}
              <Btn kind="primary" size="lg" busy={busy} type="submit">Create Administrator account</Btn>
              {/* The web app on a shop's own address needs no API setting: only the apps (Change shop) and development show it. */}
              {(SHOP_DOMAIN || import.meta.env.DEV) && <button type="button" className="link" onClick={()=>setShowApi(true)}>{SHOP_DOMAIN ? 'Change shop' : 'Change API connection'}</button>}
            </form>
          </>
        ) : (
          <>
            <h1>Sign in</h1>
            <p className="muted">{brand && !ok ? `Welcome back to ${brand.name}.` : isOffline() ? 'Offline — this computer has a separate database. Your online shop data is not shown or synced here.' : ok || 'Online shop — sign in with your existing shop account.'}</p>
            <form onSubmit={submit}>
              <Field label="Username"><input value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} autoComplete="username" autoFocus required /></Field>
              <Field label="Password"><input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="current-password" required /></Field>
              {branches.length > 0 && <Field label="Branch"><select value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Sign in to branch">{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>}
              {err && <div className="errbox">{err}</div>}
              <Btn kind="primary" size="lg" busy={busy} type="submit">Sign in</Btn>
              {!isOffline() && endpoint() && <button type="button" className="link" onClick={() => { setErr(''); setOk(''); setForgot(true); }}>Forgot password?</button>}
              {SHOP_DOMAIN && shop && <button type="button" className="link" onClick={() => { setErr(''); setOk(''); setShowApi(true); }}>{shop}.{SHOP_DOMAIN} · Change shop</button>}
              {!SHOP_DOMAIN && import.meta.env.DEV && !isOffline() && <button type="button" className="link" onClick={() => setShowApi(true)}>Change API connection</button>}
            </form>
            {brand && <p className="auth-powered">Powered by <b>Karvio</b></p>}
          </>
        )}
      </div>
    </div>
  );
}
