import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {registerActions} from '../host-kit/customer-action.mjs';
import {createActionDraft} from '../host-kit/action-draft.mjs';

const read=name=>JSON.parse(readFileSync(new URL(name,import.meta.url)));
const cases=read('confirmation.json');
const registry=registerActions(read('preflight.json').definitions);
const actor={customerID:'customer-A',binding:'login-A'};
const identity=()=>actor;
const policy={action:'repair.reschedule',target:'ticket',allowedStates:['scheduled'],
  authorize:()=>true,lookup:({customerID,reference})=>({customerID,reference,state:'scheduled'})};
const create=now=>createActionDraft(registry,policy.action,actor.binding,{
  labels:{ticket:'编号'},initial:{ticket:'T1'},now
});

for(const [text,expected] of cases)test('confirmation: '+text,async()=>{
  let now=0;
  const draft=create(()=>now);
  if(text==='草稿期限')now=290000;
  const card=await draft.requestConfirmation(identity,policy);
  assert.equal(card.status,'awaiting_confirmation');
  assert.equal(card.expiresAt,Math.min(now+120000,300000));
  assert.match(card.prompt,/维修改期\n编号："T1"/);
  assert.doesNotMatch(card.prompt,/customer-A|login-A/);
  const id=card.confirmationID;
  assert.ok(id);
  const current={...actor};
  let message='确认办理';
  switch(text){
    case '过期':case '草稿期限':now=card.expiresAt;break;
    case '换人':current.customerID='B';break;
    case '换会话':current.binding='B';break;
    case '登出':break;
    case '换卡':await draft.requestConfirmation(identity,policy);break;
    case '重新拒绝':
      assert.deepEqual(await draft.requestConfirmation(identity,{...policy,authorize:()=>false}),{status:'forbidden'});
      break;
    case '直接改口':draft.reply(actor.binding,'编号:T2');break;
    default:message=text;
  }
  assert.equal(draft.respond(text==='登出'?null:current,id,message).status,expected);
  assert.equal(draft.respond(actor,id,'确认').status,'inactive');
  if(['cancelled','confirmed'].includes(expected))assert.equal(draft.view(actor.binding).status,'inactive');
  if(expected==='ready'){
    const next=await draft.requestConfirmation(identity,policy);
    assert.match(next.prompt,/编号："T2"/);
    assert.equal(draft.respond(actor,id,'确认').status,'inactive');
    assert.equal(draft.respond(actor,next.confirmationID,'确认').status,'confirmed');
  }
});

test('late successful check cannot replace the newer card',async()=>{
  const draft=create();
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const older=draft.requestConfirmation(identity,{...policy,lookup:async input=>{
    await gate;
    return policy.lookup(input);
  }});
  await new Promise(resolve=>setImmediate(resolve));
  const latest=await draft.requestConfirmation(identity,policy);
  release();
  assert.deepEqual(await older,{status:'inactive'});
  assert.equal(draft.respond(actor,latest.confirmationID,'确认').status,'confirmed');
});

test('PHP shares confirmation cases',()=>{
  const file=fileURLToPath(new URL('confirmation-test.php',import.meta.url));
  assert.equal(execFileSync('php',[file],{encoding:'utf8'}).trim(),cases.length+' confirmation checks passed');
});
