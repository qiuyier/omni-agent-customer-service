import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,readFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {SimulationJournal} from '../host-kit/simulation-journal.mjs';
import {createActionDraft} from '../host-kit/action-draft.mjs';
import {registerActions} from '../host-kit/customer-action.mjs';

function lab(t){
  const dir=mkdtempSync(join(tmpdir(),'omni-sim-'));
  const file=join(dir,'lab.sqlite');
  const db=new DatabaseSync(file);
  t.after(()=>{db.close();unlinkSync(file);rmdirSync(dir);});
  db.exec(readFileSync(new URL('../host-kit/simulation-journal.sql',import.meta.url),'utf8'));
  function args(php,op,key='',mode='success'){
    const worker=fileURLToPath(new URL(php?'journal-worker.php':'journal-worker.mjs',import.meta.url));
    return [php?'php':process.execPath,[worker,file,op,key,mode]];
  }
  function run(...input){
    const child=spawnSync(...args(...input),{encoding:'utf8',timeout:10000});
    if(['interrupt','after'].includes(input[1])){
      assert.equal(child.signal,'SIGKILL',child.stderr);
      return;
    }
    assert.equal(child.status,0,child.stderr);
    return JSON.parse(child.stdout);
  }
  function effects(key){
    return db.prepare('SELECT receipt FROM simulation_effects WHERE card=?').all(key).map(row=>row.receipt);
  }
  return {db,args,run,effects};
}

test('restart after confirmation and simultaneous Node/PHP workers share one effect',async t=>{
  const {db,args,run,effects}=lab(t);
  const {key}=run(true,'create');
  assert.deepEqual(effects(key),[]);
  for(const op of ['foreign','session'])assert.equal(run(false,op,key).status,'inactive');
  assert.equal(run(false,'temporary',key).status,'unavailable');
  assert.deepEqual(effects(key),[]);
  db.exec('BEGIN IMMEDIATE');
  const workers=Array.from({length:8},(_,i)=>{
    const child=spawn(...args(i%2,'race',key),{timeout:10000});
    let out='';
    child.stdout.on('data',chunk=>{out+=chunk;});
    const closed=once(child,'close');
    const ready=Promise.race([once(child.stderr,'data').then(([chunk])=>String(chunk).includes('ready')),
      closed.then(()=>false)]);
    return {ready,closed,result:()=>JSON.parse(out)};
  });
  let ready;
  try{ready=await Promise.all(workers.map(w=>w.ready));}
  finally{db.exec('COMMIT');}
  const statuses=await Promise.all(workers.map(w=>w.closed));
  assert.ok(ready.every(Boolean));
  assert.ok(statuses.every(([code])=>code===0));
  const winner=workers[0].result();
  assert.equal(winner.status,'succeeded');
  for(const w of workers)assert.deepEqual(w.result(),winner);
  assert.deepEqual(run(false,'recover',key),winner);
  assert.deepEqual(effects(key),[winner.reference]);
});

for(const op of ['interrupt','after'])test('kill worker: '+op,t=>{
  const {db,run,effects}=lab(t);
  const {key}=run(false,'create');
  run(false,op,key);
  const before=db.prepare('SELECT result FROM simulation_jobs WHERE card=?').get(key);
  assert.equal(before.result===null,op==='interrupt');
  assert.equal(effects(key).length,op==='interrupt'?0:1);
  const result=run(true,'recover',key);
  assert.equal(result.status,'succeeded');
  assert.deepEqual(run(false,'recover',key),result);
  assert.deepEqual(effects(key),[result.reference]);
});

test('persist denial, expiry, unknown, rejection and lost receipts across runtimes',t=>{
  const {db,run,effects}=lab(t);
  const denied=run(false,'create').key;
  assert.equal(run(true,'deny',denied).status,'forbidden');
  assert.equal(run(false,'recover',denied).status,'forbidden');
  assert.deepEqual(effects(denied),[]);
  const expired=run(true,'create').key;
  db.prepare('UPDATE simulation_jobs SET expires=0 WHERE card=?').run(expired);
  assert.equal(run(false,'recover',expired).status,'expired');
  assert.deepEqual(effects(expired),[]);
  for(const php of [true,false]){
    for(const mode of ['lost_response','reject','unresolved']){
      const {key,result}=run(php,'execute','',mode);
      assert.equal(result.status,mode==='reject'?'failed':'unknown');
      const again=run(!php,'recover',key);
      if(mode==='lost_response'){
        assert.equal(again.status,'succeeded');
        assert.deepEqual(effects(key),[again.reference]);
      }else{
        assert.deepEqual(again,result);
        assert.deepEqual(effects(key),[]);
      }
      assert.equal(run(false,'foreign',key).status,'inactive');
    }
  }
});

test('a failed confirmation write never acknowledges or dispatches the card',async t=>{
  const {db,run}=lab(t);
  const registry=registerActions(JSON.parse(readFileSync(new URL('preflight.json',import.meta.url))).definitions);
  const actor={customerID:'A',binding:'lab-session'};
  const action='repair.reschedule';
  const simulation=new SimulationJournal(db);
  const draft=createActionDraft(registry,action,actor.binding,{initial:{ticket:'T1'},simulation});
  const card=await draft.requestConfirmation(()=>actor,{action,target:'ticket',allowedStates:['open'],
    authorize:()=>true,lookup:({customerID,reference})=>({customerID,reference,state:'open'})});
  assert.equal(card.status,'awaiting_confirmation');
  db.exec('PRAGMA query_only=ON');
  assert.deepEqual(draft.respond(actor,card.confirmationID,'确认'),{status:'unavailable'});
  assert.deepEqual(await draft.executeSimulation(actor,card.confirmationID),{status:'inactive'});
  assert.equal(run(true,'recover',card.confirmationID).status,'inactive');
  assert.equal(db.prepare('SELECT count(*) AS n FROM simulation_jobs').get().n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM simulation_effects').get().n,0);
});
