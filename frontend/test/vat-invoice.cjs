// VAT on invoices: receipt and A4 (classic + business) show "incl. VAT", the VAT part, the price without VAT and the BIN;
// "choose" mode only when the invoice asks; totals never change.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),esbuild=require('esbuild'),React=require('react');
let checks=0;const ok=(c,m)=>{assert.ok(c,m);checks++;};
function load(file,imports){const module={exports:{}};vm.runInNewContext(esbuild.transformSync(fs.readFileSync(path.join(__dirname,'../src',file),'utf8'),{format:'cjs',loader:'jsx'}).code,{module,exports:module.exports,React,require:n=>{assert(n in imports,'Unmocked dependency '+n);return imports[n];},console,Date});return module.exports;}
const state={settings:{currency:'Tk',invoice_template:'classic',shop_name:'Vat shop',vat_enabled:'true',vat_rate:'5',vat_label:'VAT',vat_bin:'001234567-0101',vat_mode:'always'},units:[]};
const store={getState:()=>state};
const format=load('lib/format.js',{'./store':{useStore:store,shopDay:()=>'2026-12-05'},'./round':load('lib/round.js',{})});
const vat=load('lib/vat.js',{});
const exportMocks={esc:x=>String(x??''),shopContacts:()=>'',printHtml:()=>{}};
const qrMock={qrSvg:()=>'<svg></svg>',invoiceQr:()=>'',logoImg:()=>''};
const imei=load('lib/imei.js',{'./store':{useStore:store}});
const docs=load('lib/salesDocs.js',{'./platform':{footerLine:()=>'karvio.bd · For Software: 01913354321'},'./imei':imei,'./vat':vat,'./qr':qrMock,'./store':{useStore:store},'./format':format,'./export':exportMocks,'./pdfPages':{pdfPages:()=>{}}});
const receipt=load('lib/receipt.js',{'./imei':imei,'./vat':vat,'./qr':qrMock,'./quotationTotals':{quotationTotals:()=>({})},'./store':{useStore:store},'./format':format,'./export':exportMocks,'./salesDocs':docs,'./partyDocs':{printParties:()=>{}}});
const detail={sale:{invoice_no:'INV-1',date:'2026-12-05',created_at:'2026-12-05T10:00:00',customer_name:'Walk-in',user_name:'admin',subtotal:1050,discount:0,total:1050,paid:1050,due:0,status:'active',payments:'[]'},items:[{name:'Router',qty:1,price:1050,total:1050,unit:'pcs'}],customer:null,returns:[]};
// the maths: 1050 incl. 5% → VAT 50, without VAT 1000
const v=vat.invoiceVat(detail,state.settings);ok(v.vat===50&&v.net===1000,'5% inside 1050 = 50');
ok(vat.invoiceVat(detail,{...state.settings,vat_enabled:'false'})===null,'off → nothing');
ok(vat.invoiceVat(detail,{...state.settings,vat_mode:'choose'})===null&&vat.invoiceVat({...detail,vat:true},{...state.settings,vat_mode:'choose'}).vat===50,'choose → only when asked');
let h=receipt.receiptHtml(detail,80);
ok(h.includes('TOTAL (incl. VAT)')&&h.includes('VAT 5% included')&&h.includes('Price without VAT')&&h.includes('001234567-0101'),'receipt shows VAT');
h=docs.saleInvoiceHtml(detail);
ok(h.includes('VAT INVOICE')&&h.includes('VAT 5% included')&&h.includes('001234567-0101'),'A4 classic shows VAT');
state.settings.invoice_template='business';h=docs.saleInvoiceHtml(detail);
ok(h.includes('GRAND TOTAL (incl. VAT)')&&h.includes('VAT 5% included')&&h.includes('Reg. (BIN)'),'A4 business shows VAT');
state.settings.vat_mode='choose';state.settings.invoice_template='classic';
ok(!receipt.receiptHtml(detail,80).includes('VAT')&&!docs.saleInvoiceHtml(detail).includes('VAT'),'choose mode, not asked → no VAT');
ok(receipt.receiptHtml({...detail,vat:true},80).includes('VAT 5% included'),'choose mode, asked → VAT');
console.log('VAT invoice: '+checks+' checks passed');
