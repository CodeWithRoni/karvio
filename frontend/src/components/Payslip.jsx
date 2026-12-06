// A payslip on screen (white A4 page) with a Print button.
import { Modal, Btn } from './ui';
import { printFonts } from '../lib/export';
import { payslipDoc, printPayslip, KIND_LABEL } from '../lib/payslip';

const DESK = 'html{background:#dfe5ec}body{background:#fff!important;margin:14px auto!important;box-shadow:0 2px 12px rgba(0,0,0,.28);width:210mm!important;padding:12mm!important;box-sizing:border-box}';
export default function Payslip({ slip, onClose }) {
  const srcDoc = `<!doctype html><html><head><meta charset="utf-8"><style>${printFonts}</style></head><body>${payslipDoc(slip)}<style>${DESK}</style></body></html>`;
  return (
    <Modal open size="doc" title={`${KIND_LABEL[slip.kind] || 'Payslip'} ${slip.slip}`} onClose={onClose}
      footer={<><Btn onClick={onClose}>Close</Btn><Btn kind="primary" onClick={() => printPayslip(slip)}>Print</Btn></>}>
      <iframe className="doc-frame" title={`Payslip ${slip.slip}`} srcDoc={srcDoc} sandbox="allow-same-origin" />
    </Modal>
  );
}
