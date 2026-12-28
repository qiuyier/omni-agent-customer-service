import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdtempSync,unlinkSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {registerActions} from '../host-kit/customer-action.mjs';
import {createActionDraft} from '../host-kit/action-draft.mjs';
import {SimulationJournal} from '../host-kit/simulation-journal.mjs';
import {actionFeedback,createActionProgress} from '../host-kit/action-progress.mjs';

const definitions=JSON.parse(readFileSync(new URL('preflight.json',import.meta.url))).definitions;
const registry=registerActions(definitions);
const actor={customerID:'A',binding:'session-A'};
const aliases={'repair.reschedule':['改维修时间'],'order.cancel':['订单取消']};
const action='repair.reschedule';

test('progress and feedback: shared read-only Node/PHP conversation',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'omni-progress-'));
  const file=join(dir,'lab.sqlite');
  const db=new DatabaseSync(file);
  t.after(()=>{db.close();unlinkSync(file);rmdirSync(dir);});
  db.exec(readFileSync(new URL('../host-kit/simulation-journal.sql',import.meta.url),'utf8'));
  const ask=createActionProgress(registry,db,{aliases});
  async function confirm(ticket,mode='success',id=action,who=actor){
    const draft=createActionDraft(registry,id,who.binding,{initial:{ticket},simulation:new SimulationJournal(db,mode)});
    const {confirmationID}=await draft.requestConfirmation(()=>who,{action:id,target:'ticket',allowedStates:['open'],
      authorize:()=>true,lookup:({reference,customerID})=>({reference,customerID,state:'open'})});
    assert.equal(draft.respond(who,confirmationID,'确认').status,'confirmed');
    return ()=>draft.executeSimulation(who,confirmationID);
  }
  const processOrder=await confirm('T1','lost_response');
  assert.equal(ask(actor,'刚才办理成功了吗？').status,'pending');
  const lost=await processOrder();
  assert.equal(actionFeedback(registry,action,lost).status,'unknown');
  assert.equal(ask(actor,'现在处理到哪了？').status,'succeeded');
  const failed=await (await confirm('T2','reject','order.cancel'))();
  await (await confirm('T3','unresolved'))();
  await confirm('T4');
  await (await confirm('T5','success',action,{...actor,customerID:'B'}))();
  await (await confirm('T6','success',action,{...actor,binding:'other'}))();
  const patch=db.prepare('UPDATE simulation_jobs SET result=?,expires=? WHERE card=?');
  for(const [key,result] of [['old',null],['broken','{'],['wrong',JSON.stringify({...failed,action:'order.cancel'})],
    ['accepted',JSON.stringify({action,status:'pending',reference:'private'})]]){
    new SimulationJournal(db).confirm({key,action,...actor,params:{ticket:key}},'ticket',1);
    patch.run(result,1,key);
  }
  const cases=[
    ['刚才办好了吗','pending'],['最近那笔办理成功了吗？','pending'],
    ['现在处理到哪了？','clarify'],['结果出来了吗','clarify'],
    ['帮我查一下取消订单的进度','failed'],['订单取消成功了没？','failed'],
    ['维修改期处理到哪一步了','clarify'],['帮我看一下改维修时间编号T1的结果','succeeded'],
    ['编号T1办理成功了吗','succeeded'],['编号T1办理成功了吗','succeeded'],
    ['编号T2的办理结果','failed'],['编号T3有结果了吗','unknown'],
    ['编号T4怎么样了','pending'],['编号T5的进度','not_found'],['编号T6的结果','not_found'],
    ['编号T7办理成功了吗','not_found'],['编号old办理结果','failed'],
    ['编号broken的结果','unknown'],['编号wrong的结果','unknown'],
    ['编号accepted还在处理中吗','pending'],['取消订单编号T1成功了吗','not_found'],
    ['刚才办理成功了吗','inactive',null],['帮同事查办理进度','clarify'],
    ['维修改期和取消订单都成功了吗','clarify'],['办好了吗，没好就再办一次','clarify'],
    ['登录失败怎么办','pass'],['快递到哪了','pass'],['帮我看下刚才的申请怎么样了','pending'],
    ['帮我取消订单','pass'],['维修改期需要什么条件','pass'],['帮我查物流进度','pass']
  ];
  const feedback=[lost,failed,{status:'blocked'},{status:'expired'},{status:'in_progress'},
    {action,status:'pending',reference:'private'},{action,status:'succeeded',reference:'secret'},
    {action,status:'succeeded'},{status:'unavailable'}];
  const snapshot=()=>['simulation_jobs','simulation_effects'].map(table=>db.prepare('SELECT * FROM '+table).all());
  const before=snapshot();
  db.exec('PRAGMA query_only=ON');
  const replies=cases.map(([text,status,who=actor])=>{
    const result=ask(who,text);
    assert.equal(result.status??result.kind,status,text);
    return result;
  });
  const messages=feedback.map(result=>actionFeedback(registry,result.action??action,result));
  assert.deepEqual(messages.map(m=>m.status),['unknown','failed','failed','failed','pending','pending','succeeded','unknown','unknown']);
  assert.doesNotMatch(JSON.stringify([messages,replies]),/mock-|private|secret|mock_rejected|session-A|T[1-7]/);
  const php=execFileSync('php',[fileURLToPath(new URL('progress-test.php',import.meta.url)),file],{
    encoding:'utf8',input:JSON.stringify({definitions,actor,aliases,cases,feedback,action})});
  assert.deepEqual(JSON.parse(php),[replies,messages]);
  assert.deepEqual(snapshot(),before);
});
