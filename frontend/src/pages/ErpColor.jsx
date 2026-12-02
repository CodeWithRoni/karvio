import { useEffect, useState } from 'react';
import { useStore } from '../lib/store';
import { PageHead, Btn, Tabs, Badge } from '../components/ui';
import { KARVIO, PRESETS, validHex } from '../lib/accent';
import { FONTS, WEIGHTS, familyOf, isDefaultFont } from '../lib/font';

/** Admin → ERP Color: every user picks the colour of the whole ERP for themselves, on this device. */
export default function ErpColor() {
  const { accent, setAccent, theme, setTheme, user, font, setFont } = useStore();
  const current = accent || KARVIO;
  const [hex, setHex] = useState(current);
  useEffect(() => { setHex(current); }, [current]);
  const pick = (v) => { if (validHex(v)) setAccent(v); };
  const typed = (v) => { const x = v.startsWith('#') ? v : `#${v}`; setHex(x); if (validHex(x)) setAccent(x); };

  return (
    <>
      <PageHead title="ERP Color" sub={`Choose the colour and the font of the whole ERP for ${user?.name || 'you'}. They are saved for your account on this device, and Light and Dark follow them.`} />
      <div className="ec-grid">
        <section className="card ec-card">
          <h2>Colour</h2>
          <div className="ec-swatches" role="radiogroup" aria-label="Preset colours">
            {PRESETS.map(([v, name]) => (
              <button key={v} type="button" role="radio" aria-checked={current === v} className={`ec-swatch ${current === v ? 'on' : ''}`} style={{ '--sw': v }} title={name} aria-label={name} onClick={() => pick(v)}>
                {current === v && <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 5 5 9-10" /></svg>}
              </button>
            ))}
          </div>
          <h3 className="ec-sub">Any colour</h3>
          <div className="ec-custom">
            <input type="color" value={validHex(hex) ? hex : current} onChange={(e) => pick(e.target.value)} aria-label="Pick any colour" />
            <input value={hex} onChange={(e) => typed(e.target.value.trim())} maxLength={7} spellCheck={false} aria-label="Colour code" placeholder="#f2c230" />
            <Btn onClick={() => setAccent('')} disabled={!accent}>Back to Karvio yellow</Btn>
          </div>
          {!validHex(hex) && <p className="field-hint" style={{ color: 'var(--bad)' }}>Use a colour code like #3b82f6.</p>}
          <h3 className="ec-sub">Theme</h3>
          <Tabs tabs={[['light', 'Light'], ['dark', 'Dark']]} value={theme} onChange={setTheme} />
        </section>

        <section className="card ec-card" aria-label="Preview">
          <h2>Preview</h2>
          <div className="ec-preview">
            <div className="ec-nav">
              <span className="ec-nav-item on">Point Of Sale</span>
              <span className="ec-nav-item">Sales</span>
              <span className="ec-nav-item">Customers</span>
            </div>
            <div className="ec-body">
              <div className="ec-row"><b>INV-1042</b><Badge tone="ok">Paid</Badge></div>
              <div className="ec-row muted">Laptop · 1 pcs<span className="num">62,000</span></div>
              <label className="ec-check"><input type="checkbox" defaultChecked /> Print a memo</label>
              <input placeholder="Search products" aria-label="Sample search box" />
              <div className="ec-btns"><Btn kind="primary">Complete sale</Btn><Btn>Hold</Btn></div>
            </div>
          </div>
          <p className="field-hint">Other users keep their own colour. Signing in on another computer or phone starts with Karvio yellow there.</p>
        </section>

        <section className="card ec-card ec-wide" aria-label="Font">
          <h2>Font</h2>
          <div className="ef-fonts" role="radiogroup" aria-label="Font">
            {FONTS.map(([id, name, , note]) => (
              <button key={id || 'default'} type="button" role="radio" aria-checked={font.font === id} className={`ef-font ${font.font === id ? 'on' : ''}`} style={{ fontFamily: familyOf(id) }} onClick={() => setFont({ font: id })}>
                <b>{name}</b><small>{note}</small>
              </button>
            ))}
          </div>
          <h3 className="ec-sub">Text weight</h3>
          <div className="ef-weights" role="radiogroup" aria-label="Text weight">
            {WEIGHTS.map(([w, label]) => <button key={w} type="button" role="radio" aria-checked={font.weight === w} className={font.weight === w ? 'on' : ''} style={{ fontWeight: w }} onClick={() => setFont({ weight: w })}>{label}</button>)}
          </div>
          <div className="ef-row">
            <label className="check"><input type="checkbox" checked={font.italic} onChange={(e) => setFont({ italic: e.target.checked })} /> <i>Italic</i></label>
            <Btn onClick={() => setFont({ font: '', weight: 400, italic: false })} disabled={isDefaultFont(font)}>Back to Karvio font</Btn>
          </div>
          <p className="ef-sample">Karvio ERP — Invoice INV-1042, Laptop 1 pcs, Total 62,000. কারভিও ইআরপি — বিক্রি, ক্রয়, স্টক।</p>
          <p className="field-hint">Headings and buttons keep their own weight; the chosen weight is for ordinary text. Bangla text always uses Hind Siliguri.</p>
        </section>
      </div>
    </>
  );
}
