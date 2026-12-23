import test from 'node:test';
import assert from 'node:assert/strict';
import {intentModel} from '../host-kit/intent-model.mjs';
import {serviceQueries} from '../device-repair/service-queries.mjs';

const model=send=>intentModel({endpoint:'https://private.invalid/chat/completions',model:'private',apiKey:'private-key'},send);
const fail=code=>()=>{throw Object.assign(Error('private-error'),{cause:{code,address:'private-ip'}});};
async function verify(complete,diagnostic,timeoutMs=2000){
  const events=[];
  let reads=0;
  const {customerRead}=serviceQueries({shipping:()=>{reads++;}},{complete,timeoutMs,audit:r=>events.push(r)});
  const result=await customerRead({customerID:'private-owner',content:'private-question',previousExchange:()=>null});
  assert.equal(reads,0);
  assert.equal(result.kind,'unavailable');
  assert.equal(events.length,1);
  assert.equal(events[0].event,'customer_intent');
  assert.deepEqual(events[0].diagnostic,diagnostic);
  assert.doesNotMatch(JSON.stringify([events,result]),/private|SECRET/i);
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
