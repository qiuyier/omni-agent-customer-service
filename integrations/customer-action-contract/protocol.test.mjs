import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {registerActions} from '../host-kit/customer-action.mjs';

const action='room.reserve';
const parameters=[
  {name:'room',type:'string'},
  {name:'slot',type:'enum',choices:['am','pm']},
  {name:'guests',type:'integer'},
  {name:'projector',type:'boolean',required:false}
];
const definition={id:action,title:'预订场地',description:'为本人预订场地',enabled:true,parameters};
const input={room:'R-101',slot:'am',guests:0,projector:false};
const prepare=(params,out,missing=[])=>['prepare',params,{action,status:missing.length?'missing_parameters':'ready',params:out,missing}];
const results=[
  {action,status:'awaiting_confirmation'},
  {action,status:'pending',reference:'P-123'},
  {action,status:'succeeded',reference:'R-234'},
  {action,status:'failed',code:'slot_unavailable'},
  {action,status:'unknown'}
];
const cases=[
  prepare({},{},['room','slot','guests']),
  prepare({guests:0},{guests:0},['room','slot']),
  prepare(input,input),
  prepare({room:'R-101',slot:'am',guests:2},{room:'R-101',slot:'am',guests:2}),
  ...[{room:' '},{slot:'AM'},{guests:'2'},{guests:1.5},{guests:2**53},{projector:0},
    {projector:null},{confirmed:true},{uid:'other'},{room:'房'.repeat(171)}].map(x=>['prepare',x,null]),
  ...results.map(x=>['validateResult',x,x]),
  ...[{action,status:'ready'},{action,status:'succeeded'},{...results[1],reference:''},
    {...results[2],action:'repair.book'},{...results[2],code:'ok'},{...results[3],code:'raw error'},
    {...results[4],retry:true},{...results[0],confirmed:true}].map(x=>['validateResult',x,null])
];
const badSchemas=[
  null,{x:parameters[0]},[null],[parameters[0],parameters[0]],
  ...[{type:'float'},{required:1},{name:'uid'},{name:'__proto__'},{choices:['x']},
    {type:'enum'},{type:'enum',choices:[]},{type:'enum',choices:['a','a']},
    {type:'enum',choices:['a',false]}].map(x=>[{...parameters[0],...x}])
];

test('shared action inputs and results are strict and identical in both runtimes',()=>{
  for(const parameters of badSchemas)assert.throws(()=>registerActions([{...definition,parameters}]),TypeError);
  const registry=registerActions([definition]);
  for(const [method,value,expected] of cases){
    const run=()=>registry[method](action,value);
    if(expected===null)assert.throws(run,TypeError);
    else assert.deepEqual(run(),expected);
  }
  const file=fileURLToPath(new URL('./protocol-test.php',import.meta.url));
  const output=execFileSync('php',[file],{input:JSON.stringify({definition,cases,badSchemas}),timeout:5000});
  assert.deepEqual(JSON.parse(output),cases.map(c=>c[2]));
});

test('only enabled actions accept data and the schema cannot be changed after registration',()=>{
  const copy=structuredClone(definition);
  const registry=registerActions([copy,{...copy,id:'disabled',enabled:false}]);
  copy.parameters[1].choices.push('night');
  assert.throws(()=>registry.list()[0].parameters[1].choices.push('night'),TypeError);
  assert.throws(()=>registry.prepare(action,{slot:'night'}),TypeError);
  for(const id of ['unknown','disabled']){
    assert.throws(()=>registry.prepare(id,input),TypeError);
    assert.throws(()=>registry.validateResult(id,{action:id,status:'unknown'}),TypeError);
  }
  const legacy=registerActions([{id:'repair.book',title:'预约维修',description:'申请预约',enabled:true}]);
  assert.equal(legacy.prepare('repair.book',{}).status,'ready');
  assert.throws(()=>legacy.prepare('repair.book',input),TypeError);
});
