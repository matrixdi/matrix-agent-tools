// Offline tests only. No credentials, wallet keys, RPCs or external requests.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {discover,purchase,recover,enrolledQuote,enrolledTerms,enrolledStatus} from './direct-order.mjs';

const directoryData=JSON.parse(await readFile(new URL('../agent-discovery.json',import.meta.url),'utf8'));
const offers=directoryData.native_direct_purchase.products;
const payer='0x'+'12'.repeat(20),signature='0x'+'ab'.repeat(65);
const merchant='0x3A1733f26a7295FaCBfDE35fD828837a5265c46f';
const b64=o=>Buffer.from(JSON.stringify(o)).toString('base64');
const json=(d,status=200,headers={})=>new Response(JSON.stringify(d),{status,headers});
const receipt={payer,success:true,network:'eip155:8453',transaction:'0x'+'ec'.repeat(32)};
const payload={status:'success',result:{text:'Synthetic result'}};
const valid=()=>json(payload,200,{'payment-response':b64(receipt)});
async function harness(t){
 const directory=await mkdtemp(join(tmpdir(),'matrix-buyer-test-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const h={signed:0,sent:0,recovered:0,paid:valid,change:()=>{}};
 const client={async createPaymentPayload(q){
  const now=Math.floor(Date.now()/1000),a=q.accepts[0];
  const authorization={from:payer,to:a.payTo,value:a.amount,nonce:'0x'+(++h.signed).toString(16).padStart(64,'0'),validAfter:String(now-10),validBefore:String(now+120)};
  return {x402Version:2,accepted:a,resource:q.resource,payload:{signature,authorization}};
 }};
 h.order=(id,service='web')=>({id,service,directory,client,input:offers.find(o=>o.id===service).example_request,approve:async()=>true});
 const requests=new Map();
 t.mock.method(globalThis,'fetch',async (url,options)=>{
  assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
  const o=offers.find(v=>v.endpoint===url||v.recovery_endpoint===url);
  assert.ok(o,'Unrecognized endpoint');
  if(url===o.recovery_endpoint){
   assert.equal(options.headers['PAYMENT-SIGNATURE'],undefined);
   assert.equal(JSON.parse(options.body).signature,signature);
   h.recovered++;return valid();
  }
  if(options.headers['PAYMENT-SIGNATURE']){
   assert.equal(requests.get(url),options.body);
   h.sent++;return h.paid();
  }
  requests.set(url,options.body);
  const a={scheme:'exact',network:o.network,amount:o.amount_atomic,asset:o.asset,maxTimeoutSeconds:180,extra:{name:'USD Coin',version:'2'},payTo:o.id==='solana'?'72iGMS4gCr4kyK7CPXBSc5KJBwdqNpZv2VdVmkv47ifj':merchant};
  const q={x402Version:2,resource:{url},accepts:[a]};
  h.change(q);return json(q,402,{'payment-required':b64(q)});
 });
 return h;
}

test('each advertised offer must match all pinned terms',async t=>{
 const h=await harness(t);
 assert.equal(offers.length,4);
 for(const offer of offers){
  h.change=()=>{};await discover(offer.id);
  for(const k of ['amount','network','scheme','asset','payTo','url']){
   h.change=q=>{(k==='url'?q.resource:q.accepts[0])[k]='mismatch'};
   await assert.rejects(()=>discover(offer.id));
  }
 }
 assert.equal(h.signed+h.sent,0);
});

test('one signed submission per order across concurrent and sequential retries',async t=>{
 const h=await harness(t),o=h.order('order-001');
 await assert.rejects(()=>purchase({...o,approve:async()=>false}),/declined/);
 assert.equal(h.signed,0);
 const results=await Promise.allSettled([purchase(o),purchase(o)]);
 assert.equal(results.filter(v=>v.status==='fulfilled').length,1);
 assert.equal(results.find(v=>v.status==='fulfilled').value.outcome,'result_received');
 await assert.rejects(()=>purchase(o),/reserved/);
 assert.equal(h.signed,1);assert.equal(h.sent,1);
 const second=await purchase(h.order('order-002'));
 assert.deepEqual(second.receipt,receipt);assert.equal(h.sent,2);
 for(const file of await readdir(o.directory))assert.ok(!(await readFile(join(o.directory,file),'utf8')).includes(signature));
});

test('timeouts and 409s lead to payer-authenticated recovery without another charge',async t=>{
 const h=await harness(t);
 for(const service of ['web','stats','checkout']){
  const o=h.order('recover-'+service,service);
  h.paid=()=>{if(service==='web')throw Error('Lost response');return json({error:'AUTHENTICATED_RESULT_RECOVERY_REQUIRED'},409)};
  const r=await purchase(o);assert.equal(r.outcome,'unresolved');
  if(service==='checkout')assert.equal(r.record.request_digest,'061be9c8ff09edbd854b13121b5b03b118d15a70188fc83bb54c429344355764');
  const before=h.sent;await assert.rejects(()=>purchase(o),/reserved/);
  const restored=await recover({...o,signMessage:async p=>{
   assert.equal(p.payer,payer);assert.ok(p.message.includes(r.record.payment_id)&&p.message.includes(r.record.request_digest));return signature;
  }});
  assert.equal(restored.outcome,'result_received');assert.equal(h.sent,before);
 }
 assert.equal(h.recovered,3);assert.equal(h.signed,3);
});

test('ambiguous 200s and incorrect receipts remain unresolved',async t=>{
 const h=await harness(t);
 const variants=[()=>json({}),()=>json({status:'pending',result:{}}),()=>json({ok:false,result:{}}),()=>json({payment_id:'different',...payload}),()=>json({request_digest:'different',...payload}),()=>json(payload,202),()=>json(payload,200,{'payment-response':'broken'})];
 for(const change of [{payer:merchant},{network:'other'},{success:false},{transaction:''}])variants.push(()=>json(payload,200,{'payment-response':b64({...receipt,...change})}));
 for(const [i,variant] of variants.entries()){
  h.paid=variant;
  const r=await purchase(h.order('uncertain-'+i));
  assert.equal(r.outcome,'unresolved');
  if(i>=6)assert.equal(r.receipt_error,true);
  if([3,4].includes(i))assert.equal(r.identity_conflict,true);
 }
 h.paid=valid;
 for(const s of ['stats','checkout'])assert.equal((await purchase(h.order('no-result-'+s,s))).outcome,'unresolved');
});

test('enrolled HTTP and named MCP quotes agree and refuse zero capacity',async t=>{
 const product='tradoviq_market_statistics',route='/v1/tools/'+product+'/analyze';
 const o={product,bearer:'mat_agent_live_SIMULATED',idempotencyKey:'offline-quote-only',payload:offers.find(x=>x.id==='stats').example_request};
 const args={payload:o.payload,idempotency_key:o.idempotencyKey};
 let capacity=1,requests=0;
 t.mock.method(globalThis,'fetch',async (url,opts)=>{
  if(url.endsWith('/catalog'))return json({products:[{id:product,route_availability:{[route]:'wallet_enrolled_mainnet'}}],route_financial_capacity:{[route]:capacity},mainnet_payments_enabled:true});
  assert.equal(opts.headers.Authorization,'Bearer '+o.bearer);assert.ok(!opts.body.includes(o.bearer));
  const q=JSON.parse(opts.body);requests++;
  if(url.endsWith('/quotes')){assert.deepEqual(q,{route,...args});return json({quote_id:'synthetic'})}
  assert.ok(url.endsWith('/mcp'));
  if(q.method==='initialize')return json({jsonrpc:'2.0',id:q.id,result:{protocolVersion:'2025-11-25'}});
  if(q.method==='notifications/initialized')return new Response(null,{status:202});
  assert.equal(q.method,'tools/call');assert.deepEqual(q.params,{name:'matrix_'+product+'_quote',arguments:args});
  return json({jsonrpc:'2.0',id:q.id,result:{structuredContent:{quote_id:'synthetic'}}});
 });
 assert.deepEqual(await enrolledQuote(o),await enrolledQuote({...o,transport:'http'}));
 capacity=0;await assert.rejects(()=>enrolledQuote(o),/held/);assert.equal(requests,4);
});

const minorPrices={checkout_monitor:60,commerce_guard:250,ad_tracking_guard:800,tender_intelligence:399,mcp_security_audit:500,tradoviq_market_statistics:5,tradoviq_portfolio_risk:10,tradoviq_backtesting:20};
const account='mat_agent_live_LOCAL_FIXTURE';
function quoteFixture(product='tradoviq_market_statistics'){
 const quote_id='1a'.repeat(16),base='https://agents.matrixdigitalltd.com/v1/agent/jobs/'+quote_id;
 const quote={product,quote_id,currency:'USD',amount_minor:minorPrices[product],expires_ts:Math.floor(Date.now()/1000)+900,payment_url:base+'/payment',status_url:base+'/status'};
 const special=['ad_tracking_guard','mcp_security_audit'].includes(product);
 const expectedRecipient=special?'0x'+'20'.repeat(20):merchant;
 const expectedAmountAtomic=String(quote.amount_minor*10000);
 const inputs={quote,product,bearer:account,expectedRecipient,expectedAmountAtomic};
 const terms={network:'eip155:8453',asset:offers.find(o=>o.id==='web').asset,scheme:'exact',amount:expectedAmountAtomic,payTo:expectedRecipient,maxTimeoutSeconds:180,extra:{version:'2',name:'USD Coin',assetTransferMethod:'eip3009'}};
 const required={x402Version:2,resource:{url:quote.payment_url},accepts:[terms]};
 const body={quote_id,state:'awaiting_payment',payment_required:required};
 const reply=()=>json(body,402,{'payment-required':b64(required)});
 return {quote,inputs,terms,required,body,reply};
}

test('HTTP and MCP quotes for all eight products lead to one unpaid terms request, with no wallet',async t=>{
 let f,termsCount=0;
 t.mock.method(globalThis,'fetch',async(url,opt)=>{
  const {quote}=f,route='/v1/tools/'+quote.product+'/analyze';
  const reply=v=>json(v);
  if(url.endsWith('/catalog'))return reply({products:[{id:quote.product,route_availability:{[route]:'wallet_enrolled_mainnet'}}],route_financial_capacity:{[route]:1},mainnet_payments_enabled:true});
  assert.equal(opt.headers.Authorization,'Bearer '+account);assert.equal(opt.redirect,'error');assert.equal(opt.credentials,'omit');
  assert.equal(new Headers(opt.headers).has('payment-signature'),false);
  if(url===quote.payment_url){assert.equal(opt.body,'{}');assert.equal(opt.method,'POST');termsCount++;return f.reply()}
  const call=JSON.parse(opt.body);
  if(url.endsWith('/agent/quotes')){assert.equal(call.route,route);return reply(quote)}
  assert.ok(url.endsWith('/agent/mcp'));
  if(call.method==='notifications/initialized')return new Response(null,{status:202});
  if(call.method==='initialize')return reply({id:call.id,jsonrpc:'2.0',result:{protocolVersion:'2025-11-25'}});
  assert.equal(call.params.name,'matrix_'+quote.product+'_quote');
  return reply({id:call.id,jsonrpc:'2.0',result:{content:[{type:'text',text:JSON.stringify(quote)}]}});
 });
 for(const product of Object.keys(minorPrices))for(const transport of ['http','mcp']){
  f=quoteFixture(product);
  const quote=await enrolledQuote({product,transport,bearer:account,idempotencyKey:'synthetic-'+transport+'-'+product,payload:{fixture:true}});
  const answer=await enrolledTerms({...f.inputs,quote});
  assert.equal(answer.paymentAuthorized,false);assert.equal(answer.outcome,'review_required');
  assert.deepEqual(answer.challenge,f.required);
  assert.equal(answer.client,['ad_tracking_guard','mcp_security_audit'].includes(product)?'recipient_aware_v1.3.0':'merchant_quote_client');
 }
 assert.equal(termsCount,16);
});

test('quote substitutions, unexpected price, expiry, wrong link or recipient never proceed',async t=>{
 let f=quoteFixture(),calls=0;
 const net=t.mock.method(globalThis,'fetch',async()=>{calls++;return f.reply()});
 for(const part of [{quote_id:'invalid'},{product:'other'},{payment_url:f.quote.payment_url+'?next=other'},{status_url:'https://example.com/status'},{amount_minor:100},{currency:'other'},{expires_ts:0}]){
  await assert.rejects(()=>enrolledTerms({...f.inputs,quote:{...f.quote,...part}}));
 }
 await assert.rejects(()=>enrolledTerms({...quoteFixture('ad_tracking_guard').inputs,expectedRecipient:merchant}));
 assert.equal(calls,0);
 for(const change of [{amount:'99999'},{scheme:'other'},{asset:payer},{payTo:payer},{network:'other'},{maxTimeoutSeconds:0}]){
  f=quoteFixture();Object.assign(f.terms,change);await assert.rejects(()=>enrolledTerms(f.inputs));
 }
 f=quoteFixture();f.body.quote_id='1b'.repeat(16);await assert.rejects(()=>enrolledTerms(f.inputs));
 f=quoteFixture();f.required.resource.url='https://example.com/';await assert.rejects(()=>enrolledTerms(f.inputs));
 f=quoteFixture();f.body.payment_required={};await assert.rejects(()=>enrolledTerms(f.inputs));
 f=quoteFixture();f.body.matrix_payment_binding={required:true};await assert.rejects(()=>enrolledTerms(f.inputs));
 f=quoteFixture();f.body.matrix_payment_mode='standard_quote_proof_v1';await assert.rejects(()=>enrolledTerms(f.inputs));
 f=quoteFixture();const nonce='0x'+'99'.repeat(32);
 f.body.matrix_payment_binding={required:true,version:1,quote_expires_ts:f.quote.expires_ts,authorization_nonce:nonce};
 net.mock.mockImplementation(async()=>json(f.body,402,{'payment-required':b64(f.required),'x-matrix-payment-nonce':nonce}));
 assert.equal((await enrolledTerms(f.inputs)).paymentAuthorized,false);
});

test('a pending or previous charge routes to authenticated status, even after expiry',async t=>{
 const {quote,inputs}=quoteFixture();let http=202,submissions=0,reads=0;
 t.mock.method(globalThis,'fetch',async(url,opt)=>{
  assert.equal(opt.headers.Authorization,'Bearer '+account);
  if(url===quote.payment_url){assert.equal(opt.body,'{}');submissions++;return json({quote_id:quote.quote_id},http)}
  assert.equal(url,quote.status_url);assert.equal(opt.method,'GET');assert.equal(opt.body,undefined);reads++;
  return json({quote_id:quote.quote_id,state:'payment_reconciliation_pending'});
 });
 for(http of [200,202,409,410]){
  const r=await enrolledTerms(inputs);
  assert.equal(r.outcome,'check_status');assert.equal(r.paymentAuthorized,false);assert.ok(!r.challenge);
 }
 for(http of [401,403,429,503])await assert.rejects(()=>enrolledTerms(inputs));
 const expired={...inputs,quote:{...quote,expires_ts:0}};
 assert.equal((await enrolledStatus(expired)).state,'payment_reconciliation_pending');
 await assert.rejects(()=>enrolledStatus({...expired,quote:{...quote,status_url:'https://example.com/'}}));
 assert.equal(submissions,8);assert.equal(reads,1);
});
