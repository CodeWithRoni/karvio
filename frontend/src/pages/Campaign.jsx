import React, { useState } from 'react';
import { api } from '../lib/api';
import { PageHead, Tabs, Btn, Modal, Field, useApi, useAction, ErrorBox, Loading } from '../components/ui';
import './Campaign.css';

function message(name, body, shop) {
  return 'Dear ' + name + ',\n' + body.trim() + '\n' + shop;
}

function parts(text) {
  if (/[^\x20-\x7e\r\n]|`/.test(text)) return text.length <= 70 ? 1 : Math.ceil(text.length / 67);
  const length = text.length + (text.match(/[\^{}\\\[\]~|€]/g) || []).length;
  return length <= 160 ? 1 : Math.ceil(length / 153);
}

export default function Campaign() {
  const [tab, setTab] = useState('compose');
  const list = useApi('campaign.list', {}, [tab]);
  const [busy, run] = useAction();
  const [body, setBody] = useState('');
  const [template, setTemplate] = useState('');
  const [phone, setPhone] = useState('');
  const [search, setSearch] = useState('');
  const [when, setWhen] = useState('');
  const [rate, setRate] = useState('');
  const [selected, setSelected] = useState(new Set());
  const [review, setReview] = useState(null);
  const d = list.data;
  if (!d) return list.error ? <ErrorBox error={list.error} onRetry={list.reload}/> : <Loading/>;
  const contacts = Object.values(d.people).sort((a,b) => a.name.localeCompare(b.name));
  const visible = contacts.filter(c => [c.name,c.phone,c.address].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  const valid = contacts.filter(c => c.phone && !c.blocked);
  const chosen = valid.filter(c => selected.has(c.id));
  const recipients = [...new Map(chosen.map(c => [c.phone,c])).values()];
  const count = body.trim() ? recipients.reduce((n,c) => n + parts(message(c.name,body,d.shop)),0) : 0;
  const preview = message(recipients[0]?.name || '{Customer Name}',body || 'Your greeting here',d.shop);
  const cost = rate !== '' && Number(rate)>=0 ? ' · ≈ ৳'+(count*rate).toFixed(2) : '';
  const summary = recipients.length+(recipients.length===1?' recipient':' recipients')+' · '+count+(count===1?' SMS part':' SMS parts')+cost;
  const canSend = d.ready && !!body.trim() && !busy;
  async function save(payload) {
    try {
      await run(() => api('campaign.save', payload), 'Campaign updated');
    } catch { return; }
    setReview(null);
    if (payload.op==='send') {
      setSelected(new Set());
      setWhen('');
      setTab('history');
    }
    await list.reload();
  }
  function ask(title, payload, description) {
    setReview({title,payload,description});
  }
  return <div className="campaign">
    <PageHead title="SMS Campaign" sub="Personal greetings from your shop">
      <span className="badge" style={{color:d.ready?"var(--green)":"var(--muted)"}}>{d.ready ? 'SMS gateway enabled' : 'Enable SMS gateway in Settings'}</span>
      <Btn onClick={() => list.reload()}>Refresh</Btn>
    </PageHead>
    <Tabs tabs={[[ 'compose','Compose' ],['history','History'],['blocked','Opt-out']]} value={tab} onChange={setTab}/>
    <ErrorBox error={list.error}/>
    {tab==='compose' && <div className="cmp-grid">
      <section className="card">
        <div className="row"><h2>Recipients</h2><b>{recipients.length} selected</b></div>
        <div className="row">
          <Btn onClick={()=>setSelected(new Set(valid.map(c=>c.id)))}>All customers</Btn>
          <Btn onClick={()=>setSelected(new Set())}>Clear selection</Btn>
        </div>
        <input type="search" placeholder="Search name, phone or address" value={search} onChange={e=>setSearch(e.target.value)}/>
        <div className="cmp-scroll">
          {visible.map(c=><label key={c.id}>
            <input type="checkbox" disabled={!c.phone || c.blocked} checked={!!c.phone && !c.blocked && selected.has(c.id)}
              onChange={e=>{ const next=new Set(selected); if(e.target.checked) next.add(c.id); else next.delete(c.id); setSelected(next); }}/>
            <span>{c.name}<small>{c.address}</small></span>
            <span>{c.phone || 'No valid number'}{c.blocked && <small>Opted out</small>}</span>
          </label>)}
          {!visible.length && <p>No matching customers</p>}
        </div>
        <small>First valid Bangladesh mobile per customer. Duplicate and opted-out numbers are excluded. Select only customers who agreed to receive messages.</small>
      </section>
      <section className="card">
        <h2>Write greeting</h2>
        <select aria-label="Use template" value="" onChange={e=>{const t=d.templates.find(t=>t.name===e.target.value); if(t){setTemplate(t.name); setBody(t.body);}}}>
          <option value="">Use a saved template</option>
          {d.templates.map(t=><option key={t.name}>{t.name}</option>)}
        </select>
        <textarea rows={4} maxLength={1000} placeholder="Write your message in Bangla or English" value={body} onChange={e=>setBody(e.target.value)}/>
        <div className="row">
          <input placeholder="Template name" maxLength={80} value={template} onChange={e=>setTemplate(e.target.value)}/>
          <Btn disabled={busy || !template.trim() || !body.trim()} onClick={()=>save({op:'template',name:template,body})}>Save template</Btn>
          {d.templates.some(t=>t.name===template) && <Btn onClick={()=>ask('Delete template',{op:'remove',name:template},template)}>Delete</Btn>}
        </div>
        <b>SMS preview</b>
        <div className="cmp-preview">{preview}</div>
        <div className="row">
          <input type="tel" placeholder="Your test mobile" value={phone} onChange={e=>setPhone(e.target.value)}/>
          <Btn disabled={!phone || !canSend} onClick={()=>ask('Send test SMS',{op:'test',body,phone},'One test to '+phone+' using your user name')}>Test SMS</Btn>
        </div>
        <div className="row">
          <Field label="Schedule · Bangladesh time" hint="Leave blank to send now"><input type="datetime-local" value={when} onChange={e=>setWhen(e.target.value)}/></Field>
          <Field label="৳ per SMS part"><input type="number" min="0" step="0.01" placeholder="Enter rate" value={rate} onChange={e=>setRate(e.target.value)}/></Field>
        </div>
        <small>Up to 10 recipients per batch, with remaining batches processed each minute. Charges depend on your gateway.</small>
        <div className="row"><b>{summary}</b>
          <Btn kind="primary" disabled={!canSend || !count} onClick={()=>ask(when?'Schedule SMS':'Send now',
            {op:'send',body,when,ids:recipients.map(c=>c.id),phones:recipients.map(c=>c.phone)},
            summary+'\n'+(when?when.replace('T',' ')+' (Bangladesh)':'Send now')+'\n\n'+preview)}>Review &amp; {when?'schedule':'send'}</Btn>
        </div>
      </section>
    </div>}
    {tab==='blocked' && <section className="card">
      <h2>Campaign opt-out</h2>
      <div className="row"><input type="tel" placeholder="Mobile number" value={phone} onChange={e=>setPhone(e.target.value)}/>
        <Btn disabled={!phone || busy} onClick={()=>save({op:'block',phone})}>Opt out</Btn></div>
      {d.blocked.map(n=><div key={n} className="row"><b>{n}</b><Btn onClick={()=>ask('Allow messages',{op:'allow',phone:n},'Confirm renewed consent for '+n)}>Allow again</Btn></div>)}
    </section>}
    {tab==='history' && <section className="card">
      <h2>SMS history</h2>
      <small>Refresh to check gateway updates. Sent means accepted by the gateway. Only failed messages can be retried.</small>
      {!d.jobs.length && <p>No campaigns yet</p>}
      {d.jobs.map(j=><details key={j.id}>
        <summary>{j.when.replace('T',' ')} · {j.test?'Test · ':''}{j.by} · {j.rows.length} recipients · {j.body.slice(0,55)}</summary>
        <div className="row">
          {j.rows.some(r=>r.status==='pending') && <Btn onClick={()=>ask('Cancel pending messages',{op:'cancel',id:j.id},j.body)}>Cancel pending</Btn>}
          {j.rows.some(r=>r.status==='failed') && <Btn disabled={!d.ready} onClick={()=>ask('Retry failed SMS',{op:'retry',id:j.id},j.rows.filter(r=>r.status==='failed').length+' failed · '+j.body)}>Retry failed</Btn>}
        </div>
        {j.rows.map(r=><details key={r.phone}><summary>{r.name} · {r.phone} · {r.status} · {r.at?.replace('T',' ')}</summary>
          <div className="cmp-preview">{message(r.name,j.body,j.shop)}</div></details>)}
      </details>)}
    </section>}
    {review && <Modal open title={review.title} onClose={()=>setReview(null)} footer={<>
      <Btn disabled={busy} onClick={()=>setReview(null)}>Back</Btn>
      <Btn kind="primary" busy={busy} onClick={()=>save(review.payload)}>{review.title}</Btn></>}>
      <div className="cmp-preview">{review.description}</div>
    </Modal>}
  </div>;
}
