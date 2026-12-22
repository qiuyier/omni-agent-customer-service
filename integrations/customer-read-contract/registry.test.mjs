import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {registerReads} from '../host-kit/customer-read.mjs';
import {repairCapability} from '../device-repair/customer-read.mjs';

test('host-scoped registry: select before reading, do not race or fall through',async()=>{
  const calls=[];
  const entry=id=>({id,enabled:true,match:input=>{
    assert.deepEqual(Object.keys(input).sort(),['content','previousExchange']);
    return input.content.includes(id);
  },read:({customerID})=>{calls.push([id,customerID]);return {kind:'answer',text:id};}});
  const off={...entry('off'),match:()=>assert.fail('disabled matcher invoked')};
  delete off.enabled;
  const a=entry('alpha'),b=entry('beta');
  const registry=registerReads([a,b,off]);
  a.enabled=false;
  assert.deepEqual(registry.list(),[{id:'alpha',enabled:true},{id:'beta',enabled:true},{id:'off',enabled:false}]);
  const ask=content=>registry.customerRead({content,customerID:'owner',previousExchange:()=>assert.fail('unexpected history')});
  assert.equal((await ask('off')).kind,'pass');
  assert.equal((await ask('alpha beta')).kind,'clarify');
  assert.deepEqual(calls,[]);
  assert.equal((await ask('beta')).text,'beta');
  assert.equal((await ask('alpha')).text,'alpha');
  assert.deepEqual(calls,[['beta','owner'],['alpha','owner']]);
  assert.equal((await registerReads([a]).customerRead({content:'alpha'})).kind,'pass');
  for(const defs of [[a,a],[{...a,id:'bad id'}],[{...a,enabled:'false'}],[{...a,read:null}]]){
    assert.throws(()=>registerReads(defs));
  }
  const bad=registerReads([{...b,match:()=>1}]);
  await assert.rejects(bad.customerRead({content:'beta'}),/invalid capability match/);
  assert.equal(calls.length,2);
});

test('repair and a second matcher share only one history read per message',async()=>{
  let histories=0,reads=0;
  const repair=repairCapability({enabled:true,lookup:()=>{reads++;return {state:'ready'};}});
  const other={id:'other',enabled:true,match:async({previousExchange})=>{await previousExchange();return false;},read:()=>assert.fail()};
  const {customerRead}=registerReads([other,repair]);
  const question='我送修的设备修好了吗？';
  const {text:answer}=await customerRead({content:question,customerID:'a',previousExchange:()=>null});
  const reply=await customerRead({content:'R-123',customerID:'a',previousExchange:()=>{histories++;return {question,answer};}});
  assert.equal(reply.kind,'answer');
  assert.equal((await customerRead({content:'R-123',customerID:'b',previousExchange:()=>{histories++;return null;}})).kind,'pass');
  assert.equal(histories,2);assert.equal(reads,1);
});

test('PHP registry has the same multi-capability boundaries',()=>{
  execFileSync('php',[fileURLToPath(new URL('./registry-test.php',import.meta.url))],{timeout:5000});
});
