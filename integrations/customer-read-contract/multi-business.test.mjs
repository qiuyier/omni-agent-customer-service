import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {serviceQueries} from '../device-repair/service-queries.mjs';
import {registerReads} from '../host-kit/customer-read.mjs';

test('disabled topics cannot be reinterpreted by a different service',async()=>{
  const calls=[];
  const registry=serviceQueries({shipping:()=>calls.push('shipping')},{complete:()=>calls.push('model')});
  const decision=await registry.customerRead({customerID:'owner',content:'订单号 A101 退款进度'});
  assert.deepEqual(decision,{kind:'pass'});
  assert.deepEqual(calls,[]);
  for(const topic of [[],[''],['valid',null],'bad'])assert.throws(()=>registerReads([{
    id:'test',labels:{clarify:'?',not_found:'-',unavailable:'!'},topic,plan:()=>null,execute:()=>null
  }]),/invalid read topic/);
});

test('PHP order, refund and delivery transitions and lookup boundaries',()=>{
  execFileSync('php',[fileURLToPath(new URL('./multi-business-test.php',import.meta.url))],{timeout:5000});
});

test('a disabled alias does not shadow the enabled topic or cause a conflict',async()=>{
  const entry={enabled:true,topic:['查询'],plan:()=>({selector:'reference',reference:'A1'}),
    labels:{clarify:'?',not_found:'-',unavailable:'!',ready:'ok'},execute:()=>({outcome:'found',state:'ready'})};
  const {customerRead}=registerReads([{...entry,id:'off',enabled:false},{...entry,id:'on'}],{audit:()=>{}});
  assert.deepEqual(await customerRead({content:'查询',customerID:'owner'}),{kind:'answer',text:'ok'});
});
