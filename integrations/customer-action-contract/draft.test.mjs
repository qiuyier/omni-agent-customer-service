import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {registerActions} from '../host-kit/customer-action.mjs';
import {createActionRecognizer} from '../host-kit/action-intent.mjs';
import {createActionDraft} from '../host-kit/action-draft.mjs';

const definitions=[
  {id:'repair.book',title:'预约维修',description:'预约本人设备维修',enabled:true,parameters:[
    {name:'device',type:'string'},{name:'time',type:'string'}
  ]},
  {id:'room.reserve',title:'预订场地',description:'为本人预订场地',enabled:true,parameters:[
    {name:'room',type:'string'},{name:'slot',type:'enum',choices:['上午','下午']},
    {name:'guests',type:'integer'},{name:'projector',type:'boolean',required:false}
  ]}
];
const registry=registerActions(definitions);
const labels={device:'设备',time:'时间'};
const cases=[
  {id:'repair.book',options:{labels},turns:[
    [null,'missing_parameters',{},'device'],
    ['空调','missing_parameters',{device:'空调'},'time'],
    ['改成冰箱','missing_parameters',{device:'冰箱'},'time'],
    ['时间：明天上午','ready',{device:'冰箱',time:'明天上午'}],
    ['改为明天下午','ready',{device:'冰箱',time:'明天下午'}],
    ['确认','clarify',{device:'冰箱',time:'明天下午'}],
    ['设备换成空调','ready',{device:'空调',time:'明天下午'}],
    ['取消办理','cancelled'],['时间改成周五','inactive']
  ]},
  {id:'room.reserve',options:{initial:{room:'A'},labels:{room:'场地',slot:'时段',guests:'人数',projector:'投影'}},turns:[
    ['人数：3，投影：不需要','missing_parameters',{room:'A',guests:3,projector:false},'slot'],
    ['改成5','clarify',{room:'A',guests:3,projector:false},'slot'],
    ['时段：下午，人数：三','clarify',{room:'A',guests:3,projector:false},'slot'],
    ['人数：1，人数：2','clarify',{room:'A',guests:3,projector:false},'slot'],
    ['晚上','clarify',{room:'A',guests:3,projector:false},'slot'],
    ['上午','ready',{room:'A',guests:3,projector:false,slot:'上午'}],
    ['人数改成0，时段换成下午','ready',{room:'A',guests:0,projector:false,slot:'下午'}],
    ['算了','cancelled']
  ]},
  {id:'repair.book',options:{labels},turns:[
    ['取消订单','clarify',{},'device'],['确认','clarify',{},'device'],
    ['uid:123','clarify',{},'device'],['帮我预订场地','clarify',{},'device'],
    ['不办了','cancelled'],['空调','inactive']
  ]}
];

test('collect, correct and cancel drafts with identical Node and PHP decisions',()=>{
  const result=cases.map(({id,options,turns})=>{
    const draft=createActionDraft(registry,id,'session-a',options);
    return turns.map(([text,status,params,next])=>{
      const row=text===null?draft.view('session-a'):draft.reply('session-a',text);
      assert.equal(row.status,status,text);
      if(params){
        assert.deepEqual(row.params,params);
        assert.equal(row.next,next??null);
      }else assert.deepEqual(row,{status});
      return row;
    });
  });
  const path=fileURLToPath(new URL('./draft-test.php',import.meta.url));
  const php=execFileSync('php',[path],{input:JSON.stringify({definitions,cases}),timeout:5000});
  assert.deepEqual(JSON.parse(php),result);
});

test('intent only opens a draft; binding, snapshots and expiry protect it',async()=>{
  const decision=await createActionRecognizer(registry)('帮我预约维修');
  assert.equal(decision.kind,'action');
  let clock=0;
  const draft=createActionDraft(registry,decision.action,'login:conversation',{labels,now:()=>clock});
  assert.equal(draft.view('login:conversation').prompt,'请提供设备。');
  const state=draft.reply('login:conversation','空调');
  assert.equal(state.prompt,'请提供时间。');
  state.params.device='changed';
  assert.deepEqual(draft.reply('other','取消'),{status:'inactive'});
  clock=299999;
  assert.equal(draft.view('login:conversation').params.device,'空调');
  draft.reply('login:conversation','确认');
  clock++;
  assert.deepEqual(draft.reply('login:conversation','明天'),{status:'inactive'});
  assert.throws(()=>createActionDraft(registry,'unknown','scope'));
  assert.throws(()=>createActionDraft(registry,decision.action,'scope',{labels:{time:'设备',device:'设备'}}));
});
