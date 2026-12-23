import assert from 'node:assert/strict';
import test from 'node:test';
import {serviceQueries} from '../device-repair/service-queries.mjs';
import {intentModel,intentResponse} from '../host-kit/intent-model.mjs';

const first='订单号 C303 东西到派送环节了吗',second='订单号 B202 钱退回来了没';
const question={content:first+'？'+second+'？',customerID:'fixture',checkSession:()=>{}};

function setup(complete,options={}){
  const reads=[],events=[];
  const lookup=state=>(owner,ref)=>{reads.push([owner,ref]);return {state};};
  const {customerRead}=serviceQueries({delivery:lookup('sent'),refund:lookup('processing')},
    {splitIntents:true,parallelIntents:true,complete,audit:e=>events.push(e),...options});
  return {reads,events,customerRead};
}

test('both calls overlap, see only their clause and commit in question order',async()=>{
  const pending=[],messages=[];
  const {reads,events,customerRead}=setup(m=>{
    messages.push(m);
    return new Promise(resolve=>pending.push(resolve));
  });
  const reply=customerRead(question);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(messages.map(m=>m[1].content),[first,second]);
  assert.doesNotMatch(JSON.stringify(messages),/fixture/);
  pending[1]('order.refund');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(reads,[]);
  pending[0]('order.delivery');
  assert.equal((await reply).kind,'answer');
  assert.deepEqual(reads,[['fixture','C303'],['fixture','B202']]);
  assert.deepEqual(events.filter(e=>e.event==='customer_intent').map(e=>e.clause),[2,1]);
  assert.doesNotMatch(JSON.stringify(events),/fixture|C303|B202/);
});

test('independent failures, disagreement and duplicate results never allow partial reads',async()=>{
  for(const choice of ['PASS','CLARIFY','unregistered','order.delivery','order.refund|order.delivery',null]){
    const {reads,customerRead}=setup(m=>{
      if(m[1].content===first)return 'order.delivery';
      if(choice===null)throw Error('private');
      return choice;
    });
    assert.notEqual((await customerRead(question)).kind,'answer');
    assert.deepEqual(reads,[]);
  }
  const {reads,customerRead}=setup(m=>m[1].content===first?'order.refund':'order.delivery');
  assert.equal((await customerRead(question)).kind,'clarify');
  assert.deepEqual(reads,[]);
  assert.throws(()=>setup(()=>null,{numericPairs:true}),/pair policy/);
});

test('one deadline aborts the stalled call; session loss after both selections stops reads',async()=>{
  let stalled;
  const lab=setup((m,{signal})=>{
    if(m[1].content===first)return 'order.delivery';
    stalled=signal;
    return new Promise(()=>{});
  },{intentTimeoutMs:25});
  assert.equal((await lab.customerRead(question)).kind,'unavailable');
  assert.equal(stalled.aborted,true);
  assert.deepEqual(lab.reads,[]);
  const other=setup(m=>m[1].content===first?'order.delivery':'order.refund');
  let checks=0;
  await assert.rejects(other.customerRead({...question,checkSession:()=>{if(++checks===2)throw Error('logout');}}),/logout/);
  assert.deepEqual(other.reads,[]);
});

test('only validated token counts enter response metrics',async()=>{
  for(const cached of [0,4,6,'private']){
    const client=intentModel({endpoint:'https://example.invalid/',apiKey:'test',model:'fixture'},()=>Response.json({
      choices:[{finish_reason:'stop',message:{content:'PASS'}}],
      usage:{prompt_tokens:5,completion_tokens:1,prompt_cache_hit_tokens:cached,extra:'private'}
    }));
    const {signal}=new AbortController();
    await client([],{signal});
    const trace=intentResponse(signal);
    assert.equal(trace.input_tokens,5);
    assert.equal(trace.output_tokens,1);
    assert.equal(trace.cached_tokens,[0,4].includes(cached)?cached:undefined);
    assert.doesNotMatch(JSON.stringify(trace),/private/);
  }
});
