import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {serviceQueries} from '../device-repair/service-queries.mjs';
import {pairs} from './pair-cases.mjs';

const config=()=>JSON.parse(readFileSync(new URL('./semantics.example.json',import.meta.url),'utf8'));
function setup(semantics=config(),splitIntents=true){
  const reads=[],models=[],remembered=[];
  const lookup=state=>(owner,no)=>{reads.push([owner,no]);return {state};};
  const {customerRead}=serviceQueries({shipping:lookup('pending'),refund:lookup('processing'),
    delivery:lookup('sent'),repair:lookup('ready')},{semantics,splitIntents,audit:()=>{},
    complete:m=>{models.push(m);return 'PASS';}});
  const ask=content=>customerRead({content,customerID:'fixture',previousExchange:()=>null,
    checkSession:()=>{},rememberRead:r=>remembered.push(r)});
  return {ask,reads,models,remembered};
}

test('whole questions across domains use local extractors and preserve clause order',async()=>{
  const settings=config();
  const {ask,reads,models,remembered}=setup(settings);
  settings['repair.progress'].questions.length=0;
  for(const [,content,,kind,,a,,b] of pairs){
    assert.equal((await ask(content)).kind,kind,content);
    assert.deepEqual(reads.splice(0),a?[['fixture',a],['fixture',b]]:[]);
  }
  assert.deepEqual(remembered,[]);
  const prior=await ask('订单号 LAB404 退回的款项到哪一步了？订单号 LAB101 物流状态');
  assert.equal(prior.kind,'answer');
  assert.deepEqual(reads.splice(0),[['fixture','LAB404'],['fixture','LAB101']]);
  assert.equal((await ask('我的钱退回来了吗？')).kind,'clarify');
  assert.deepEqual(remembered,[{capability:'order.refund',reference:null}]);
  assert.equal((await ask('我拿去检修的 BAD123 能取了吗？')).kind,'clarify');
  const single=setup(config(),false);
  assert.equal((await single.ask('订单号 A101 B202 退回的款项到哪一步了')).kind,'clarify');
  assert.deepEqual(single.models,[]);
  assert.deepEqual(single.reads,[]);
  assert.deepEqual(reads,[]);
  assert.deepEqual(models,[]);
});

test('aliases constrain fallback without directly authorizing reads',async()=>{
  const {ask,reads,models}=setup();
  assert.equal((await ask('订单号 A123 退回的款项还要多久？')).kind,'pass');
  assert.deepEqual(JSON.parse(models[0][0].content.split('候选：')[1]).map(c=>c.id),['order.refund']);
  await ask('帮我撤销订单号 A123 退回的款项到哪一步了');
  assert.deepEqual(reads,[]);
});

test('reject conflicts, unknown capabilities and unsafe template syntax at registration',()=>{
  for(const spec of [
    {unknown:{aliases:['x']}},
    {'order.refund':{aliases:['检修']}},
    {'order.refund':{aliases:['收款']},'repair.progress':{aliases:['收款']}},
    {'order.refund':{questions:['退款和物流']}},
    {'order.refund':{questions:['退款 {ref} {ref}']}},
    {'order.refund':{questions:['退款 {uid}']}},
    {'order.refund':{questions:['查一下']}},
    {'order.refund':{aliases:[' ']}}
  ])assert.throws(()=>setup(spec));
});

test('PHP shares the order semantics fixture',()=>{
  execFileSync('php',[fileURLToPath(new URL('./semantics-test.php',import.meta.url))],{timeout:5000});
});
