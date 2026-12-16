// Matrix Agent Tools, Node 22+. No wallet keys or automatic payment retries.
// Running this file directly only requests an unsigned offer.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {mkdir, open, readFile, lstat, rmdir} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {homedir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {isIP} from 'node:net';
const HOST='https://agents.matrixdigitalltd.com';
const BASE='eip155:8453';
const SOL='solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const merchant='0x3A1733f26a7295FaCBfDE35fD828837a5265c46f';
const USDC='0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const cart={journeys:[{events:[{stage:'cart',status:'ok',time_ms:0}]}]};
const routes=new Map([
 ['web', ['/v1/tools/matrix_web_intelligence/standard/extract','5000',{url:'https://example.com/'}]],
 ['stats', ['/v1/direct/tradoviq_market_statistics','50000',{price_ticks:[100,110,99],data_rights_attested:true}]],
 ['checkout', ['/v1/direct/checkout_monitor','600000',cart]],
 ['solana', ['/v1/direct/solana/checkout_monitor','600000',cart]]
]);
function check(v,m){if(!v)throw new Error(m)}
const hash=s=>createHash('sha256').update(s).digest('hex');
const unix=()=>Math.floor(Date.now()/1000);
const lower=x=>typeof x==='string'?x.toLowerCase():'';
const hex64=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function canonical(value){
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(value && typeof value==='object'){
  check(Object.getPrototypeOf(value)===Object.prototype,'JSON object required');
  return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
 }
 check(value===null||typeof value==='string'||typeof value==='boolean'||Number.isSafeInteger(value),'Only JSON input with safe integers is accepted');
 return JSON.stringify(value);
}
function request(service,data){
 const route=routes.get(service);
 check(route,'Choose web, stats, checkout or solana');
 const [path,amount,example]=route;
 const body=canonical(data??example);
 const obj=JSON.parse(body);
 check(data==null||same(data,obj),'Use plain JSON data');
 check(Buffer.byteLength(body)<=16384,'Input exceeds this client’s 16 KiB limit');
 if(service==='web'){
  check(typeof obj.url==='string'&&Object.keys(obj).length===1&&obj.url.length<=4096&&!/[\s?#@\\]/.test(obj.url),'Supply a public URL without query, fragment or credentials');
  const u=new URL(obj.url);
  check(['https:','http:'].includes(u.protocol)&&!u.port&&!u.username&&!u.password&&u.hostname.includes('.')&&!isIP(u.hostname)&&!u.hostname.includes(':')&&!/\.(local|lan|internal|localhost|test|onion|invalid)\.?$/i.test(u.hostname),'Use a public web hostname');
 }else if(service==='stats'){
  check(obj.data_rights_attested===true&&Array.isArray(obj.price_ticks)&&obj.price_ticks.length>=3&&obj.price_ticks.every(n=>Number.isSafeInteger(n)&&n>0),'Include at least three positive integer prices and a valid rights attestation');
 }else{
  check(Array.isArray(obj.journeys)&&obj.journeys.length&&obj.journeys.every(j=>Array.isArray(j.events)&&j.events.length&&j.events.every(e=>typeof e.stage==='string'&&typeof e.status==='string'&&Number.isSafeInteger(e.time_ms)&&e.time_ms>=0)),'Supply non-empty journeys with stage, status and time_ms');
 }
 return {service,body,amount,endpoint:HOST+path,network:service==='solana'?SOL:BASE};
}
function decode(value){
 check(typeof value==='string'&&value.length>0&&value.length<=32768&&/^[A-Za-z0-9+/_-]+={0,2}$/.test(value),'Missing or invalid x402 header');
 return JSON.parse(Buffer.from(value,'base64').toString('utf8'));
}
async function post(url,body,payment){
 const headers={'Content-Type':'application/json','Accept':'application/json'};
 if(payment)headers['PAYMENT-SIGNATURE']=payment;
 const r=await fetch(url,{method:'POST',headers,body,redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(25000)});
 return readResponse(r);
}
async function readResponse(r){
 const chunks=[];let total=0;
 if(r.body)for await(const chunk of r.body){total+=chunk.byteLength;check(total<=2097152,'Response too large');chunks.push(chunk)}
 let data=null;
 try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{}
 return {status:r.status,headers:r.headers,data};
}
async function quote(order){
 const r=await post(order.endpoint,order.body);
 check(r.status===402,'Unsigned request returned HTTP '+r.status+'. No payment submitted.');
 const offer=decode(r.headers.get('payment-required'));
 check(offer.x402Version===2&&offer.resource?.url===order.endpoint&&Array.isArray(offer.accepts)&&offer.accepts.length===1,'Invalid offer resource or choices');
 check(r.data?.x402Version===2&&same(offer.resource,r.data.resource)&&same(offer.accepts,r.data.accepts),'Offer header and body differ');
 const t=offer.accepts[0];
 check(t.scheme==='exact'&&t.network===order.network&&t.amount===order.amount,'Wrong scheme, network or amount');
 if(order.network===BASE){
  check(lower(t.asset)===lower(USDC)&&lower(t.payTo)===lower(merchant),'Unexpected Base USDC or recipient');
  check(t.extra?.name==='USD Coin'&&t.extra.version==='2'&&(t.extra.assetTransferMethod??'eip3009')==='eip3009'&&Number.isInteger(t.maxTimeoutSeconds)&&t.maxTimeoutSeconds>60&&t.maxTimeoutSeconds<=180,'Incompatible Base authorization');
 }else{
  check(t.asset==='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'&&t.payTo==='72iGMS4gCr4kyK7CPXBSc5KJBwdqNpZv2VdVmkv47ifj','Unexpected Solana asset or recipient');
 }
 return offer;
}
export async function discover(service,data){
 const order=request(service,data);
 return {service,request_digest:hash(order.body),challenge:await quote(order)};
}
async function journal(directory,id){
 check(typeof id==='string'&&/^[a-zA-Z0-9_-]{8,120}$/.test(id),'Use a stable order ID of 8–120 letters, digits, underscores or dashes');
 const root=resolve(directory??join(homedir(),'.matrix402-orders'));
 await mkdir(root,{mode:0o700,recursive:true});
 const st=await lstat(root);
 check(st.isDirectory()&&st.uid===process.getuid()&&!(st.mode&0o077),'Use an owner-only journal directory');
 return join(root,hash(id)+'.json');
}
async function reserve(file,record){
 let fd;
 try{fd=await open(file,'wx',0o600)}catch(e){
  if(e.code==='EEXIST')throw new Error('This order ID is reserved. Recover the original order without paying again.');
  throw e;
 }
 try{await fd.writeFile(JSON.stringify(record));await fd.sync()}finally{await fd.close()}
 const dir=await open(join(file,'..'),'r');
 try{await dir.sync()}finally{await dir.close()}
}
function result(r,record,recovery=false){
 const value={status:r.status,record,outcome:'unresolved',data:r.data};
 const d=r.data,h=r.headers.get('payment-response');
 if(h!==null){
  try{
   const receipt=decode(h);
   check(receipt.success===true&&receipt.network===BASE&&/^0x[0-9a-fA-F]{64}$/.test(receipt.transaction),'Invalid settlement receipt');
   check(receipt.payer==null||lower(receipt.payer)===record.payer,'Receipt is for a different payer');
   value.receipt=receipt;
  }catch{value.receipt_error=true;return value}
 }
 if(!d||typeof d!=='object'||Array.isArray(d)||!Object.keys(d).length)return value;
 if((d.payment_id!=null&&d.payment_id!==record.payment_id)||(d.request_digest!=null&&d.request_digest!==record.request_digest)){
  value.identity_conflict=true;return value;
 }
 if(r.status!==200||d.error||d.success===false||d.ok===false||d.pending===true)return value;
 if([d.status,d.state,d.payment_status,d.delivery_status].some(s=>typeof s==='string'&&/pending|waiting|processing|unknown|denied|failed|error|held|rejected|unresolved|expired|queued|in_progress|cancelled/i.test(s)))return value;
 // Statistics and Checkout return results through authenticated recovery only.
 if(!recovery&&record.service!=='web')return value;
 if(!Object.keys(d).some(k=>!['status','state','success','ok','pending','payment_status','delivery_status','payment_id','request_digest','recovery_url','error'].includes(k)&&d[k]!=null))return value;
 value.outcome='result_received';
 return value;
}
// The supplied local wallet client creates an x402 v2 PaymentPayload only.
// approve must enforce the buyer's per-order and cumulative spending policy.
export async function purchase({id,service,input,client,approve,directory}){
 check(input!=null&&typeof approve==='function'&&typeof client?.createPaymentPayload==='function','Explicit input, local x402 client and approval policy required');
 const order=request(service,input);
 check(order.network===BASE,'Use a Solana-capable x402 client with the original endpoint for Solana');
 const file=await journal(directory,id);
 const lock=file+'.preparing';
 try{await mkdir(lock,{mode:0o700})}
 catch(e){if(e.code==='EEXIST')throw new Error('Order preparation in progress or interrupted. Reconcile this ID before proceeding.');throw e}
 try{
  try{await lstat(file);throw new Error('This order ID is reserved. Recover the original order without paying again.')}catch(e){if(e.code!=='ENOENT')throw e}
  const offer=await quote(order), terms=offer.accepts[0], started=unix();
  const allowed=await approve(structuredClone({id,service,request:JSON.parse(order.body),request_digest:hash(order.body),endpoint:order.endpoint,terms}));
  check(allowed===true,'Buyer declined');
  check(unix()-started<60,'Offer too old to sign');
  // The client must sign locally. It must never submit to the endpoint itself.
  const raw=await client.createPaymentPayload(structuredClone(offer));
  const encoded=Buffer.from(JSON.stringify(raw)).toString('base64');
  const signed=decode(encoded);
  check(signed.x402Version===2&&same(signed.accepted,terms)&&same(signed.resource,offer.resource),'Signed terms differ');
  const auth=signed.payload?.authorization, now=unix();
  check(/^0x[0-9a-fA-F]{130}$/.test(signed.payload?.signature)&&/^0x[0-9a-fA-F]{40}$/.test(auth?.from)&&/^0x[0-9a-fA-F]{64}$/.test(auth?.nonce),'Expected an EIP-3009 wallet authorization');
  check(lower(auth.to)===lower(merchant)&&lower(auth.from)!==lower(merchant)&&String(auth.value)===order.amount,'Authorization amount or payer mismatch');
  check(/^\d{1,12}$/.test(auth.validAfter)&&/^\d{1,12}$/.test(auth.validBefore)&&Number(auth.validAfter)<now&&Number(auth.validBefore)>now+60&&Number(auth.validBefore)<=now+terms.maxTimeoutSeconds&&now-started<terms.maxTimeoutSeconds,'Invalid or expired authorization window');
  const record={service,payer:lower(auth.from),merchant:terms.payTo,payment_id:hash(canonical([BASE,lower(USDC),lower(auth.from),lower(auth.nonce)])),request_digest:hash(order.body),created:now};
  // Only the winner of an exclusive, fsynced reservation may send payment.
  await reserve(file,record);
  try{return result(await post(order.endpoint,order.body,encoded),record)}
  catch{return {status:null,record,outcome:'unresolved'}}
 }finally{await rmdir(lock)}
}
export async function recover({id,signMessage,directory}){
 const file=await journal(directory,id);
 const r=JSON.parse(await readFile(file,'utf8'));
 const {service,payment_id,request_digest,payer}=r;
 check(['web','stats','checkout'].includes(service)&&hex64(payment_id)&&hex64(request_digest)&&lower(r.merchant)===lower(merchant)&&/^0x[0-9a-f]{40}$/.test(payer),'Invalid local order record');
 const path=routes.get(service)[0].replace(/\/extract$/,'')+'/recover';
 const expires=unix()+90;
 const proof={payment_id,request_digest,expires};
 let message;
 if(service==='stats'){
  message=canonical({...proof,action:'recover_paid_result',audience:'agents.matrixdigitalltd.com',network:BASE,asset:lower(USDC),merchant:lower(merchant),product:'tradoviq_market_statistics',resource:path,amount_atomic:50000});
 }else if(service==='checkout'){
  message=['Matrix Agent Tools - Checkout Monitor recovery','version:155','origin:'+HOST,'product:checkout_monitor','network:'+BASE,'asset:'+lower(USDC),'merchant:'+lower(merchant),'payment_id:'+payment_id,'request_digest:'+request_digest,'expires:'+expires].join('\n');
 }else{
  message=canonical({...proof,action:'recover_paid_result',audience:'agents.matrixdigitalltd.com',product:'matrix_web_intelligence',network:BASE,merchant:r.merchant});
 }
 const signature=await signMessage({payer,message});
 check(/^0x[0-9a-fA-F]{130}$/.test(signature)&&unix()<expires,'Expired or invalid proof');
 return result(await post(HOST+path,canonical({...proof,signature})),r,true);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [service='web',json]=process.argv.slice(2);
 const info=await discover(service,json?JSON.parse(json):undefined);
 console.log(JSON.stringify({unsigned:true,service,request_digest:info.request_digest,offer:info.challenge.accepts,resource:info.challenge.resource},null,2));
}

// Separate, unpaid quotation for a previously enrolled machine. Supply exactly
// one transport. The bearer is an HTTP header, never a JSON tool argument.
const products=new Set(['checkout_monitor','commerce_guard','ad_tracking_guard','tender_intelligence','mcp_security_audit','tradoviq_market_statistics','tradoviq_portfolio_risk','tradoviq_backtesting']);
// Offline only. This commitment is for enrolment, never for HTTP Authorization.
export function machineCredentialSha256(bearer){
 if(typeof bearer!=='string'||!bearer)throw quoteFailure(null,'MACHINE_AUTHENTICATION_REQUIRED');
 if(!/^mat_agent_live_[A-Za-z0-9_-]{43}$/.test(bearer))throw quoteFailure(null,'INVALID_MACHINE_CREDENTIAL');
 return hash(bearer);
}
function machineHeaders(bearer){
 if(typeof bearer!=='string'||!/^mat_agent_live_[A-Za-z0-9_-]+$/.test(bearer))throw quoteFailure(null,'MACHINE_AUTHENTICATION_REQUIRED');
 return {Authorization:'Bearer '+bearer,Accept:'application/json'};
}
// Return only known codes. A server or proxy may include private request data
// in its response, so do not propagate the raw message or body to the caller.
const quoteActions={
 check_credentials:'Use the original enrolled machine credential as HTTP Authorization: Bearer <credential>. The client adds Bearer. Check enrolment and product access via https://agents.matrixdigitalltd.com/v1/agent/catalog. For existing orders keep the original machine and job key.',
 check_input:'Check the product route, payload and idempotency key against the current contract.',
 check_capacity:'Quotation held. Refresh the catalogue and check capacity for this route.',
 check_original:'Check the original job and key before making any further request.',
 backoff:'Respect provider backoff. Retain the original request and idempotency key.'
};
const reasons=new Map([
 ['check_credentials',['UNAUTHORIZED','MACHINE_AUTHENTICATION_REQUIRED','INVALID_MACHINE_CREDENTIAL','INVALID_AUTHORIZATION_HEADER','MACHINE_ACCESS_DENIED','MACHINE_PRODUCT_SCOPE_DENIED','PILOT_WALLET_REQUIRED']],
 ['check_input',['INVALID_QUOTE_REQUEST','INVALID_IDEMPOTENCY_KEY','INVALID_PAYLOAD','PRODUCT_NOT_RELEASED_TO_PILOT','INVALID_STANDARD_PAYMENT_MODE','INVALID_TOOL_ARGUMENTS','INVALID_PORTFOLIO_PAYLOAD','INVALID_BACKTEST_REQUEST','PAYLOAD_TOO_LARGE','QUOTE_INPUT_REJECTED','PRODUCT_ROUTE_NOT_RELEASED']],
 ['check_capacity',['PUBLIC_MAINNET_ADMISSION_UNAVAILABLE','PUBLIC_ADMISSION_READY_NOT_TRUE','RESERVE_OBSERVATION_STALE']],
 ['check_original',['QUOTE_RESOURCE_MODE_CONFLICT','IMMUTABLE_PAYMENT_MODE_CONFLICT','PILOT_PENDING_QUOTE_LIMIT','IDEMPOTENCY_KEY_CONFLICT','IDEMPOTENCY_CONFLICT','QUOTE_EXPIRED_CREATE_NEW_IDEMPOTENCY_KEY','QUOTE_EXPIRED','QUOTE_NOT_FOUND']],
 ['backoff',['RATE_LIMIT','RATE_LIMITED','TOO_MANY_REQUESTS']]
].flatMap(([action,codes])=>codes.map(code=>[code,action])));
function reasonOf(data,depth=0){
 if(depth>4||data==null)return;
 if(typeof data==='string'){
  if(reasons.has(data.trim()))return data.trim();
  if(data==='Invalid quote arguments')return 'INVALID_QUOTE_REQUEST';
  if(data.length<=4096&&data.trim().startsWith('{')){
   try{return reasonOf(JSON.parse(data),depth+1)}catch{}
  }
  return;
 }
 if(typeof data!=='object')return;
 for(const item of [data.reason,data.code,data.error,data.data,data.message,data.structuredContent,data.content?.[0]?.text]){
  const code=reasonOf(item,depth+1);
  if(code)return code;
 }
}
function quoteFailure(httpStatus,body,fallback='QUOTE_REJECTED'){
 const known=reasonOf(body);
 const action=httpStatus===401||httpStatus===403?'check_credentials'
  :httpStatus===429?'backoff'
  :reasons.get(known)??([400,422].includes(httpStatus)?'check_input'
    :[502,503,504].includes(httpStatus)?'backoff':'check_original');
 const code=known??fallback;
 const hint=(code==='INVALID_MACHINE_CREDENTIAL'||code==='MACHINE_AUTHENTICATION_REQUIRED')?
  'Pass the original raw machine credential to the client (mat_agent_live_ followed by 43 base64url characters). The client adds Bearer. Do not pass a digest, wallet address or full header. See https://agents.matrixdigitalltd.com/openapi-full.json.':
  code==='INVALID_IDEMPOTENCY_KEY'?'Use 8–128 ASCII letters, digits, underscores, periods, colons or dashes.':quoteActions[action];
 return Object.assign(new Error(code+'. '+hint),{name:'QuotationError',code,action,httpStatus});
}
function usableQuote(q,product){
 if(q?.error||q?.ok===false||q?.success===false||q?.isError)throw quoteFailure(200,q);
 try{quoteIdentity(q,product)}catch{throw quoteFailure(200,null,'INVALID_QUOTE_RESPONSE')}
 if(q.currency!=='USD'||!Number.isSafeInteger(q.amount_minor)||q.amount_minor<=0||!Number.isSafeInteger(q.expires_ts))
  throw quoteFailure(200,null,'INVALID_QUOTE_RESPONSE');
 if(q.expires_ts<=unix())throw quoteFailure(200,'QUOTE_EXPIRED');
 return q;
}
function quoteInput({product,payload,idempotencyKey,bearer,transport}){
 check(products.has(product)&&['mcp','http'].includes(transport),'Unsupported product or transport');
 check(payload&&Object.getPrototypeOf(payload)===Object.prototype&&Object.keys(payload).length,'Quotation needs a product payload');
 if(typeof idempotencyKey!=='string'||!/^[A-Za-z0-9_.:-]{8,128}$/.test(idempotencyKey))
  throw quoteFailure(null,'INVALID_IDEMPOTENCY_KEY');
 if(product==='tradoviq_market_statistics'){
  if(payload.data_rights_attested!==true||!Array.isArray(payload.price_ticks)||payload.price_ticks.length<3||!payload.price_ticks.every(x=>Number.isSafeInteger(x)&&x>0))
   throw quoteFailure(null,'INVALID_PAYLOAD');
 }
 const machine=machineHeaders(bearer);
 // Snapshot caller input before the first await.
 const args={payload:JSON.parse(canonical(payload)),idempotency_key:idempotencyKey};
 return {args,machine,route:'/v1/tools/'+product+'/analyze'};
}
export async function enrolledQuote({product,payload,idempotencyKey,bearer,transport='mcp'}){
 const {args,machine,route}=quoteInput({product,payload,idempotencyKey,bearer,transport});
 // Validate new quote submissions without changing status or recovery for older jobs.
 machineCredentialSha256(bearer);
 const common={credentials:'omit',redirect:'error',cache:'no-store'};
 // One fresh public GET during an explicit, temporary global hold. No POST retries.
 // Reject absent or inconsistent gate data. Never downgrade to a different route.
 for(let checkIndex=0;checkIndex<2;checkIndex++){
  let catalog;
  try{catalog=await readResponse(await fetch(HOST+'/v1/agent/catalog',{...common,signal:AbortSignal.timeout(12000)}))}
  catch{throw quoteFailure(null,null,'CATALOGUE_UNAVAILABLE')}
  const c=catalog.data;
  if(catalog.status!==200||!Array.isArray(c?.products))throw quoteFailure(catalog.status,null,'CATALOGUE_UNAVAILABLE');
  const p=c.products.find(v=>v?.id===product),state=p?.route_availability?.[route],cap=c.route_financial_capacity?.[route];
  if(state==='wallet_enrolled_mainnet'&&Number.isSafeInteger(cap)&&cap>0&&c.mainnet_payments_enabled===true&&
     (c.public_admission_configured===undefined||c.public_admission_configured===true)&&c.activation_state!=='temporarily_held'&&
     (c.available_financial_capacity===undefined||(Number.isSafeInteger(c.available_financial_capacity)&&c.available_financial_capacity>0)))break;
  if(checkIndex===0&&c.public_admission_configured===true&&c.activation_state==='temporarily_held'&&
     state==='temporarily_held'&&c.mainnet_payments_enabled===false&&c.available_financial_capacity===0&&cap===0&&
     !catalog.headers.has('retry-after')){
   await new Promise(done=>setTimeout(done,10000));
   continue;
  }
  throw quoteFailure(200,'PUBLIC_MAINNET_ADMISSION_UNAVAILABLE');
 }
 const auth={...machine,'Content-Type':'application/json',Accept:'application/json, text/event-stream'};
 async function send(path,body,accept=[200]){
  let r;
  try{r=await fetch(HOST+path,{...common,method:'POST',headers:{...auth},body:canonical(body),signal:AbortSignal.timeout(20000)})}
  catch{throw quoteFailure(null,null,'QUOTE_RESPONSE_UNKNOWN')}
  if(!accept.includes(r.status)){
   const parsed=await readResponse(r).catch(()=>null);
   throw quoteFailure(r.status,parsed?.data);
  }
  return r;
 }
 if(transport==='http'){
  const r=await send('/v1/agent/quotes',{...args,route});
  const parsed=await readResponse(r).catch(()=>null);
  return usableQuote(parsed?.data,product);
 }
 const path='/v1/agent/mcp';
 const exchange=async body=>{
  const r=await send(path,{jsonrpc:'2.0',...body});
  const sid=r.headers.get('mcp-session-id');
  if(sid)auth['MCP-Session-Id']=sid;
  const raw=await r.text().catch(()=>'');
  let v;
  try{
   const frames=raw.trim().startsWith('{')?[raw]:raw.split(/\r?\n\r?\n/)
    .map(block=>block.split(/\r?\n/).filter(s=>s.startsWith('data:')).map(s=>s.slice(5).trimStart()).join('\n')).filter(Boolean);
   for(const text of frames){
    const candidate=JSON.parse(text);
    if(candidate?.jsonrpc==='2.0'&&candidate.id===body.id){v=candidate;break}
   }
  }catch{}
  if(!v)throw quoteFailure(200,null,'INVALID_MCP_RESPONSE');
  if(v.error||v.result?.isError)throw quoteFailure(200,v.error??v.result);
  if(!v.result||typeof v.result!=='object')throw quoteFailure(200,null,'INVALID_MCP_RESPONSE');
  return v.result;
 };
 const res=await exchange({id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'Matrix402Buyer',version:'1.1.0'}}});
 check(['2025-03-26','2025-06-18','2025-11-25'].includes(res.protocolVersion),'Unsupported MCP version');
 auth['MCP-Protocol-Version']=res.protocolVersion;
 await send(path,{jsonrpc:'2.0',method:'notifications/initialized'},[200,202,204]);
 const result=await exchange({id:2,method:'tools/call',params:{name:'matrix_'+product+'_quote',arguments:args}});
 let reply=result.structuredContent;
 if(reply==null){
  try{reply=JSON.parse(result.content?.find(v=>v.type==='text')?.text)}catch{throw quoteFailure(200,null,'INVALID_MCP_RESPONSE')}
 }
 return usableQuote(reply,product);
}

// Quote follow-up is separate from direct purchase. Both functions below use
// the original machine account and cannot accept a payment signature or key.
function quoteIdentity(quote,product){
 check(products.has(product)&&quote?.product===product,'Quote product differs from the requested service');
 const id=quote.quote_id;
 check(typeof id==='string'&&/^[a-f0-9]{32}$/.test(id),'Invalid quote ID');
 const job=HOST+'/v1/agent/jobs/'+id;
 const payment=job+'/payment',status=job+'/status';
 check(quote.payment_url===payment&&quote.status_url===status,'Quote links do not match the original provider and quote ID');
 return {id,payment,status};
}
async function readJob(url,bearer,requestTerms){
 const headers=machineHeaders(bearer);
 const options={method:requestTerms?'POST':'GET',headers,credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)};
 if(requestTerms){headers['Content-Type']='application/json';options.body='{}'}
 let r;
 try{r=await readResponse(await fetch(url,options))}
 catch{throw new Error('Could not read the original job. Keep its quote and check status. Do not resend a payment.')}
 if(r.status===401||r.status===403)throw new Error('Use the same enrolled machine account that owns this quote.');
 if(r.status===429||r.status===503)throw new Error('Temporarily unavailable. Respect backoff and keep the original quote.');
 return r;
}
function sameJob(data,id,product){
 check(data&&typeof data==='object'&&!Array.isArray(data)&&data.quote_id===id,'Response does not identify the same quote');
 check(data.product==null||data.product===product,'Response product differs from the original quote');
}
export async function enrolledStatus({quote,product,bearer}){
 const {id,status}=quoteIdentity(quote,product);
 const r=await readJob(status,bearer,false);
 check([200,202].includes(r.status),'Job status returned HTTP '+r.status+'. Keep the original quote.');
 sameJob(r.data,id,product);
 check(typeof r.data.state==='string'&&r.data.state.length>0,'Missing job state');
 return {httpStatus:r.status,quoteId:id,state:r.data.state,data:r.data};
}
export async function enrolledTerms({quote,product,bearer,expectedAmountAtomic,expectedRecipient}){
 const {id,payment}=quoteIdentity(quote,product);
 const {amount_minor:minor,expires_ts:expires,currency}=quote;
 check(currency==='USD'&&Number.isSafeInteger(minor)&&minor>0&&typeof expectedAmountAtomic==='string'&&String(BigInt(minor)*10000n)===expectedAmountAtomic,'Check the original USD quote and expected atomic USDC amount');
 check(typeof expectedRecipient==='string'&&/^0x[0-9a-fA-F]{40}$/.test(expectedRecipient)&&!/^0x0{40}$/.test(expectedRecipient),'Provide an independently approved recipient address');
 const special=['ad_tracking_guard','mcp_security_audit'].includes(product);
 if(special)check(lower(expectedRecipient)!==lower(merchant),'Use the independently approved recipient for this customer-funded product');
 check(Number.isSafeInteger(expires)&&expires>unix(),'Quote expired. Check status before considering a new order.');
 const r=await readJob(payment,bearer,true);
 const d=r.data;
 if([200,202,409,410].includes(r.status)){
  if(d?.quote_id!=null)sameJob(d,id,product);
  return {quoteId:id,httpStatus:r.status,outcome:'check_status',paymentAuthorized:false};
 }
 check(r.status===402,'Payment terms returned HTTP '+r.status+'. Keep the original quote.');
 sameJob(d,id,product);
 check(d.state==='awaiting_payment'&&!d.error&&d.payment_verified!==true&&!r.headers.has('payment-response'),'Unexpected payment state. Check the original job.');
 const required=decode(r.headers.get('payment-required'));
 check(same(required,d.payment_required)&&required.x402Version===2&&required.resource?.url===payment,'Unmatched payment challenge or quote URL');
 check(Array.isArray(required.accepts)&&required.accepts.length===1,'Expected a single offer');
 const t=required.accepts[0];
 check(t.scheme==='exact'&&t.network===BASE&&lower(t.asset)===lower(USDC)&&t.amount===expectedAmountAtomic&&lower(t.payTo)===lower(expectedRecipient),'Unapproved quote payment terms');
 check(Number.isSafeInteger(t.maxTimeoutSeconds)&&t.maxTimeoutSeconds>0&&t.maxTimeoutSeconds<=180&&t.extra?.name==='USD Coin'&&t.extra.version==='2'&&(t.extra.assetTransferMethod??'eip3009')==='eip3009','Incompatible Base authorization');
 const binding=d.matrix_payment_binding,nonce=r.headers.get('x-matrix-payment-nonce');
 if(binding!=null||nonce!==null){
  check(binding?.version===1&&binding.required===true&&binding.quote_expires_ts===expires&&/^0x[0-9a-f]{64}$/i.test(nonce)&&binding.authorization_nonce===nonce,'Quote nonce or expiry mismatch');
 }
 const mode=d.matrix_payment_mode;
 check(mode==null||mode==='server_reserved_nonce'||mode==='standard_quote_proof_v1','Unsupported quote payment workflow');
 if(mode==='standard_quote_proof_v1'){
  const proof=d.matrix_quote_commitment;
  check(binding==null&&nonce===null&&proof?.quote?.quote_id===id&&proof.quote.product===product&&proof.quote.amount_minor===minor&&proof.quote.currency===currency&&proof.quote.expires_ts===expires&&proof.offer?.resource_url===payment,'Unmatched quotation proof');
 }
 check(unix()<expires,'Quote expired during discovery. Check status.');
 // Always hand off to the appropriate quote-aware buyer. A 402 is never
 // consent. Keep the returned envelope private, including any bound nonce.
 return {quoteId:id,httpStatus:402,outcome:'review_required',paymentAuthorized:false,
  client:special?'recipient_aware_v1.3.0':'merchant_quote_client',
  expires,challenge:required,envelope:d};
}

// Explicit opt-in for a buyer that wants the unpaid terms in the same run.
// Never accepts a wallet, sends a signature, rotates keys or switches routes.
export async function prepareEnrolledOrder({
 product,payload,idempotencyKey,bearer,transport='mcp',
 expectedAmountAtomic,expectedRecipient,paymentAttempted,directory
}){
 const {args,route}=quoteInput({product,payload,idempotencyKey,bearer,transport});
 const root=resolve(directory??join(homedir(),'.matrix402-orders'),'quotes');
 const file=await journal(root,hash(idempotencyKey)),lock=file+'.preparing';
 const binding=hash(canonical([route,args,bearer]));
 try{await mkdir(lock,{mode:0o700})}
 catch{throw new Error('Quote preparation is busy or was interrupted. Reconcile this key first.')}
 try{
  let saved;
  try{
   const st=await lstat(file);
   check(st.isFile()&&st.uid===process.getuid()&&!(st.mode&0o077)&&st.size<=8192,'Invalid private quote journal');
   const data=await readFile(file,'utf8');
   try{saved=JSON.parse(data)}catch{throw new Error('Unreadable journal. Reconcile the original key.')}
   check(saved?.binding===binding,'Key already bound to another machine, service or input. Reconcile the original job.');
   quoteIdentity(saved.quote,product);
  }catch(e){if(e.code!=='ENOENT')throw e}
  if(!saved){
   check(paymentAttempted===false,'Payment history unknown. Check the original job before creating a quote.');
   check(typeof expectedAmountAtomic==='string'&&/^[1-9][0-9]*$/.test(expectedAmountAtomic),'Provide an independently approved exact amount');
   check(typeof expectedRecipient==='string'&&/^0x[0-9a-fA-F]{40}$/.test(expectedRecipient)&&!/^0x0{40}$/.test(expectedRecipient),'Provide an independently approved recipient address');
   const result=await enrolledQuote({product,payload:args.payload,idempotencyKey,bearer,transport});
   const {quote_id,amount_minor,currency,expires_ts,payment_url,status_url}=result;
   saved={binding,quote:{quote_id,product,amount_minor,currency,expires_ts,payment_url,status_url}};
   await reserve(file,saved);
  }
  const {quote}=saved,job={quote,product,bearer};
  if(paymentAttempted!==false||!Number.isSafeInteger(quote.expires_ts)||quote.expires_ts<=unix()){
   const status=await enrolledStatus(job);
   return {quote,status,outcome:'check_status',paymentAuthorized:false};
  }
  const terms=await enrolledTerms({...job,expectedAmountAtomic,expectedRecipient});
  return {quote,...terms};
 }finally{await rmdir(lock)}
}

