// My Attendance: the signed-in person's own month (read only) and their own payslips.
import { useState } from 'react';
import { api } from '../lib/api';
import { money, fdate, today } from '../lib/format';
import { useApi, PageHead, Btn, ErrorBox, Loading, Empty } from '../components/ui';
import Payslip from '../components/Payslip';
import { KIND_LABEL } from '../lib/payslip';
import { MonthNav, MarkLegend, WD, MARK_TITLE } from './StaffSalary';

export default function MyAttendance() {
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const q = useApi('hr.mine', { month }, [month]);
  const d = q.data;
  const [slip, setSlip] = useState(null);
  const open = async (id) => setSlip(await api('hr.slip', { id }));
  const days = (list) => (list.length ? list.map((n) => `${n}`).join(', ') : '—');
  return (
    <div className="page">
      <PageHead title="My Attendance" sub={d ? `${d.name} · read only` : 'Read only'} />
      <ErrorBox error={q.error} onRetry={q.reload} />
      {!d && q.loading && <Loading />}
      {d && <>
        <div className="hr-bar"><MonthNav month={month} name={d.month_name} onChange={setMonth} /><MarkLegend /></div>
        <div className="kpis hr-kpis">
          <div className="kpi"><span>Present</span><b className="up">{d.counts.P}</b><small>of {d.counts.working} working days</small></div>
          <div className="kpi"><span>Absent</span><b className="down">{d.counts.A}</b><small>{d.counts.A ? `on ${days(d.dates.A)}` : 'none'}</small></div>
          <div className="kpi"><span>Paid leave</span><b>{d.counts.L}</b><small>{d.counts.L ? `on ${days(d.dates.L)}` : 'none'}</small></div>
          <div className="kpi"><span>Half day</span><b className="warn">{d.counts.H}</b><small>{d.counts.H ? `on ${days(d.dates.H)}` : 'none'}</small></div>
        </div>
        <div className="card hr-grid-card">
          <table className="hr-att hr-att-mine">
            <thead><tr>{d.days.map((x) => <th key={x.d} className={x.hol ? 'hol' : x.off ? 'off' : ''} title={x.hol || (x.off ? 'Weekly holiday' : '')}><span>{x.d}<small>{WD[x.wd]}</small></span></th>)}</tr></thead>
            <tbody><tr>{d.days.map((x) => {
              if (x.out) return <td key={x.d} className="out" />;
              if (x.hol) return <td key={x.d} className="hol" title={x.hol} />;
              if (x.off) return <td key={x.d} className="off" />;
              const future = x.date > d.today && !x.mark;
              return <td key={x.d}><span className={`hr-c hr-c-${x.mark || 'P'} ${x.mark ? '' : 'auto'}`} title={`${fdate(x.date)}: ${MARK_TITLE[x.mark]}`}>{future ? '' : x.mark || 'P'}</span></td>;
            })}</tr></tbody>
          </table>
        </div>
        <div className="card" style={{ marginTop: 16 }}>
          <div className="card-head"><h2>My payslips</h2></div>
          {!d.slips.length ? <Empty compact title="No payslips yet" icon="receipt" /> : (
            <table className="hr-list"><thead><tr><th>Month</th><th>Slip</th><th>What</th><th>Paid on</th><th className="r">Amount</th><th /></tr></thead>
              <tbody>{d.slips.map((s) => <tr key={s.id}><td>{s.month_name}</td><td>{s.slip}</td><td>{KIND_LABEL[s.kind]}</td><td>{fdate(s.date)}</td><td className="r"><b>{money(s.amount)}</b></td>
                <td className="r"><Btn size="sm" onClick={() => open(s.id)}>View / print</Btn></td></tr>)}</tbody></table>
          )}
        </div>
      </>}
      {slip && <Payslip slip={slip} onClose={() => setSlip(null)} />}
    </div>
  );
}
