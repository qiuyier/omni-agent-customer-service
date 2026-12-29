import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmdirSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';

const definitions=[
  {id:'repair.reschedule',title:'维修改期',description:'调整本人维修预约',enabled:true,
    parameters:[{name:'ticket',type:'string'},{name:'slot',type:'enum',choices:['上午','下午']}]},
  {id:'room.cancel',title:'取消场地预约',description:'取消本人场地预约',enabled:true,
    parameters:[{name:'ticket',type:'string'}]}
];
const labels={'repair.reschedule':{ticket:'编号',slot:'时段'},'room.cancel':{ticket:'编号'}};
const start=[
  ['帮我维修改期','missing_parameters',{prompt:'请提供编号'}],
  ['R1','missing_parameters',{prompt:'请提供时段'}],
  ['上午','awaiting_confirmation',{prompt:'时段："上午"',checks:1,reads:1}]
];
const confirm=['确认办理','confirmed',{card:0}];
const room=[
  ['帮我取消场地预约','missing_parameters'],
  ['编号：S2','awaiting_confirmation',{prompt:'取消场地预约'}]
];

// A phase ends the worker process. Only the trusted card locator crosses a restart.
function run(t,phases,mode,php){
  const dir=mkdtempSync(join(tmpdir(),'omni-chain-'));
  const file=join(dir,'lab.sqlite');
  const db=new DatabaseSync(file);
  t.after(()=>{db.close();unlinkSync(file);rmdirSync(dir);});
  db.exec(readFileSync(new URL('../host-kit/simulation-journal.sql',import.meta.url),'utf8'));
  let resume=null,jobs=0,effects=0;
  const trace=[];
  for(const phase of phases){
    if(phase==='interrupt'){
      assert.ok(resume);
      const worker=fileURLToPath(new URL('chain-worker.mjs',import.meta.url));
      const child=spawnSync(process.execPath,[worker,file],{encoding:'utf8',timeout:10000,
        input:JSON.stringify({definitions,labels,mode,turns:[['@interrupt']],resume})});
      assert.equal(child.signal,'SIGKILL',child.stderr);
      assert.equal(db.prepare('SELECT result FROM simulation_jobs WHERE card=?').get(resume.key).result,null);
      assert.equal(db.prepare('SELECT count(*) n FROM simulation_effects').get().n,effects);
      continue;
    }
    const worker=fileURLToPath(new URL(php?'chain-worker.php':'chain-worker.mjs',import.meta.url));
    const turns=phase.map(([message,,opts])=>opts?.card===undefined?[message]:[message,opts.card]);
    const output=JSON.parse(execFileSync(php?'php':process.execPath,[worker,file],{
      input:JSON.stringify({definitions,labels,mode,turns,resume}),encoding:'utf8',timeout:10000
    }));
    resume=output.resume;
    const expected=phase.filter(([,status])=>status);
    assert.equal(output.trace.length,expected.length);
    for(const [i,[message,status,opts={}]] of expected.entries()){
      const [actual,prompt,count,applied,checks,reads,raw]=output.trace[i];
      const context=(php?'PHP':'Node')+' '+message;
      assert.equal(actual,status,context);
      if(status==='confirmed')jobs++;
      effects+=opts.effect??0;
      assert.deepEqual([count,applied],[jobs,effects],context);
      if(opts.prompt)assert.ok(prompt.includes(opts.prompt),context+' '+prompt);
      if(opts.checks!==undefined)assert.equal(checks,opts.checks,context);
      if(opts.reads!==undefined)assert.equal(reads,opts.reads,context);
      if(opts.raw)assert.equal(raw,opts.raw,context);
      assert.doesNotMatch(prompt,/session-A|mock-|mock_rejected|customerID|confirmationID/);
    }
    trace.push(...output.trace);
    php=!php;
  }
  const rows=db.prepare('SELECT action,params,result FROM simulation_jobs ORDER BY rowid').all();
  assert.equal(rows.length,jobs);
  assert.equal(db.prepare('SELECT count(DISTINCT card) n FROM simulation_effects').get().n,effects);
  return {trace,rows:rows.map(row=>[row.action,JSON.parse(row.params),JSON.parse(row.result)?.status])};
}

function scenario(name,phases,mode='success'){
  test('5.10 '+name,t=>{
    const node=run(t,phases,mode,false);
    const php=run(t,phases,mode,true);
    assert.deepEqual(node,php);
    if(name==='edit and restart')assert.deepEqual(node.rows,[['repair.reschedule',{ticket:'R1',slot:'下午'},'succeeded']]);
  });
}

scenario('edit and restart',[
  [...start,
    ['时段改成下午','awaiting_confirmation',{card:0,prompt:'时段："下午"',checks:2}],
    ['确认','inactive',{card:0}],
    ['确认办理','confirmed',{card:1}],
    ['确认办理','inactive',{card:1}],
    ['刚才办好了吗','pending',{prompt:'等待处理',checks:2}]],
  [['@other'],['刚才办好了吗','not_found'],['@recover','failed',{raw:'inactive',checks:0}],
    ['@login'],['现在处理到哪了','not_found'],['@owner'],
    ['@recover','succeeded',{effect:1,checks:1,reads:1}],
    ['编号R1办理结果','succeeded'],['办好了吗，没好就再办一次','clarify']],
  [['@recover','succeeded',{checks:0}],['刚才办理成功了吗','succeeded',{checks:0}]]
]);

scenario('interrupted transaction and read-only follow-up',[
  [...start,confirm],
  'interrupt',
  [['刚才那笔办理成功了吗','pending',{checks:0}],['@recover','succeeded',{effect:1,checks:1}],
    ['再帮我查一下维修改期的结果','succeeded',{checks:1}]],
  [['@recover','succeeded',{checks:0}],['编号R1的结果','succeeded',{checks:0}]]
]);

scenario('consultation, negation and preflight',[
  [['维修改期要什么条件','consult'],['不要帮我维修改期','clarify'],['维修改期进度','not_found'],
    ['帮我维修改期','missing_parameters'],['编号：OTHER，时段：上午','not_visible'],
    ['编号改成NONE','not_visible'],['@deny'],['编号改成R1','forbidden',{checks:3,reads:2}],
    ['算了','cancelled'],['刚才办理成功了吗','not_found']]
]);
for(const [message,status,event] of [
  ['取消','cancelled'],['确认吗？','clarify'],['确认','expired','@expire'],['确认','inactive','@other']
]){
  scenario('no consent: '+status,[[...start,...(event?[[event]]:[]),
    [message,status,{card:0}],['确认','inactive',{card:0}],['刚才办好了吗','not_found']]]);
}

for(const [event,raw,reads] of [['@deny','forbidden',1],['@close','blocked',2]]){
  scenario('recheck: '+raw,[
    [...start,confirm,[event],['@execute','failed',{checks:2,reads,raw}]],
    [['@recover','failed',{raw,checks:0}],['刚才办好了吗','failed']]
  ]);
}

for(const [mode,first,final,effect] of [
  ['lost_response','unknown','succeeded',1],['unresolved','unknown','unknown',0],['reject','failed','failed',0]
]){
  scenario(mode,[
    [...room,confirm,['@execute',first,{effect,checks:2}],['刚才办理成功了吗',final,{checks:2}]],
    [['@recover',final,{checks:0}],['编号S2的结果',final],['再帮我查一下编号S2的办理结果',final,{checks:0}],
      ['再帮我看看编号S2的进度',final,{checks:0}],
      ['再帮我查一下编号S2的结果，没成功就重新办理','clarify',{checks:0}]]
  ],mode);
}

scenario('two actions and progress during collection',[[
  ...room,confirm,['@execute','succeeded',{effect:1}],['帮我维修改期','missing_parameters'],
  ['R1','missing_parameters'],['取消场地预约办理成功了吗','succeeded'],
  ['下午','awaiting_confirmation',{prompt:'编号："R1"'}],['确认','confirmed',{card:1}],
  ['现在处理到哪了','clarify'],['刚才办好了吗','pending'],
  ['@execute','succeeded',{effect:1}],['编号S2的结果','succeeded',{prompt:'取消场地预约'}],
  ['维修改期的进度','succeeded',{prompt:'维修改期'}]
]]);
