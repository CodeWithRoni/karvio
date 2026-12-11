// Buy back: a phone sold by the shop comes back (cut %, money: cash / due first / advance / exchange), goes into
// "<product> (Used)" at the price paid, sells again, comes back again; outside phones with a new seller (address, NID);
// the life of the phone in Advanced search; cancel rules; purchase screens leave buy backs alone.
import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
const PW='bb-owner-password-1';
apply(createRuntime(state).initialize({name:'BB owner',password:PW}));
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state)).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const token=call('login',{username:'admin',password:PW}).data.token;
function q(a,p={},t=token){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
let checks=0;const ok=(c,m)=>{assert.ok(c,m);checks++;};
const bad=(a,pl,re,t=token)=>{const r=call(a,pl,t);assert.equal(r.ok,false,a+' should fail: '+JSON.stringify(pl).slice(0,140));assert.match(r.error,re);checks++;};
const luhn=(s14)=>{let t=0;for(let i=0;i<14;i++){let d=+s14[i];if(i%2){d*=2;if(d>9)d-=9;}t+=d;}return s14+((10-t%10)%10);};
const I=['35679320150012','35679320150013','35679320150054','35679320150055','86123405678999','86123405679000','86123405679001','86123405679002'].map(luhn);
const boot=q('bootstrap'),cash=boot.accounts[0].id;
const bal=()=>q('accounts.list').find(a=>a.id===cash).balance;
const cbal=(id)=>q('customers.list').find(c=>c.id===id).balance;
q('settings.save',{values:{imei_on:true}});
const phone=q('product.save',{name:'Galaxy A15 8/128 Black',sku:'SM-A155',has_warranty:true,warranty_type:'serial',warranty_days:365,imei:true});
const other=q('product.save',{name:'Redmi 13 6/128',has_warranty:true,warranty_type:'serial',warranty_days:365,imei:true});
const sup=q('supplier.save',{name:'Phone supplier'});
q('purchase.create',{supplier_id:sup.id,items:[{product_id:phone.id,qty:1,cost:18500,sale_price:20000,serials:[I[0]],imei2:{[I[0]]:I[1]}},{product_id:other.id,qty:2,cost:15000,sale_price:18000,serials:[I[2],I[6]],imei2:{[I[2]]:I[3]}}],payments:[{account_id:cash,amount:66000-18000-2000-0}]});
// Karim buys the phone for 20,000 and pays 18,000 (2,000 due).
const karim=q('customer.save',{name:'Karim',phones:'01711000001'});
const s1=q('sale.create',{customer_id:karim.id,items:[{product_id:phone.id,qty:1,price:20000,serials:[I[0]]}],payments:[{account_id:cash,amount:18000}]});
ok(cbal(karim.id)===2000,'Karim owes 2,000');

// Permission: a staff user without "Buy back" cannot use it.
q('user.save',{name:'Seller',username:'seller1',password:'seller-pass-1234',role:'sales',active:true});
const st=call('login',{username:'seller1',password:'seller-pass-1234'}).data.token;
bad('buyback.find',{code:I[0]},/Permission/i,st);

// Find by IMEI 2: sold by this shop, to Karim, for 20,000.
const f=q('buyback.find',{code:I[1]});
ok(f.state==='sold'&&f.serial===I[0]&&f.imei2===I[1]&&f.price===20000&&f.sale.invoice_no===s1.sale.invoice_no&&f.customer.id===karim.id&&f.customer.balance===2000,'find: sold by this shop, who, when, how much');
ok(f.used_name==='Galaxy A15 8/128 Black (Used)','find: the used product name');
bad('buyback.create',{serial:I[0],price:0,retail:19500,mode:'cash',account_id:cash},/amount you pay/);
bad('buyback.create',{serial:I[0],price:16000,retail:0,mode:'cash',account_id:cash},/retail price/);
bad('buyback.create',{serial:I[0],price:16000,retail:19500,mode:'cash'},/account/);

// Karim sells it back: 20% cut → 16,000; his 2,000 due is taken first, 14,000 paid in cash.
const cash0=bal();
const b1=q('buyback.create',{serial:I[0],price:16000,retail:19500,mode:'due',account_id:cash,nid:'1990261877',address:'Mirpur 10'}).buyback;
ok(b1.no==='BB-000001'&&b1.cut_pct===20&&b1.cut===4000&&b1.cash===14000&&b1.off_due===2000&&b1.credit===0,'BB-000001: 20% cut, due first, rest cash');
ok(bal()===cash0-14000,'cash account paid 14,000');
ok(cbal(karim.id)===0,"Karim's due is cleared");
const plist=q('products.list'),used=plist.find(p=>p.name==='Galaxy A15 8/128 Black (Used)');
ok(used&&used.stock===1&&used.cost_price===16000&&used.sale_price===19500&&used.imei===true&&used.sku==='SM-A155','the (Used) product: stock 1, cost 16,000, retail 19,500, IMEI');
ok(plist.find(p=>p.id===phone.id).stock===0,'the new product keeps its own stock');
ok(q('buyback.find',{code:I[0]}).state==='in_stock','now in stock: cannot be bought back again');
bad('buyback.create',{serial:I[0],price:1000,retail:2000,mode:'credit'},/in stock now/);
ok(q('serials.find',{serial:I[1]}).product_id===used.id,'POS scan of IMEI 2 finds the used phone');
ok(/NID: 1990261877/.test(q('customers.list').find(c=>c.id===karim.id).note||''),"seller's NID kept on the customer card");
// The old invoice cannot be cancelled for that unit any more.
bad('reverse',{type:'sale',id:s1.sale.id,reason:'test',password:PW},/no longer sold/);
// Purchase screens leave a buy back alone.
bad('purchase.edit',{id:b1.id,password:PW,items:[]},/buy back/);
bad('preturn.create',{purchase_id:b1.id,items:[]},/buy back/);
bad('reverse',{type:'purchase',id:b1.id,reason:'x',password:PW},/cancel it in Buy back/);

// Rahim buys the used phone, then sells it back with a 35% cut, kept as advance.
const rahim=q('customer.save',{name:'Rahim',phones:'01711000002'});
const s2=q('sale.create',{customer_id:rahim.id,items:[{product_id:used.id,qty:1,price:19500,serials:[I[0]]}],payments:[{account_id:cash,amount:19500}]});
ok(s2.sale.profit===3500,'profit of the resale = 19,500 − 16,000');
const f2=q('buyback.find',{code:I[0]});
ok(f2.state==='sold'&&f2.customer.id===rahim.id&&f2.price===19500&&f2.used_name==='Galaxy A15 8/128 Black (Used)','find: now sold to Rahim');
const b2=q('buyback.create',{serial:I[0],price:12675,retail:16000,mode:'credit'}).buyback;
ok(b2.cut_pct===35&&b2.cut===6825&&b2.cash===0&&b2.credit===12675,'BB-000002: 35% cut kept as advance');
ok(cbal(rahim.id)===-12675,'Rahim has 12,675 advance');
ok(q('products.list').find(p=>p.id===used.id).stock===1,'the same (Used) product, not "(Used) (Used)"');
// Milon buys it; the life of the phone.
const milon=q('customer.save',{name:'Milon',phones:'01711000003'});
q('sale.create',{customer_id:milon.id,items:[{product_id:used.id,qty:1,price:16000,serials:[I[0]]}],payments:[{account_id:cash,amount:16000}]});
const h=q('history',{q:I[1]});
ok(h.kind==='serial'&&h.summary.customer==='Milon'&&h.summary.status==='sold','history: now sold to Milon');
ok(h.buybacks.length===2&&h.buybacks[0].customer_name==='Karim'&&h.buybacks[1].cut_pct===35,'history: both buy backs');
ok(h.lifecycle.times_sold===3&&h.lifecycle.times_bought_back===2&&h.lifecycle.cut_kept===10825,'history: sold 3 times, bought back twice, cut 10,825');
ok(h.timeline.filter(e=>e.event==='buyback').length===2&&h.timeline.filter(e=>e.event==='sale').length===3,'timeline: sales and buy backs');
// A sold-again unit cannot be cancelled out of its buy back.
bad('buyback.cancel',{id:b2.id,reason:'x',password:PW},/no longer in stock|already been sold|Cannot cancel/);

// Rahim exchanges: his advance pays a new phone.
const s3=q('sale.create',{customer_id:rahim.id,items:[{product_id:other.id,qty:1,price:18000,serials:[I[2]]}],payments:[{account_id:cash,amount:18000-12675}],credit_used:12675});
ok(s3.sale.due===0&&cbal(rahim.id)===0,'exchange: the advance pays the new phone, the rest in cash');

// Outside phone, new seller with address and NID; wrong IMEI refused; the IMEI 2 is kept.
bad('buyback.create',{serial:'861234056789990',product_id:other.id,price:11000,retail:13500,mode:'cash',account_id:cash,name:'Sohel',phone:'01912345678'},/not a valid IMEI/);
bad('buyback.create',{serial:I[4],product_id:other.id,price:11000,retail:13500,mode:'cash',account_id:cash,name:'Sohel'},/mobile/);
ok(q('buyback.find',{code:I[4]}).state==='outside','an unknown IMEI is an outside phone');
const b3=q('buyback.create',{serial:I[4],imei2:I[5],product_id:other.id,price:11000,retail:13500,mode:'cash',account_id:cash,name:'Sohel',phone:'01912345678',address:'Uttara, Dhaka',nid:'1987440233',note:'Screen scratch'}).buyback;
ok(b3.shop_sold===false&&b3.cut_pct===null&&b3.imei2===I[5]&&b3.customer_name==='Sohel'&&b3.address==='Uttara, Dhaka'&&b3.nid==='1987440233','outside phone bought back from a new customer');
const sohel=q('customers.list').find(c=>c.name==='Sohel');
ok(sohel&&sohel.phones==='01912345678'&&/Uttara/.test(sohel.addresses)&&/NID: 1987440233/.test(sohel.note),'new customer saved with address and NID');
ok(q('serials.find',{serial:I[5]}).serial===I[4],'its IMEI 2 finds it');
bad('buyback.create',{serial:I[6],product_id:other.id,price:1,retail:2,mode:'credit',name:'X',phone:'01900000000'},/in stock now/);
// List, detail, cancel.
const list=q('buyback.list',{});
ok(list.length===3&&list[0].no==='BB-000003','list: newest first');
ok(q('buyback.list',{q:'1987440233'}).length===1,'search by NID');
ok(q('buyback.detail',{id:b3.id}).customer.name==='Sohel','detail');
const before=bal();
const c3=q('buyback.cancel',{id:b3.id,reason:'Wrong phone',password:PW});
ok(c3.status==='cancelled'&&bal()===before+11000,'cancel: money back in the account');
ok(q('buyback.find',{code:I[4]}).state==='outside','cancel: the phone is out of stock again');
bad('buyback.cancel',{id:b3.id,reason:'again',password:PW},/already cancelled/);
// Cancel restores the old sale: buy back Milon's phone, cancel it, the invoice owns the unit again.
const b4=q('buyback.create',{serial:I[0],price:10000,retail:15000,mode:'credit'}).buyback;
q('buyback.cancel',{id:b4.id,reason:'Customer changed mind',password:PW});
const f4=q('buyback.find',{code:I[0]});
ok(f4.state==='sold'&&f4.customer.id===milon.id,'cancel: the phone is sold to Milon again');
ok(cbal(milon.id)===0,"cancel: Milon's credit is gone");
console.log('buyback:',checks,'checks passed');
