import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {registerActions} from '../host-kit/customer-action.mjs';
import {createActionDraft} from '../host-kit/action-draft.mjs';
import {MockActionAdapter} from '../host-kit/mock-action-adapter.mjs';

const read=name=>JSON.parse(readFileSync(new URL(name,import.meta.url)));
const registry=registerActions(read('preflight.json').definitions);
const cases=read('execution.json');
const actor={customerID:'A',binding:'login-A'};

for(const [name,mode,first,next,calls,effects] of cases)test('simulation: '+name,async()=>{
  const simulation=new MockActionAdapter(mode);
  const action=name==='normal'?'order.cancel':'repair.reschedule';
  let now=0,phase='',checks=0;
  const draft=createActionDraft(registry,action,actor.binding,{
    simulation:name==='disabled'?null:simulation,initial:{ticket:'T1'},now:()=>now
  });
  const identity=()=>phase==='logout'?null:phase==='switch'?{...actor,customerID:'B'}:actor;
  const policy={action,target:'ticket',allowedStates:['open'],
    authorize(){checks++;return phase!=='revoked';},
    lookup({reference}){
      if(phase==='temporary')throw Error('private');
      if(phase==='missing')return null;
      if(phase==='during')now=120000;
      return {reference,customerID:phase==='owner'?'B':'A',state:phase==='closed'?'closed':'open'};
    }
  };
  const {confirmationID:key}=await draft.requestConfirmation(identity,policy);
  assert.ok(key);
  const run=()=>draft.executeSimulation(actor,key);
  assert.deepEqual(await run(),{status:'inactive'});
  draft.respond(actor,key,name==='cancel'?'取消':name==='edit'?'ticket:T2':'确认');
  assert.equal(simulation.submissions,0);
  assert.deepEqual(await draft.executeSimulation({...actor,binding:'other'},key),{status:'inactive'});
  assert.deepEqual(await draft.executeSimulation(actor,'other'),{status:'inactive'});
  phase=name;
  if(name==='expired')now=120000;
  const task=run();
  if(name==='normal')assert.deepEqual(await run(),{status:'in_progress'});
  const result=await task;
  assert.equal(result.status,first);
  if(first==='unknown')assert.deepEqual(result,{action,status:'unknown'});
  if(name==='temporary')assert.equal(simulation.submissions,0);
  if(name==='lost')now=310000;
  phase='';
  const again=await run();
  assert.equal(again.status,next);
  if(name==='normal')assert.deepEqual(result,again);
  assert.deepEqual(await draft.executeSimulation({...actor,customerID:'B'},key),{status:'inactive'});
  const snapshot={...again};
  again.status='invalid';
  assert.deepEqual(await run(),snapshot);
  assert.equal(simulation.submissions,calls);
  assert.equal(simulation.effects,effects);
  if(calls)assert.equal(checks,name==='temporary'?3:2);
});

test('adapter deduplicates matching input and rejects conflicting reuse',()=>{
  const mock=new MockActionAdapter();
  const input={key:'unique',action:'repair.reschedule',customerID:'A',binding:'login-A',params:{ticket:'T1'}};
  const result=mock.submit(input);
  assert.deepEqual(mock.submit(input),result);
  assert.equal(mock.submit({...input,params:{ticket:'T2'}}).status,'unknown');
  assert.equal(mock.effects,1);
});

test('PHP runs shared execution cases',()=>{
  const path=fileURLToPath(new URL('execution-test.php',import.meta.url));
  assert.equal(execFileSync('php',[path],{encoding:'utf8'}).trim(),cases.length+' execution checks passed');
});
