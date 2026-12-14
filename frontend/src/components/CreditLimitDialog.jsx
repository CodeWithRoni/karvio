import { useEffect, useRef, useState } from 'react';
import { setCreditHook } from '../lib/api';
import { useStore } from '../lib/store';
import { Modal, Btn } from './ui';

/** Shown when a sale would take a customer's due above their credit limit (the server refuses it).
 *  Managers and staff can only change the payment; an Administrator may sell on credit anyway. */
export default function CreditLimitDialog() {
  const admin = useStore((s) => s.user?.role === 'admin');
  const [msg, setMsg] = useState('');
  const resolver = useRef(null);
  useEffect(() => {
    setCreditHook((message) => new Promise((resolve) => { resolver.current = resolve; setMsg(message); }));
    return () => setCreditHook(null);
  }, []);
  const done = (goOn) => { const r = resolver.current; resolver.current = null; setMsg(''); r?.(goOn); };
  if (!msg) return null;
  const text = msg.replace(/^Credit limit reached:\s*/, '');
  const [what, ...rest] = text.split(/(?<=\))\.\s+/);
  return (
    <Modal open size="sm" title="Credit limit reached" onClose={() => done(false)}
      footer={<>
        {admin && <Btn kind="danger" onClick={() => done(true)}>Sell on credit anyway</Btn>}
        <span className="spacer" />
        <Btn kind="primary" onClick={() => done(false)}>Change payment</Btn>
      </>}>
      <div className="credit-stop" role="alert">
        <p>{what}{rest.length ? '.' : ''}</p>
        {rest.length > 0 && <p className="muted">{rest.join('. ')}</p>}
        {admin && <p className="muted">You are an Administrator, so you can go on. Managers and staff can't.</p>}
      </div>
    </Modal>
  );
}
