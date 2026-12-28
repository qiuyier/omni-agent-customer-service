import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {registerActions} from '../host-kit/customer-action.mjs';
import {createActionDraft} from '../host-kit/action-draft.mjs';

const {definitions,cases}=JSON.parse(readFileSync(new URL('preflight.json',import.meta.url)));
const registry=registerActions(definitions);

for(const [name,status,checks,reads] of cases)test('preflight: '+name,async()=>{
  const action=definitions[Number(name==='repair')].id;
  let now=0,auth=0,read=0,signal;
  const draft=createActionDraft(registry,action,'login-A',{now:()=>now,initial:name==='missing'?{}:{ticket:'T1'}});
  if(name==='expired')now=300000;
  const actor={binding:name==='foreign-session'?'login-B':'login-A',customerID:'A'};
  const state=name==='repair'?'scheduled':'open';
  let received;
  const policy={action,target:'ticket',allowedStates:[state],
    authorize(){
      auth++;
      if(name==='auth-error')throw Error('private');
      if(name==='revoked')actor.binding='other';
      if(name==='invalid-permission')return 1;
      return name!=='denied';
    },
    lookup(input,options){
      read++;
      received=input;
      if(name==='timeout'){signal=options.signal;return new Promise(()=>{});}
      if(name==='db-error')throw Error('private');
      if(name==='absent')return null;
      if(name==='switch')actor.customerID='B';
      if(name==='changed'){
        draft.reply('login-A','ticket:T2');
        draft.reply('login-A','ticket:T1');
      }
      if(name==='cancelled')draft.reply('login-A','取消');
      return {customerID:name==='foreign-owner'?'B':'A',reference:name==='wrong-ticket'?'T2':'T1',
        state:name==='invalid-row'?null:name==='closed'?'closed':name==='unknown-state'?'unrecognized':state};
    }
  };
  const result=await draft.preflight(()=>name==='logout'?null:actor,policy,name==='timeout'?20:2000);
  assert.deepEqual(result,{status});
  assert.deepEqual([auth,read],[checks,reads]);
  if(read)assert.deepEqual(received,{action,customerID:'A',reference:'T1',params:{ticket:'T1'}});
  if(signal)assert.equal(signal.aborted,true);
});

test('no cached approval, no late lookup and no mismatched policy',async()=>{
  const action='order.cancel';
  const draft=createActionDraft(registry,action,'login',{initial:{ticket:'T1'}});
  const identity=()=>({customerID:'A',binding:'login'});
  let count=0;
  const policy={action,target:'ticket',allowedStates:['open'],authorize:()=>true,
    lookup:()=>({customerID:'A',reference:'T1',state:count++?'closed':'open'})};
  assert.equal((await draft.preflight(identity,policy)).status,'eligible');
  assert.equal((await draft.preflight(identity,policy)).status,'blocked');
  for(const bad of [{action:'repair.reschedule'},{target:'uid'},{allowedStates:[]},{lookup:null}]){
    await assert.rejects(draft.preflight(identity,{...policy,...bad}),TypeError);
  }
  const wait=Promise.withResolvers();
  assert.equal((await draft.preflight(identity,{...policy,authorize:()=>wait.promise},10)).status,'unavailable');
  wait.resolve(true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(count,2);
});

test('PHP runs the same preflight matrix',()=>{
  execFileSync('php',[fileURLToPath(new URL('./preflight-test.php',import.meta.url))],{timeout:5000});
});
