import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {registerReads} from '../host-kit/customer-read.mjs';
import {repairCapability} from '../device-repair/customer-read.mjs';

async function run(options,modelDelay=0,stallRead=false){
  const budgets=[],events=[];
  const complete=async (_,policy)=>{
    budgets.push(policy.timeoutMs);
    if(modelDelay)await delay(modelDelay,null,{signal:policy.signal});
    return 'repair.progress';
  };
  const lookup=(_,__,policy)=>{
    budgets.push(policy.timeoutMs);
    return stallRead?new Promise(()=>{}):{state:'ready'};
  };
  const registry=registerReads([repairCapability({enabled:true,lookup})],
    {...options,complete,audit:row=>events.push([row.event,row.outcome])});
  const result=await registry.customerRead({content:'平板 R-123 可以领了吗？',customerID:'fixture'});
  return {budgets,events,kind:result.kind};
}

test('a 2489 ms classification fits the new default and leaves the whole read budget',async()=>{
  const {budgets,kind}=await run({},2489);
  assert.deepEqual(budgets,[5000,2000]);
  assert.equal(kind,'answer');
});

test('limits can be configured one at a time and expire independently',async()=>{
  assert.deepEqual((await run({timeoutMs:850})).budgets,[5000,850]);
  assert.deepEqual((await run({intentTimeoutMs:1250})).budgets,[1250,2000]);
  assert.deepEqual(await run({intentTimeoutMs:10,readTimeoutMs:900},80),{
    budgets:[10],events:[['customer_intent','timeout']],kind:'unavailable'
  });
  assert.deepEqual(await run({intentTimeoutMs:1000,readTimeoutMs:10},30,true),{
    budgets:[1000,10],events:[['customer_intent','selected'],['customer_read','timeout']],kind:'unavailable'
  });
  for(const key of ['intentTimeoutMs','readTimeoutMs']){
    for(const value of [0,10001,1.5,'2000',null])assert.throws(()=>registerReads([],{[key]:value}));
  }
  assert.throws(()=>registerReads([],{timeoutMs:100,readTimeoutMs:200}));
});

test('PHP propagates separate budgets to the model and the order lookup',()=>{
  execFileSync('php',[fileURLToPath(new URL('./timeouts-test.php',import.meta.url))],{timeout:5000});
});
