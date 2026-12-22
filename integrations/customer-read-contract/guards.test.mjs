import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {registerReads} from '../host-kit/customer-read.mjs';

const request={customerID:'private-owner',content:'private-question'};
const entry={
  id:'sample',enabled:true,plan:()=>({selector:'reference',reference:'private-ticket'}),
  labels:{clarify:'which',ready:'ok',not_found:'missing',unavailable:'retry'}
};
const found={outcome:'found',state:'ready'};

test('execution deadline aborts pending work once; audit has no customer data',async()=>{
  const rows=[];
  let finish,options;
  const execute=(_,opts)=>{options=opts;return new Promise(resolve=>{finish=resolve;});};
  const {customerRead}=registerReads([{...entry,execute}],{timeoutMs:10,audit:row=>rows.push(row)});
  await assert.rejects(customerRead({...request,customerID:' '}),/missing customer/);
  assert.equal(options,undefined);
  assert.deepEqual(await customerRead(request),{kind:'unavailable',text:'retry'});
  assert.equal(options.signal.aborted,true);
  assert.equal(options.timeoutMs,10);
  finish(found);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(rows.map(r=>r.outcome),['timeout']);
  assert.deepEqual(Object.keys(rows[0]).sort(),['at','capability','elapsed_ms','event','outcome']);
  assert.equal(JSON.stringify(rows).includes('private'),false);
});

test('safe failure categories, rejected audit sink and policy bounds',async()=>{
  for(const timeoutMs of [0,10001,1.5])assert.throws(()=>registerReads([],{timeoutMs}));
  const rows=[];
  for(const result of [null,{...found,raw:'private'},{outcome:'unavailable'},{outcome:'not_found'},found]){
    const execute=()=>{if(!result)throw Error('private');return result;};
    const audit=async row=>{rows.push(row);throw Error('log offline');};
    const answer=await registerReads([{...entry,execute}],{audit}).customerRead(request);
    assert.equal(answer.text,result===found?'ok':result?.outcome==='not_found'?'missing':'retry');
  }
  assert.deepEqual(rows.map(r=>r.outcome),['error','invalid_result','unavailable','not_found','found']);
  assert.equal(JSON.stringify(rows).includes('private'),false);
});

test('PHP rejects late reads and sanitizes exceptions and audit fields',()=>{
  execFileSync('php',[fileURLToPath(new URL('./guards-test.php',import.meta.url))],{timeout:5000});
});
