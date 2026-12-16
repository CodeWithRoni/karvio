import {createEngine} from './engine.mjs';
const failed=createEngine({},{}).smsReplyFailed_;
export async function dispatchSms(rpc, transport=fetch) {
 const jobs=await rpc('karvio_claim_sms',{});
 for(const job of jobs) {
  let status='unknown',text='Delivery could not be confirmed. Check gateway before resending.';
  try {
   const url=new URL(job.url);
   if(url.protocol!=='https:'||url.username||url.password||!url.hostname.includes('.')||/^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)|\.(local|internal)$|:/.test(url.hostname))throw new Error('Only public HTTPS SMS gateways are allowed');
   const response=await transport(url,{...job.options,redirect:'error',signal:AbortSignal.timeout(12000)});
   const reader=response.body.getReader();let content='';const decoder=new TextDecoder();
   while(content.length<300){const {done,value}=await reader.read();if(done)break;content+=decoder.decode(value,{stream:true});}await reader.cancel();
   text=content.slice(0,300);status=!response.ok||failed(text)?'failed':'sent';
  }catch{/* A timeout can follow a successful gateway send. Never automatically retry. */}
  await rpc('karvio_finish_sms',{job_id:job.id,delivery_status:status,gateway_response:text});
 }
}

/** SMS balance (OneCodeSoft v3): GET the job's URL with its headers, from the server only. Returns the
 *  response to send to the browser: { ok, data: { balance, estimate_sms, checked_at } } or { ok:false, error }. */
export async function gatewayBalance(job, transport=fetch) {
 try {
  const url=new URL(job.url);
  if(url.protocol!=='https:'||url.username||url.password||!url.hostname.includes('.')||/^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)|\.(local|internal)$|:/.test(url.hostname))return {ok:false,error:'The SMS gateway address must be a public HTTPS address'};
  const response=await transport(url,{method:'GET',headers:job.headers||{},redirect:'error',signal:AbortSignal.timeout(12000)});
  const text=(await response.text()).slice(0,4000);
  let j=null;try{j=JSON.parse(text);}catch{}
  if(response.status===401||response.status===403)return {ok:false,error:'The SMS gateway refused the API key. Check the API key in SMS gateway settings.'};
  const d=j&&(j.data&&typeof j.data==='object'?j.data:j);
  if(!response.ok||!d||d.balance==null||isNaN(Number(d.balance)))return {ok:false,error:'The SMS gateway did not return a balance'+(j&&j.message?': '+String(j.message).slice(0,120):` (HTTP ${response.status})`)};
  return {ok:true,data:{balance:Math.round(Number(d.balance)*100)/100,estimate_sms:d.estimate_sms==null||isNaN(Number(d.estimate_sms))?null:Math.floor(Number(d.estimate_sms)),checked_at:new Date().toISOString()}};
 } catch(e) {
  return {ok:false,error:e?.name==='TimeoutError'?'The SMS gateway did not answer in time':'Could not reach the SMS gateway'};
 }
}
