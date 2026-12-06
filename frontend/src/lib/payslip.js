// Salary, advance and commission payslips (Staff & Salary, My Attendance): one A4 document per payment.
import { money, fdate } from './format';
import { esc } from './export';
import { docOpen, docHead, docWrap, printDocs, amountInWords } from './salesDocs';

export const KIND_TITLE = { salary: 'SALARY PAYSLIP', advance: 'SALARY ADVANCE', commission: 'COMMISSION PAYSLIP' };
export const KIND_LABEL = { salary: 'Salary', advance: 'Advance', commission: 'Commission' };
const ROLE = { admin: 'Admin', manager: 'Manager', sales: 'Sales staff', technician: 'Technician' };
const tk = (v) => `Tk ${money(v, false)}`;

export function payslipHtml(s) {
  const d = s.detail || {}, line = (label, value, cls = '') => `<tr class="${cls}"><td>${label}</td><td class="r">${value}</td></tr>`;
  let rows = '';
  if (s.kind === 'salary') {
    const days = d.working_days ? `${d.worked} of ${d.my_days}${d.my_days !== d.working_days ? ` (month has ${d.working_days})` : ''}` : '—';
    const marks = [d.absent ? `${d.absent} absent` : '', d.half ? `${d.half} half day` : '', d.leave ? `${d.leave} leave` : ''].filter(Boolean).join(', ');
    rows = line('Monthly salary', tk(d.salary))
      + (d.salary_for_days !== d.salary ? line(`Salary for the days employed (${d.my_days} of ${d.working_days})`, tk(d.salary_for_days)) : '')
      + (d.cut ? line('Absent / half day cut', `− ${tk(d.cut)}`) : '')
      + (d.advance ? line('Advance taken', `− ${tk(d.advance)}`) : '')
      + (d.other ? line(`Other cut${d.other_note ? ` (${esc(d.other_note)})` : ''}`, `− ${tk(d.other)}`) : '')
      + (d.bonus ? line('Bonus', `+ ${tk(d.bonus)}`) : '')
      + line('<b>Net salary for the month</b>', `<b>${tk(d.net)}</b>`)
      + (d.paid_before ? line('Paid before', `− ${tk(d.paid_before)}`) : '');
    rows = `<tr><td colspan="2" class="sm">Days worked: <b>${esc(days)}</b>${marks ? ` — ${esc(marks)}` : ''}</td></tr>${rows}`;
  } else if (s.kind === 'commission') {
    rows = line(`Commission for ${esc(s.month_name)} (Reports hub → Staff commission)`, tk(d.commission)) + (d.commission_paid_before ? line('Paid before', `− ${tk(d.commission_paid_before)}`) : '');
  } else rows = line(`Advance against the salary of ${esc(s.month_name)}`, tk(s.amount));
  return `${docOpen()}${docHead(KIND_TITLE[s.kind] || 'PAYSLIP', `<b>${esc(s.slip)}</b><br>${esc(s.month_name)}<br>Paid ${esc(fdate(s.date))}${s.account ? ` · ${esc(s.account)}` : ''}`)}
    ${s.status !== 'active' ? '<div class="cx">CANCELLED — this payment was cancelled in Expenses</div>' : ''}
    <div class="meta"><div class="box"><b class="t">Paid to</b><b>${esc(s.staff)}</b><div>${esc(ROLE[s.role] || s.role || '')}</div></div>
      <div class="box"><b class="t">Payment</b><div>${esc(KIND_LABEL[s.kind] || '')} for <b>${esc(s.month_name)}</b></div><div class="sm">Paid by ${esc(s.by || '')}</div></div></div>
    <table class="tot" style="width:100%"><tbody>${rows}<tr class="g"><td><b>Paid now</b></td><td class="r"><b>${tk(s.amount)}</b></td></tr></tbody></table>
    <div class="sm" style="margin-top:8px">In words: ${esc(amountInWords(s.amount))}</div>
    <div class="foot" style="margin-top:46px"><span>Received by (${esc(s.staff)}): ____________________</span><span>Authorised by: ____________________</span></div></div>`;
}
export const payslipDoc = (s) => docWrap([payslipHtml(s)]);
export const printPayslip = (s) => printDocs([payslipHtml(s)]);
