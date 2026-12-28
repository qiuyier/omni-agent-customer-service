import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createActionRecognizer} from '../host-kit/action-intent.mjs';
import {registerActions} from '../host-kit/customer-action.mjs';

const {definitions,aliases,cases,nominationChecks}=JSON.parse(readFileSync(new URL('./intent-cases.json',import.meta.url)));
const registry=registerActions(definitions);

test('local routing, explicit action candidates and strict fallback',async()=>{
  for(const [content,expected,answer] of cases){
    const calls=[];
    const recognize=createActionRecognizer(registry,{aliases,complete:(messages,options)=>{
      calls.push({messages,options});return answer;
    }});
    const decision=await recognize(content);
    assert.deepEqual(decision,expected.includes('.')?{kind:'action',action:expected}:{kind:expected},content);
    assert.equal(calls.length,Number(answer!==undefined),content);
    if(calls.length){
      const {messages,options}=calls[0];
      assert.equal(options.timeoutMs,5000);
      assert.deepEqual(messages[1],{role:'user',content});
      assert.equal(messages.length,2);
      assert.deepEqual(JSON.parse(messages[0].content.split('候选：').at(-1)),
        (({id,title,description})=>({id,title,description}))(definitions[content.includes('维修')?1:0]));
    }
  }
});

test('no implicit model, ambiguous aliases and failures never authorize a choice',async()=>{
  const text='帮我取消订单 A123';
  const local=createActionRecognizer(registry);
  assert.deepEqual(await local(text),{kind:'clarify'});
  await assert.rejects(local(' '),TypeError);
  assert.throws(()=>createActionRecognizer(registry,{aliases:{unknown:['改签']}}));
  const both=createActionRecognizer(registry,{aliases:{'repair.book':['预约'],'room.reserve':['预约']}});
  assert.deepEqual(await both('帮我预约'),{kind:'clarify'});
  let signal;
  for(const complete of [()=>{throw Error('private');},()=>({action:'order.cancel'}),
    (_,opts)=>{signal=opts.signal;return new Promise(()=>{});}]){
    assert.deepEqual(await createActionRecognizer(registry,{complete,timeoutMs:10})(text),{kind:'clarify'});
  }
  assert.ok(signal.aborted);
});

test('PHP runs the same action intent cases',()=>{
  execFileSync('php',[fileURLToPath(new URL('./intent-test.php',import.meta.url))],{timeout:5000});
});

test('model nomination cannot override negative, uncertain or status wording',async()=>{
  for(const [text,id,kind] of nominationChecks){
    let calls=0;
    const recognize=createActionRecognizer(registry,{aliases,complete:()=>{calls++;return id;}});
    assert.deepEqual(await recognize(text),kind==='action'?{kind,action:id}:{kind},text);
    assert.equal(calls,1,text);
  }
});
