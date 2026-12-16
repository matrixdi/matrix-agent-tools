// Offline tests only. No credentials, wallet keys, RPCs or external requests.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {machineCredentialSha256,discover,purchase,recover,enrolledQuote,enrolledTerms,enrolledStatus,prepareEnrolledOrder} from './direct-order.mjs';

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
 const o={product,bearer:'mat_agent_live_'+'A'.repeat(43),idempotencyKey:'offline-quote-only',payload:offers.find(x=>x.id==='stats').example_request};
 const args={payload:o.payload,idempotency_key:o.idempotencyKey};
 const fixture=quoteFixture(product).quote;
 let capacity=1,requests=0;
 t.mock.method(globalThis,'fetch',async (url,opts)=>{
  if(url.endsWith('/catalog'))return json({products:[{id:product,route_availability:{[route]:'wallet_enrolled_mainnet'}}],route_financial_capacity:{[route]:capacity},mainnet_payments_enabled:true});
  assert.equal(opts.headers.Authorization,'Bearer '+o.bearer);assert.ok(!opts.body.includes(o.bearer));
  const q=JSON.parse(opts.body);requests++;
  if(url.endsWith('/quotes')){assert.deepEqual(q,{route,...args});return json(fixture)}
  assert.ok(url.endsWith('/mcp'));
  if(q.method==='initialize')return json({jsonrpc:'2.0',id:q.id,result:{protocolVersion:'2025-11-25'}});
  if(q.method==='notifications/initialized')return new Response(null,{status:202});
  assert.equal(q.method,'tools/call');assert.deepEqual(q.params,{name:'matrix_'+product+'_quote',arguments:args});
  return json({jsonrpc:'2.0',id:q.id,result:{structuredContent:fixture}});
 });
 assert.deepEqual(await enrolledQuote(o),await enrolledQuote({...o,transport:'http'}));
 capacity=0;await assert.rejects(()=>enrolledQuote(o),/held/);assert.equal(requests,4);
});

const minorPrices={checkout_monitor:60,commerce_guard:250,ad_tracking_guard:800,tender_intelligence:399,mcp_security_audit:500,tradoviq_market_statistics:5,tradoviq_portfolio_risk:10,tradoviq_backtesting:20};
const account='mat_agent_live_'+'B'.repeat(43);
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
  const quote=await enrolledQuote({product,transport,bearer:account,idempotencyKey:'synthetic-'+transport+'-'+product,payload:product==='tradoviq_market_statistics'?offers.find(x=>x.id==='stats').example_request:{fixture:true}});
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

function fakeQuotationGateway(t,transport='http'){
 const f=quoteFixture(),{quote,inputs}=f,route='/v1/tools/'+quote.product+'/analyze';
 const settings={product:quote.product,transport,bearer:account,idempotencyKey:'3caf6c62-0339-4d30-ba97-04edb3889573',payload:{price_ticks:[100,110,99],data_rights_attested:true}};
 const catalog={products:[{id:quote.product,route_availability:{[route]:'wallet_enrolled_mainnet'}}],route_financial_capacity:{[route]:1},mainnet_payments_enabled:true};
 const h={f,inputs,settings,catalog,calls:[],response:()=>json(quote)};
 t.mock.method(globalThis,'fetch',async(url,opt)=>{
  assert.equal(new Headers(opt.headers).has('payment-signature'),false);
  assert.equal(opt.redirect,'error');
  h.calls.push(new URL(url).pathname);
  if(url.endsWith('/agent/catalog')){assert.equal(new Headers(opt.headers).has('authorization'),false);return json(catalog)}
  assert.equal(opt.headers.Authorization,'Bearer '+account);
  assert.ok(!opt.body?.includes(account));
  if(url===quote.payment_url){assert.equal(opt.body,'{}');return f.reply()}
  if(url===quote.status_url){assert.equal(opt.method,'GET');return json({quote_id:quote.quote_id,state:'expired'})}
  const request=JSON.parse(opt.body);
  if(url.endsWith('/agent/quotes')){assert.equal(request.route,route);return h.response(request)}
  assert.ok(url.endsWith('/agent/mcp'));
  if(request.method==='initialize')return json({id:request.id,jsonrpc:'2.0',result:{protocolVersion:'2025-11-25'}});
  if(request.method==='notifications/initialized')return new Response(null,{status:202});
  assert.equal(request.params.name,'matrix_'+quote.product+'_quote');
  return h.response(request);
 });
 return h;
}

test('a 200 alone cannot establish an enrolled quotation',async t=>{
 const h=fakeQuotationGateway(t),quote=h.f.quote;
 for(const variant of [{quote_id:'synthetic'},{...quote,payment_url:'https://example.com/other'},{...quote,product:'checkout_monitor'},{...quote,currency:'USDC'},{...quote,amount_minor:0},{...quote,expires_ts:0},{...quote,ok:false}]){
  h.response=()=>json(variant);
  await assert.rejects(()=>enrolledQuote(h.settings));
 }
 assert.equal(h.calls.filter(x=>x.endsWith('/quotes')).length,7);
 assert.ok(!h.calls.some(path=>path.includes('/jobs/')));
});

test('HTTP rejections preserve safe guidance, never retry or echo server text',async t=>{
 const h=fakeQuotationGateway(t);
 const cases=[
  [409,'QUOTE_EXPIRED_CREATE_NEW_IDEMPOTENCY_KEY','check_original'],
  [409,'QUOTE_RESOURCE_MODE_CONFLICT','check_original'],
  [409,'PILOT_PENDING_QUOTE_LIMIT','check_original'],
  [409,'PUBLIC_MAINNET_ADMISSION_UNAVAILABLE','check_capacity'],
  [401,'REDACTED','check_credentials'],[429,'RATE_LIMIT','backoff'],[400,'INVALID_QUOTE_REQUEST','check_input'],
  [503,'PRIVATE_UNRECOGNIZED_VALUE','backoff']
 ];
 for(const [status,code,action] of cases){
  h.response=()=>json({error:code,detail:account},status);
  await assert.rejects(()=>enrolledQuote(h.settings),err=>err.action===action&&err.httpStatus===status&&!err.message.includes(account)&&!JSON.stringify(err).includes('PRIVATE_UNRECOGNIZED_VALUE'));
 }
 assert.equal(h.calls.filter(x=>x.endsWith('/quotes')).length,cases.length);
});

test('distinguish a rejected MCP tool call from an invalid JSON reply', async t=>{
 const h=fakeQuotationGateway(t,'mcp');
 for(const failure of [
  {error:{code:-32000,message:'PUBLIC_MAINNET_ADMISSION_UNAVAILABLE'}},
  {result:{isError:true,content:[{type:'text',text:JSON.stringify({reason:'PUBLIC_MAINNET_ADMISSION_UNAVAILABLE'})}]}}
 ]){
  h.response=({id})=>json({id,jsonrpc:'2.0',...failure});
  await assert.rejects(()=>enrolledQuote(h.settings),err=>err.code==='PUBLIC_MAINNET_ADMISSION_UNAVAILABLE'&&err.action==='check_capacity');
 }
 h.response=({id})=>json({id,jsonrpc:'2.0',result:{content:[{type:'text',text:'invalid body '+account}]}});
 await assert.rejects(()=>enrolledQuote(h.settings),err=>err.action==='check_original'&&!err.message.includes(account));
 assert.equal(h.calls.filter(x=>x.endsWith('/mcp')).length,9);
});

test('the gateway key rule and statistics inputs are checked before any request',async t=>{
 const h=fakeQuotationGateway(t);
 for(const idempotencyKey of ['short','a'.repeat(129),'<persistent-job-key>','a space here','not/allowed',' order-analysis-001','abc:1234\n']){
  await assert.rejects(()=>enrolledQuote({...h.settings,idempotencyKey}),e=>e.code==='INVALID_IDEMPOTENCY_KEY'&&e.action==='check_input');
 }
 for(const payload of [{html:'wrong example'},{price_ticks:[10,11,12]},{price_ticks:[10,11,12],data_rights_attested:false}]){
  await assert.rejects(()=>enrolledQuote({...h.settings,payload}),e=>e.code==='INVALID_PAYLOAD'&&e.action==='check_input');
 }
 await assert.rejects(()=>enrolledQuote({...h.settings,bearer:undefined}),e=>e.action==='check_credentials');
 assert.deepEqual(h.calls,[]);
 for(const idempotencyKey of ['a0_B.:-1','f'.repeat(128)])assert.deepEqual(await enrolledQuote({...h.settings,idempotencyKey}),h.f.quote);
});

test('MCP reads the matching response after a notification and preserves the key',async t=>{
 const h=fakeQuotationGateway(t,'mcp');
 h.response=({id,params})=>{
  assert.equal(params.arguments.idempotency_key,h.settings.idempotencyKey);
  const data={jsonrpc:'2.0',id,result:{structuredContent:h.f.quote}};
  return new Response('data: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\ndata: '+JSON.stringify(data)+'\r\n\r\n',{headers:{'Content-Type':'text/event-stream'}});
 };
 assert.deepEqual(await enrolledQuote(h.settings),h.f.quote);
 h.response=({id})=>json({jsonrpc:'2.0',id,result:{isError:false,structuredContent:{quote_id:'bad'}}});
 await assert.rejects(()=>enrolledQuote(h.settings),e=>e.code==='INVALID_QUOTE_RESPONSE');
});

test('one saved quote reaches unsigned terms and resumes by status after expiry',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'matrix-quote-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const h=fakeQuotationGateway(t);
 const o={...h.settings,directory,paymentAttempted:false,expectedAmountAtomic:h.inputs.expectedAmountAtomic,expectedRecipient:h.inputs.expectedRecipient};
 await assert.rejects(()=>prepareEnrolledOrder({...o,paymentAttempted:undefined}),/unknown/);
 await assert.rejects(()=>prepareEnrolledOrder({...o,expectedRecipient:null}),/recipient/);
 assert.deepEqual(h.calls,[]);
 const original=h.f.reply;
 h.f.reply=async()=>{
  const files=await readdir(join(directory,'quotes'));
  const text=await readFile(join(directory,'quotes',files.find(x=>x.endsWith('.json'))),'utf8');
  assert.equal(JSON.parse(text).quote.quote_id,h.f.quote.quote_id);
  assert.ok(!text.includes(account)&&!text.includes('price_ticks')&&!text.includes(o.idempotencyKey));
  return original();
 };
 const first=await prepareEnrolledOrder(o);
 assert.equal(first.outcome,'review_required');assert.equal(first.paymentAuthorized,false);
 await assert.rejects(()=>prepareEnrolledOrder({...o,payload:{...o.payload,price_ticks:[40,30,20]}}),/already bound/);
 await assert.rejects(()=>prepareEnrolledOrder({...o,bearer:account+'2'}),/already bound/);
 assert.equal((await prepareEnrolledOrder({...o,paymentAttempted:true})).outcome,'check_status');
 t.mock.method(Date,'now',()=>h.f.quote.expires_ts*1000);
 const after=await prepareEnrolledOrder(o);
 assert.equal(after.status.state,'expired');assert.equal(after.paymentAuthorized,false);
 assert.deepEqual(h.calls.map(x=>x.split('/').pop()),['catalog','quotes','payment','status','status']);
});

test('a quote rejection never starts status, payment, or another order',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'matrix-quote-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const h=fakeQuotationGateway(t);
 h.response=()=>json({error:'IDEMPOTENCY_CONFLICT'},409);
 const options={...h.settings,directory,paymentAttempted:false,expectedAmountAtomic:h.inputs.expectedAmountAtomic,expectedRecipient:h.inputs.expectedRecipient};
 await assert.rejects(()=>prepareEnrolledOrder(options),e=>e.code==='IDEMPOTENCY_CONFLICT');
 assert.deepEqual(h.calls.map(x=>x.split('/').pop()),['catalog','quotes']);
});

test('a wrong price or lost terms response reuses the saved original quote',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'matrix-quote-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const h=fakeQuotationGateway(t,'mcp');
 h.response=({id})=>json({jsonrpc:'2.0',id,result:{structuredContent:h.f.quote}});
 const o={...h.settings,directory,paymentAttempted:false,expectedAmountAtomic:h.inputs.expectedAmountAtomic,expectedRecipient:h.inputs.expectedRecipient};
 await assert.rejects(()=>prepareEnrolledOrder({...o,expectedAmountAtomic:'1'}),/amount/);
 assert.equal(h.calls.filter(path=>path.endsWith('/payment')).length,0);
 h.f.reply=()=>{throw Error('connection lost')};
 await assert.rejects(()=>prepareEnrolledOrder(o),/original job/);
 const status=await prepareEnrolledOrder({...o,paymentAttempted:undefined});
 assert.equal(status.outcome,'check_status');assert.equal(status.paymentAuthorized,false);
 assert.deepEqual(h.calls.map(x=>x.split('/').pop()),['catalog','mcp','mcp','mcp','payment','status']);
});


test('malformed machine credentials stop locally with onboarding instructions',async t=>{
 const h=fakeQuotationGateway(t);
 for(const bearer of [null,'Bearer '+account,'mat_agent_live_SIMULATED',account.slice(0,-1),account+'B',account+'=',account+'\n']){
  await assert.rejects(()=>enrolledQuote({...h.settings,bearer}),e=>e.action==='check_credentials'&&e.message.includes('openapi-full.json')&&!e.message.includes(account));
 }
 assert.equal(h.calls.length,0);
});
test('a valid-shaped credential denied by the server is never retried or disclosed',async t=>{
 const h=fakeQuotationGateway(t);
 h.response=()=>json({error:'MACHINE_ACCESS_DENIED',detail:account},401);
 await assert.rejects(()=>enrolledQuote(h.settings),e=>e.code==='MACHINE_ACCESS_DENIED'&&!e.message.includes(account)&&e.action==='check_credentials');
 assert.deepEqual(h.calls,['/v1/agent/catalog','/v1/agent/quotes']);
});
function heldTest(t){
 const h=fakeQuotationGateway(t);
 const saved=structuredClone(h.catalog);
 const route='/v1/tools/'+h.settings.product+'/analyze';
 Object.assign(h.catalog,{activation_state:'temporarily_held',public_admission_configured:true,available_financial_capacity:0,mainnet_payments_enabled:false});
 h.catalog.products[0].route_availability[route]='temporarily_held';
 h.catalog.route_financial_capacity[route]=0;
 h.waits=0;
 t.mock.method(globalThis,'setTimeout',(cb,ms)=>{
  assert.equal(ms,10000);h.waits++;
  if(h.recover)Object.assign(h.catalog,saved,{activation_state:'restricted_live',available_financial_capacity:8});
  cb();
 });
 return h;
}
test('temporary hold recovers after one public recheck, creates only one simulated quote',async t=>{
 const h=heldTest(t);h.recover=true;
 assert.deepEqual(await enrolledQuote(h.settings),h.f.quote);
 assert.equal(h.waits,1);
 assert.deepEqual(h.calls,['/v1/agent/catalog','/v1/agent/catalog','/v1/agent/quotes']);
});
test('persistent hold never sends an authenticated request',async t=>{
 const h=heldTest(t);await assert.rejects(()=>enrolledQuote(h.settings),e=>e.action==='check_capacity');
 assert.equal(h.waits,1);assert.deepEqual(h.calls,['/v1/agent/catalog','/v1/agent/catalog']);
});
test('disabled admission and malformed capacity do not trigger retries',async t=>{
 const h=heldTest(t);h.catalog.public_admission_configured=false;
 await assert.rejects(()=>enrolledQuote(h.settings),e=>e.action==='check_capacity');
 Object.assign(h.catalog,{activation_state:'restricted_live',available_financial_capacity:8,public_admission_configured:true,mainnet_payments_enabled:true});
 h.catalog.products[0].route_availability['/v1/tools/tradoviq_market_statistics/analyze']='wallet_enrolled_mainnet';
 h.catalog.route_financial_capacity['/v1/tools/tradoviq_market_statistics/analyze']='8';
 await assert.rejects(()=>enrolledQuote(h.settings),e=>e.action==='check_capacity');
 assert.equal(h.waits,0);assert.deepEqual(h.calls,['/v1/agent/catalog','/v1/agent/catalog']);
});
test('server retry instructions suppress the automatic catalogue recheck',async t=>{
 const h=heldTest(t);
 t.mock.method(globalThis,'fetch',async(url,opts)=>{
  assert.ok(url.endsWith('/catalog'));assert.equal(opts.headers,undefined);
  return new Response(JSON.stringify(h.catalog),{status:200,headers:{'Retry-After':'120'}});
 });
 await assert.rejects(()=>enrolledQuote(h.settings),e=>e.action==='check_capacity');assert.equal(h.waits,0);
});

test('offline commitment includes the prefix and never sends a request',t=>{
 const net=t.mock.method(globalThis,'fetch',()=>assert.fail('unexpected request'));
 const fixture='mat_agent_live_'+'A'.repeat(43);
 assert.equal(machineCredentialSha256(fixture),'ee9afa57d1609ceab57127163c314bad27228dc2ad576885f534c2da660e9578');
 for(const value of [undefined,'',fixture.slice(1),fixture+' ',fixture+'=',fixture+'\n','Bearer '+fixture,'a'.repeat(64)]){
  assert.throws(()=>machineCredentialSha256(value),e=>e.action==='check_credentials'&&!e.message.includes(fixture));
 }
 assert.equal(net.mock.callCount(),0);
});
test('MCP and HTTP keep the bearer out of JSON and off catalogue requests',async t=>{
 for(const transport of ['mcp','http']){
  const h=fakeQuotationGateway(t,transport);
  if(transport==='mcp')h.response=({id})=>json({jsonrpc:'2.0',id,result:{structuredContent:h.f.quote}});
  const real=globalThis.fetch;
  const spy=t.mock.method(globalThis,'fetch',async(url,opts)=>{
   const a=new Headers(opts.headers).get('authorization');
   assert.equal(a,url.endsWith('/catalog')?null:'Bearer '+account);
   assert.ok(!String(opts.body).includes(account)&&!url.includes(account));
   return real(url,opts);
  });
  await enrolledQuote(h.settings);
  assert.equal(spy.mock.callCount(),transport==='mcp'?4:2);
  spy.mock.restore();
 }
});
