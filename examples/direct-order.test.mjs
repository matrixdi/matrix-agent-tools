// Offline tests only. No credentials, wallet keys, RPCs or external requests.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {discover,purchase,recover,enrolledQuote} from './direct-order.mjs';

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
