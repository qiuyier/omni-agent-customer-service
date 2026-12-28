// Child process for journal.test.mjs. Only open an existing disposable lab file.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {registerActions} from '../host-kit/customer-action.mjs';
import {createActionDraft,recoverSimulation} from '../host-kit/action-draft.mjs';
import {SimulationJournal} from '../host-kit/simulation-journal.mjs';

const [file,operation,key,mode='success']=process.argv.slice(2);
if(!/\/omni-sim-[\w-]+\/lab\.sqlite$/u.test(file))throw Error('expected lab database');
const db=new DatabaseSync(file);
const journal=new SimulationJournal(db,mode);
const registry=registerActions(JSON.parse(readFileSync(new URL('preflight.json',import.meta.url))).definitions);
const actor={binding:'lab-session',customerID:'A'};
const identity=()=>actor;
const policy={action:'repair.reschedule',target:'ticket',allowedStates:['open'],
  authorize:()=>operation!=='deny',
  lookup:({reference,customerID})=>{
    if(operation==='race')console.error('ready');
    if(operation==='temporary')throw Error('offline');
    return {reference,customerID,state:'open'};
  }
};
if(operation==='create'||operation==='execute'){
  const draft=createActionDraft(registry,policy.action,actor.binding,{initial:{ticket:'T1'},simulation:journal});
  const {confirmationID}=await draft.requestConfirmation(identity,policy);
  if(draft.respond(actor,confirmationID,'确认').status!=='confirmed')throw Error('not confirmed');
  const result=operation==='execute'?await draft.executeSimulation(actor,confirmationID):null;
  console.log(JSON.stringify({key:confirmationID,result}));
}else{
  if(operation==='interrupt'){
    db.function('interrupt',()=>process.kill(process.pid,'SIGKILL'));
    db.exec(`CREATE TEMP TRIGGER interrupt_job AFTER INSERT ON simulation_effects
      BEGIN SELECT interrupt(); END;`);
  }
  if(operation==='foreign')actor.customerID='B';
  if(operation==='session')actor.binding='other';
  const result=await recoverSimulation(registry,journal,actor,key,identity,policy);
  if(operation==='after'&&result.status==='succeeded')process.kill(process.pid,'SIGKILL');
  console.log(JSON.stringify(result));
}
db.close();
