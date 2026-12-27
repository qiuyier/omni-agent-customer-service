import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {registerActions} from '../host-kit/customer-action.mjs';
import {registerReads} from '../host-kit/customer-read.mjs';

const repair={id:'repair.book',title:'预约维修',description:'为本人设备预约送修时间。',enabled:true};
const room={id:'room.reserve',title:'预订场地',description:'提交场地预订申请。'};
const cancel={id:'order.cancel',title:'取消订单',description:'申请取消本人未发货的订单。',enabled:false};
const definitions=[repair,room,cancel];
const expected=definitions.map(d=>({kind:'action',enabled:false,...d}));

test('action catalog is host-local, disabled by default and detached from inputs and outputs',()=>{
  const input=structuredClone(definitions);
  const a=registerActions(input);
  const b=registerActions([{...repair,enabled:false},{...room,enabled:true}]);
  input[0].enabled=false;
  input[1].title='changed';
  a.list().pop();
  assert.throws(()=>{a.findEnabled(repair.id).title='changed';},TypeError);
  assert.deepEqual(a.list(),expected);
  assert.deepEqual(a.findEnabled(repair.id),expected[0]);
  for(const id of [room.id,cancel.id,'unknown','Repair.book','repair.book ',null,{}]){
    assert.equal(a.findEnabled(id),null);
  }
  assert.equal(b.findEnabled(repair.id),null);
  assert.equal(b.findEnabled(room.id).enabled,true);
  assert.deepEqual(registerActions([]).list(),[]);
});

test('actions cannot bind handlers or be passed to the read dispatcher',()=>{
  let called=false;
  const execute=()=>{called=true;};
  for(const extra of [{execute},{read:execute},{plan:execute},{get title(){called=true;return 'x';}}]){
    const entry=Object.defineProperties({...repair},Object.getOwnPropertyDescriptors(extra));
    assert.throws(()=>registerActions([entry]),TypeError);
  }
  assert.equal(called,false);
  assert.throws(()=>registerReads(registerActions(definitions).list()),TypeError);
  assert.throws(()=>registerActions([Object.create(repair)]),TypeError);
  assert.throws(()=>registerActions([{...repair,enabled:undefined}]),TypeError);
  assert.throws(()=>registerActions([{...repair,title:'\ud800'}]),TypeError);
  assert.throws(()=>registerActions({}),TypeError);
});

test('Node and PHP enforce identical registration and metadata rules',()=>{
  const boundary={...repair,id:'a'.repeat(64),title:'房'.repeat(42)+'ab',description:'x'.repeat(512)};
  const invalid=[
    [null],[{}],[repair,{...repair,enabled:false}],[room,room],
    ...['','1bad','Bad','a b','a/b','a\n','a'.repeat(65),false].map(id=>[{...repair,id}]),
    ...['false',1,0,null].map(enabled=>[{...repair,enabled}]),
    ...['','　','a\nb',null,boundary.title+'x'].map(title=>[{...repair,title}]),
    ...['',' ',false,boundary.description+'x'].map(description=>[{...repair,description}]),
    ...[{url:'https://example.invalid'},{execute:'run'},{confirm:false},{kind:'read'},{enable:true}]
      .map(extra=>[{...repair,...extra}])
  ];
  const good=[[],definitions,[boundary]];
  for(const entries of invalid)assert.throws(()=>registerActions(entries),TypeError);
  const fixture=fileURLToPath(new URL('./registry-test.php',import.meta.url));
  const php=JSON.parse(execFileSync('php',[fixture,'--shared'],{input:JSON.stringify({good,invalid}),timeout:5000}));
  assert.deepEqual(php,good.map(entries=>registerActions(entries).list()));
});
