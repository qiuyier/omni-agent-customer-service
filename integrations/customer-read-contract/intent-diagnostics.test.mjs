import test from 'node:test';
import assert from 'node:assert/strict';
import {intentModel} from '../host-kit/intent-model.mjs';
import {serviceQueries} from '../device-repair/service-queries.mjs';

const model=send=>intentModel({endpoint:'https://private.invalid/chat/completions',model:'private',apiKey:'private-key'},send);
const fail=code=>()=>{throw Object.assign(Error('private-error'),{cause:{code,address:'private-ip'}});};
async function verify(complete,diagnostic,timeoutMs=2000){
  const events=[];
  let reads=0;
  const {customerRead}=serviceQueries({shipping:()=>{reads++;}},{complete,intentTimeoutMs:timeoutMs,audit:r=>events.push(r)});
  const result=await customerRead({customerID:'private-owner',content:'private-question',previousExchange:()=>null});
  assert.equal(reads,0);
  assert.equal(result.kind,'unavailable');
  assert.equal(events.length,1);
  assert.equal(events[0].event,'customer_intent');
  assert.deepEqual(events[0].diagnostic,diagnostic);
  assert.doesNotMatch(JSON.stringify([events,result]),/private|SECRET/i);
  return events[0].response;
}

test('transport codes are allowlisted, including nested connection failures',async()=>{
  for(const [code,category] of [['EAI_AGAIN','dns'],['ECONNRESET','socket'],['CERT_HAS_EXPIRED','tls'],['UND_ERR_CONNECT_TIMEOUT','connect']]){
    await verify(model(fail(code)),{stage:'request',category,code});
  }
  await verify(model(fail('SECRET_TOKEN')),{stage:'request',category:'unknown'});
  await verify(model(()=>{throw new TypeError('private',{cause:new AggregateError([{code:'ECONNREFUSED'}])});}),
    {stage:'request',category:'connect',code:'ECONNREFUSED'});
  await verify(fail('SECRET_TOKEN'),{stage:'callback',category:'unknown'});
});

test('distinguish HTTP, interrupted body, validation and unexpected selection without logging payloads',async()=>{
  await verify(model(()=>new Response('private',{status:429})),{stage:'http',category:'http',status:429});
  await verify(model(()=>({ok:true,status:200,body:{async *[Symbol.asyncIterator](){fail('UND_ERR_SOCKET')();}}})),
    {stage:'body',category:'socket',code:'UND_ERR_SOCKET',status:200});
  for(const [stage,body] of [['size','private'.repeat(10000)],['json','private'],['schema','{"private":true}']]){
    await verify(model(()=>new Response(body)),{stage,category:'invalid_response',status:200});
  }
  await verify(()=> 'private-selection',{stage:'selection',category:'invalid_result'});
});

test('deadline reports only a single timeout, even when abort rejects fetch',async()=>{
  await verify(model((_,{signal})=>new Promise((resolve,reject)=>{
    signal.addEventListener('abort',()=>reject(Error('private')),{once:true});
  })),{stage:'deadline',category:'timeout'},10);
});

test('HTTP 200 before a body deadline is not a completed response',async()=>{
  const trace=await verify(model((_,{signal})=>({ok:true,status:200,body:{
    async *[Symbol.asyncIterator](){
      yield Buffer.from('private');
      await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('SECRET')),{once:true}));
    }
  }})),{stage:'deadline',category:'timeout'},30);
  assert.ok(Number.isInteger(trace.headers_ms));
  assert.deepEqual(trace,{status:200,headers_ms:trace.headers_ms,body_ms:null,json_ms:null,validated_ms:null,aborted:true});
});

test('distinguish malformed JSON, schema failure and complete but invalid choice',async()=>{
  const complete=JSON.stringify({choices:[{finish_reason:'stop',message:{content:'private-selection'}}]});
  for(const [body,stage,count] of [['private','json',2],['{}','schema',3],[complete,'selection',4]]){
    const trace=await verify(model(()=>new Response(body)),stage==='selection'
      ?{stage,category:'invalid_result'}:{stage,category:'invalid_response',status:200});
    const steps=[trace.headers_ms,trace.body_ms,trace.json_ms,trace.validated_ms];
    assert.equal(trace.aborted,false);
    assert.equal(trace.status,200);
    for(const [i,ms] of steps.entries()){
      if(i<count)assert.ok(Number.isInteger(ms)&&ms>=(steps[i-1]??0));
      else assert.equal(ms,null);
    }
  }
});

test('thinking is opt-in, fixed by the host and scoped to one classifier',async()=>{
  const config={endpoint:'https://example.invalid/chat/completions',apiKey:'test',model:'fixture'};
  const bodies=[];
  const send=async(_,init)=>{
    bodies.push(JSON.parse(init.body));
    return Response.json({choices:[{finish_reason:'stop',message:{content:'PASS'}}]});
  };
  const input=[{role:'user',content:'thinking disabled'}];
  for(const thinking of ['disabled',undefined,'enabled']){
    await intentModel({...config,thinking},send)(input,{signal:new AbortController().signal});
    const expected={model:'fixture',messages:input,stream:false};
    if(thinking)expected.thinking={type:thinking};
    assert.deepEqual(bodies.at(-1),expected);
  }
  for(const thinking of [false,'off',{type:'disabled'}])assert.throws(()=>intentModel({...config,thinking},send),/thinking mode/);
});
