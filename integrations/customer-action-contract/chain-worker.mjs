// Disposable host for the joint acceptance test. No live model or business connector.
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {registerActions} from '../host-kit/customer-action.mjs';
import {createActionRecognizer} from '../host-kit/action-intent.mjs';
import {createActionDraft,recoverSimulation} from '../host-kit/action-draft.mjs';
import {SimulationJournal} from '../host-kit/simulation-journal.mjs';
import {createActionProgress,actionFeedback} from '../host-kit/action-progress.mjs';

const file=process.argv[2];
if(!/\/omni-chain-[\w-]+\/lab\.sqlite$/u.test(file))throw Error('expected disposable lab');
const {definitions,labels,mode,turns,resume}=JSON.parse(readFileSync(0,'utf8'));
const registry=registerActions(definitions);
const db=new DatabaseSync(file);
const journal=new SimulationJournal(db,mode);
const reader=new DatabaseSync(file,{readOnly:true});
const ask=createActionProgress(registry,reader);
const recognize=createActionRecognizer(registry);
const owner={customerID:'A',binding:'session-A'};
let actor=owner,authorized=true,closed=false,offset=0,reads=0,checks=0;
let draft,action=resume?.action,key=resume?.key;
const cards=[];
const identity=()=>actor;
const policy=()=>({action,target:'ticket',allowedStates:['open'],
  authorize(){checks++;return authorized;},
  lookup({reference}){
    reads++;
    if(reference==='NONE')return null;
    return {reference,customerID:reference==='OTHER'?'B':'A',state:closed?'closed':'open'};
  }
});
async function turn([message,card]){
  switch(message){
    case '@deny':authorized=false;return;
    case '@close':closed=true;return;
    case '@expire':offset+=120000;return;
    case '@other':actor={...owner,customerID:'B'};return;
    case '@login':actor={...owner,binding:'new-session'};return;
    case '@owner':actor=owner;return;
    case '@interrupt':
      // Stop only this disposable worker, between simulated effect and receipt.
      db.function('interrupt',()=>process.kill(process.pid,'SIGKILL'));
      db.exec(`CREATE TEMP TRIGGER interrupt_job AFTER INSERT ON simulation_effects
        BEGIN SELECT interrupt(); END;`);
      await recoverSimulation(registry,journal,actor,key,identity,policy());
      throw Error('interruption did not fire');
    case '@execute':case '@recover':{
      const raw=message==='@execute'?await draft.executeSimulation(actor,key)
        :await recoverSimulation(registry,journal,actor,key,identity,policy());
      const feedback=actionFeedback(registry,action,raw);
      return {...feedback,raw:raw.status};
    }
  }
  let result;
  if(card!==undefined){
    result=draft.respond(actor,cards[card],message);
    if(result.status==='confirmed')key=cards[card];
  }else{
    const answer=ask(actor,message);
    if(answer.kind!=='pass')return answer;
    if(draft&&draft.view(actor.binding).status!=='inactive'){
      result=draft.reply(actor.binding,message);
    }else{
      const intent=await recognize(message);
      if(intent.kind!=='action')return intent;
      action=intent.action;
      draft=createActionDraft(registry,action,actor.binding,{labels:labels[action],now:()=>Date.now()+offset,simulation:journal});
      result=draft.view(actor.binding);
    }
  }
  if(result.status!=='ready')return result;
  const preview=await draft.requestConfirmation(identity,policy());
  if(preview.status==='awaiting_confirmation')cards.push(preview.confirmationID);
  return preview;
}
const trace=[];
for(const input of turns){
  const reply=await turn(input);
  if(!reply)continue;
  const {jobs,effects}=db.prepare('SELECT (SELECT count(*) FROM simulation_jobs) jobs,(SELECT count(*) FROM simulation_effects) effects').get();
  trace.push([reply.status??reply.kind,reply.prompt??'',jobs,effects,checks,reads,reply.raw??'']);
}
console.log(JSON.stringify({trace,resume:key?{key,action}:null}));
reader.close();
db.close();
