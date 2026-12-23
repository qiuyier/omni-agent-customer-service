import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {registerReads} from '../host-kit/customer-read.mjs';
import {intentModel} from '../host-kit/intent-model.mjs';
import {repairCapability} from '../device-repair/customer-read.mjs';

test('rules first; model can select one enabled structured capability, never its arguments',async()=>{
  const calls=[],rows=[],requests=[];
  const repair=repairCapability({enabled:true,lookup:(id,no)=>{calls.push([id,no]);return {state:'ready'};}});
  const other={...repair,id:'rental',plan:()=>null,
    intent:{description:'租赁状态',extract:content=>({selector:'reference',reference:content.match(/T-\d+/)[0]})},
    execute:({customerID,params})=>{calls.push([customerID,params.reference]);return {outcome:'not_found'};}};
  let response='repair.progress';
  const complete=intentModel({endpoint:'https://example.invalid/chat/completions',model:'offline',apiKey:'test'},async(url,init)=>{
    requests.push(JSON.parse(init.body));
    return Response.json({choices:[{finish_reason:'stop',message:{content:response}}]});
  });
  const registry=registerReads([repair,other,{...other,id:'hidden',enabled:false}],{complete,audit:r=>rows.push(r)});
  const ask=(content,checkSession)=>registry.customerRead({customerID:'private-owner',content,previousExchange:()=>null,checkSession});
  await ask('维修单号 R-1 修好了吗？');
  assert.equal(requests.length,0);
  const question='我那个 r-123 今天能过去拿了不？';
  assert.equal((await ask(question)).kind,'answer');
  assert.deepEqual(calls,[['private-owner','R-1'],['private-owner','R-123']]);
  assert.equal(requests[0].messages[1].content,question);
  assert.doesNotMatch(JSON.stringify(requests),/private-owner|hidden|ready/);
  assert.match(requests[0].messages[0].content,/rental/);
  assert.equal((await ask('R-1 和 R-2 哪个能拿？')).kind,'clarify');
  await assert.rejects(ask(question,()=>{throw Error('logout');}),/logout/);
  for(const [value,kind] of [['hidden','unavailable'],['repair.progress R-9','unavailable'],['PASS','pass'],['CLARIFY','clarify'],[null,'unavailable']]){
    response=value;
    assert.equal((await ask(question)).kind,kind);
  }
  assert.equal(calls.length,2);
  assert.doesNotMatch(JSON.stringify(rows),/private-owner|hidden|R-9|r-123/);
  response='rental';
  await ask('租来的设备 T-7 啥情况');
  assert.deepEqual(calls.at(-1),['private-owner','T-7']);
});

test('model timeout aborts without lookup; no model unless opted in',async()=>{
  let signal;
  const rows=[];
  const entry=repairCapability({enabled:true,lookup:()=>{throw Error('unexpected');}});
  const request={content:'R-1 能领了不',customerID:'owner'};
  assert.equal((await registerReads([entry]).customerRead(request)).kind,'pass');
  const complete=(_,options)=>{signal=options.signal;return new Promise(()=>{});};
  const {customerRead}=registerReads([entry],{complete,intentTimeoutMs:10,audit:r=>rows.push(r)});
  assert.equal((await customerRead(request)).kind,'unavailable');
  assert.equal(signal.aborted,true);
  assert.deepEqual(rows.map(r=>r.outcome),['timeout']);
});

test('PHP model routing with order adapter',()=>{
  execFileSync('php',[fileURLToPath(new URL('./intent-test.php',import.meta.url))],{timeout:5000});
});
