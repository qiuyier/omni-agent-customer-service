import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {serviceQueries} from '../device-repair/service-queries.mjs';
import {registerReads} from '../host-kit/customer-read.mjs';

test('Node and PHP classify the same two original clauses with the same instructions',async()=>{
  const fixture=fileURLToPath(new URL('./pair-stability-fixture.php',import.meta.url));
  const {messages,correct}=JSON.parse(execFileSync('php',[fixture],{input:JSON.stringify('order.refund|order.delivery')}));
  assert.equal(correct,true);
  let sent;
  const registry=serviceQueries({refund:()=>({state:'processing'}),delivery:()=>({state:'pending'})},
    {splitIntents:true,audit:()=>{},complete:m=>{sent=m;return 'order.refund|order.delivery';}});
  const result=await registry.customerRead({customerID:'fixture',checkSession:()=>{},
    content:'订单号 LAB404 退回的款项到哪一步了？订单号 LAB101 物流现在什么情况'});
  assert.equal(result.kind,'answer');
  assert.deepEqual(sent[1],messages[1]);
  assert.equal(sent[0].content.split('候选：')[0],messages[0].content.split('候选：')[0]);
});

test('disabled topics cannot be reinterpreted by a different service',async()=>{
  const calls=[];
  const registry=serviceQueries({shipping:()=>calls.push('shipping')},{complete:()=>calls.push('model')});
  const decision=await registry.customerRead({customerID:'owner',content:'订单号 A101 退款进度'});
  assert.deepEqual(decision,{kind:'pass'});
  assert.deepEqual(calls,[]);
  for(const topic of [[],[''],['valid',null],'bad'])assert.throws(()=>registerReads([{
    id:'test',labels:{clarify:'?',not_found:'-',unavailable:'!'},topic,plan:()=>null,execute:()=>null
  }]),/invalid read topic/);
});

test('PHP order, refund and delivery transitions and lookup boundaries',()=>{
  execFileSync('php',[fileURLToPath(new URL('./multi-business-test.php',import.meta.url))],{timeout:5000});
});

test('a disabled alias does not shadow the enabled topic or cause a conflict',async()=>{
  const entry={enabled:true,topic:['查询'],plan:()=>({selector:'reference',reference:'A1'}),
    labels:{clarify:'?',not_found:'-',unavailable:'!',ready:'ok'},execute:()=>({outcome:'found',state:'ready'})};
  const {customerRead}=registerReads([{...entry,id:'off',enabled:false},{...entry,id:'on'}],{audit:()=>{}});
  assert.deepEqual(await customerRead({content:'查询',customerID:'owner'}),{kind:'answer',text:'ok'});
});

test('corrections select only the active capability and never inherit a withdrawn number',async()=>{
  const cases=JSON.parse(readFileSync(new URL('./correction-cases.json',import.meta.url),'utf8'));
  for(const [content,kind,capability,reference,enabled=true] of cases){
    const calls=[];
    let context;
    const lookup=(id,state)=>(owner,no)=>{calls.push([id,owner,no]);return {state};};
    const registry=serviceQueries({
      shipping:lookup('order.shipping','pending'),delivery:lookup('order.delivery','sent'),
      ...(enabled?{refund:lookup('order.refund','processing')}:{})
    },{audit:()=>{},complete:()=>calls.push('model')});
    const answer=await registry.customerRead({customerID:'owner',content,rememberRead:c=>{context=c;},
      previousExchange:()=>calls.push('history')});
    assert.equal(answer.kind,kind,content);
    assert.deepEqual(context,capability?{capability,reference}:undefined,content);
    assert.deepEqual(calls,reference?[[capability,'owner',reference]]:[],content);
  }
});

test('correction logic uses host topics, not an order-specific dictionary',async()=>{
  const calls=[];
  const entry=(id,word)=>({id,enabled:true,topic:[word],
    labels:{clarify:'?',not_found:'-',unavailable:'!',ready:'ok'},
    plan:({content})=>content===word?{selector:'clarify'}:null,
    followUp:content=>content==='T-12'?{selector:'reference',reference:content}:null,
    execute:({params})=>{calls.push([id,params.reference]);return {outcome:'found',state:'ready'};}
  });
  const {customerRead}=registerReads([entry('room','会议室'),entry('loan','借阅进度')],{audit:()=>{}});
  let context;
  const ask=content=>customerRead({customerID:'owner',content,previousExchange:()=>({readContext:context}),
    rememberRead:value=>{context=value;}});
  assert.equal((await ask('不查会议室了，改查借阅进度')).kind,'clarify');
  assert.deepEqual(context,{capability:'loan',reference:null});
  assert.equal((await ask('T-12')).kind,'answer');
  assert.deepEqual(calls,[['loan','T-12']]);
});

test('split is opt-in and preflights both clauses without model, history or shared references',async()=>{
  const calls=[];
  const record=()=>calls.push('unexpected');
  const lookups={delivery:record,refund:record};
  const options={audit:record,complete:record};
  const pair='订单号 A101 物流状态和订单号 B202 退款进度';
  const ask=(content,checkSession)=>({content,customerID:'owner',checkSession,previousExchange:record,rememberRead:record});
  assert.throws(()=>serviceQueries(lookups,{splitIntents:'false'}));
  assert.equal((await serviceQueries(lookups,options).customerRead(ask(pair,record))).kind,'clarify');
  const {customerRead}=serviceQueries(lookups,{...options,splitIntents:true});
  assert.equal((await customerRead(ask(pair))).kind,'clarify');
  for(const content of [pair+'，订单号 C303 物流状态','订单号 A101 物流状态，退款进度呢？',
      '订单号 A101 物流状态，申请订单号 B202 退款','订单号 A101 发货了吗？订单号 B202 退款进度',
      '订单号 A101，物流和退款都查一下']){
    assert.equal((await customerRead(ask(content,record))).kind,'clarify',content);
  }
  const entries=['甲','乙'].map((word,i)=>({id:'a'+i,enabled:true,topic:[word],latest:true,
    plan:()=>({selector:'latest'}),execute:record,labels:{clarify:'?',not_found:'-',unavailable:'!',ok:'长'.repeat(171)}}));
  assert.equal((await registerReads(entries,{splitIntents:true}).customerRead(ask('甲和乙',record))).kind,'clarify');
  assert.deepEqual(calls,[]);
});

test('separate deadlines and audits; expired identity stops the second lookup',async()=>{
  const content='订单号 A101 物流状态，订单号 B202 退款进度';
  const events=[],reads=[];
  let signal;
  const {customerRead}=serviceQueries({
    delivery:(id,no,opts)=>{reads.push(no);signal=opts.signal;return new Promise(()=>{});},
    refund:(id,no,opts)=>{reads.push(no);return {state:opts.signal.aborted?'bad':'processing'};}
  },{splitIntents:true,readTimeoutMs:30,audit:e=>events.push(e)});
  const ask=checkSession=>customerRead({content,customerID:'owner',checkSession});
  const result=await ask(()=>{});
  assert.equal(signal.aborted,true);
  assert.equal(result.kind,'answer');
  assert.match(result.text,/^物流：暂时无法.*\n退款：退款正在处理中。$/);
  assert.deepEqual(events.map(e=>[e.capability,e.outcome]),[['order.delivery','timeout'],['order.refund','found']]);
  assert.doesNotMatch(JSON.stringify(events),/owner|A101|B202/);
  let checks=0;
  await assert.rejects(ask(()=>{if(++checks===2)throw Error('logout');}),/logout/);
  assert.deepEqual(reads,['A101','B202','A101']);
});

test('model pair: reject malformed, disabled, contradictory or unsafe choices before either read',async()=>{
  const content='订单号 A101 发货安排如何？订单号 B202 的钱退回来了没？';
  for(const [choice,kind] of [
    ['order.shipping|order.refund','answer'],['order.refund|order.shipping','clarify'],
    ['PASS','clarify'],['CLARIFY','clarify'],['order.shipping','unavailable'],
    ['order.shipping|order.shipping','unavailable'],['order.shipping|order.delivery','unavailable'],
    ['order.shipping|order.refund|other','unavailable'],['order.shipping|order.refund B303','unavailable']
  ]){
    const reads=[],events=[],calls=[];
    const lookup=state=>(owner,no)=>{reads.push([owner,no]);return {state};};
    const {customerRead}=serviceQueries({shipping:lookup('pending'),refund:lookup('processing')},{
      splitIntents:true,audit:e=>events.push(e),complete:(m,options)=>{calls.push([m,options.timeoutMs]);return choice;}
    });
    const result=await customerRead({content,customerID:'private-owner',checkSession:()=>{},
      previousExchange:()=>assert.fail(),rememberRead:()=>assert.fail()});
    assert.equal(result.kind,kind,choice);
    assert.equal(calls.length,1);
    assert.equal(calls[0][1],5000);
    assert.deepEqual(JSON.parse(calls[0][0][1].content),['订单号 A101 发货安排如何','订单号 B202 的钱退回来了没']);
    assert.doesNotMatch(JSON.stringify(calls),/private-owner|order\.delivery/);
    assert.doesNotMatch(JSON.stringify(events),/private-owner|A101|B202|B303/);
    assert.deepEqual(reads,kind==='answer'?[['private-owner','A101'],['private-owner','B202']]:[]);
  }
});

test('pair extractor cannot substitute the other clause reference',async()=>{
  const reads=[];
  const defs=['first','second'].map(id=>({id,enabled:true,topic:[id],plan:()=>null,
    intent:{description:id,extract:()=>({selector:'reference',reference:'A101'})},
    labels:{not_found:'-',clarify:'?',unavailable:'!'},execute:()=>reads.push(id)}));
  const registry=registerReads(defs,{splitIntents:true,complete:()=> 'first|second',audit:()=>{}});
  const result=await registry.customerRead({customerID:'owner',checkSession:()=>{},content:'first A101 如何了？second B202 现在呢？'});
  assert.equal(result.kind,'clarify');
  assert.deepEqual(reads,[]);
});

test('numeric pair IDs are local to enabled candidates and strictly parsed',async()=>{
  const content='订单号 A101 的钱退回来了没？订单号 B202 物流现在什么情况';
  const reads=[],calls=[];
  const lookup=state=>(owner,no)=>{reads.push(no);return {state};};
  const services={refund:lookup('processing'),delivery:lookup('sent')};
  let choice='1,2';
  const options={splitIntents:true,numericPairs:true,audit:()=>{},complete:m=>{calls.push(m);return choice;}};
  const ask=async (text=content,enabled=services)=>serviceQueries(enabled,options).customerRead({
    customerID:'fixture',content:text,checkSession:()=>{},previousExchange:()=>null});
  assert.throws(()=>serviceQueries(services,{...options,numericPairs:'false'}));
  assert.equal((await ask()).kind,'answer');
  assert.deepEqual(reads,['A101','B202']);
  const prompt=calls[0][0].content;
  assert.doesNotMatch(prompt,/order\./);
  assert.deepEqual(JSON.parse(prompt.split('候选：')[1]).map(c=>c.id),[1,2]);
  reads.length=0;
  for(choice of ['0,2','01,2','1,2,3','1,1','1,3','1|2','1, 2','1,2 notes','1,2.0','order.refund|order.delivery']){
    assert.equal((await ask()).kind,'unavailable',choice);
  }
  for(choice of ['2,1','CLARIFY','PASS'])assert.equal((await ask()).kind,'clarify');
  choice='1,2';
  const before=calls.length;
  for(const text of ['订单号 A101 发货了吗？订单号 B202 物流状态','取消订单号 A101，订单号 B202 物流状态',
    '同事的订单号 A101 退款进度，订单号 B202 物流状态'])assert.equal((await ask(text)).kind,'clarify');
  assert.equal(calls.length,before);
  assert.deepEqual(reads,[]);
  choice='2,3';
  assert.equal((await ask(content,{...services,shipping:lookup('pending')})).kind,'answer');
  assert.deepEqual(reads,['A101','B202']);
});

test('numeric delivery and refund reject every conflicting pair before reads',async()=>{
  const calls=[];
  const lookup=()=>calls.push('read');
  for(const first of [1,2,3,4])for(const second of [1,2,3,4]){
    if(first===3&&second===2)continue;
    const {customerRead}=serviceQueries({shipping:lookup,refund:lookup,delivery:lookup,repair:lookup},
      {splitIntents:true,numericPairs:true,audit:()=>{},complete:()=>first+','+second});
    for(const content of ['订单号 C303 东西到派送环节了吗？订单号 B202 钱退回来了没？',
      '订单号 C303 怎么样了？订单号 B202 钱退回来了没？']){
      const result=await customerRead({content,customerID:'owner',checkSession:()=>{}});
      assert.notEqual(result.kind,'answer');
    }
  }
  assert.deepEqual(calls,[]);
});

test('only unresolved text goes to classification, even with a local-only capability',async()=>{
  for(const options of [{},{numericPairs:true},{parallelIntents:true}]){
    for(const reverse of [false,true]){
      const inputs=[],reads=[];
      const lookup=state=>(owner,no)=>{reads.push(no);return {state};};
      const {customerRead}=serviceQueries({shipping:lookup('pending'),refund:lookup('processing')},{
        ...options,splitIntents:true,audit:()=>{},complete:m=>{inputs.push(m);return 'order.refund';}
      });
      const parts=['订单号 A101 发货了吗','订单号 B202 的钱退回来了没'];
      if(reverse)parts.reverse();
      const result=await customerRead({content:parts.join('？'),customerID:'private-owner',checkSession:()=>{}});
      assert.equal(result.kind,'answer');
      assert.deepEqual(reads,reverse?['B202','A101']:['A101','B202']);
      assert.equal(inputs.length,1);
      assert.equal(inputs[0][1].content,'订单号 B202 的钱退回来了没');
      assert.doesNotMatch(JSON.stringify(inputs),/A101|order\.shipping|private-owner/);
    }
  }
});

test('local plan needs no intent metadata and waits for successful fallback and reauthentication',async()=>{
  const calls=[];
  const base={enabled:true,labels:{ok:'ok',not_found:'-',unavailable:'!',clarify:'?'},
    execute:({params})=>{calls.push(params.reference);return {outcome:'found',state:'ok'};}};
  const definitions=[{...base,id:'local',topic:['预约'],plan:()=>({selector:'reference',reference:'A1'})},
    {...base,id:'remote',topic:['维修'],plan:()=>null,
      intent:{description:'维修进度',extract:()=>({selector:'reference',reference:'B2'})}}];
  const ask=async (choice,checkSession=()=>{})=>registerReads(definitions,{
    splitIntents:true,complete:()=>choice,audit:()=>{}
  }).customerRead({customerID:'owner',content:'预约 A1？维修 B2 怎样了',checkSession});
  for(const choice of ['local','remote|local','PASS','CLARIFY',null])assert.notEqual((await ask(choice)).kind,'answer');
  let n=0;
  await assert.rejects(ask('remote',()=>{if(++n===2)throw Error('logout');}),/logout/);
  assert.deepEqual(calls,[]);
  assert.equal((await ask('remote')).kind,'answer');
  assert.deepEqual(calls,['A1','B2']);
});

test('default pair enforces both host aliases before any read, including reversed and unrelated IDs',async()=>{
  const ids=['order.shipping','order.refund','order.delivery','repair.progress'];
  const reads=[],calls=[];
  const lookup=state=>(owner,no)=>{reads.push([state,no]);return {state};};
  let choice;
  const {customerRead}=serviceQueries({shipping:lookup('pending'),refund:lookup('processing'),
    delivery:lookup('sent'),repair:lookup('ready')},{splitIntents:true,audit:()=>{},
    complete:()=>{calls.push(choice);return choice;}});
  const ask=content=>customerRead({content,customerID:'fixture',checkSession:()=>{}});
  for(const a of ids)for(const b of ids){
    choice=a+'|'+b;
    const result=await ask('我送去检修的 R-404 可以领了没？还有订单号 A101 仓库把货交给承运方了吗？');
    if(choice==='repair.progress|order.shipping'){
      assert.equal(result.kind,'answer');
      assert.deepEqual(reads.splice(0),[['ready','R-404'],['pending','A101']]);
    }else{
      assert.notEqual(result.kind,'answer');
      assert.deepEqual(reads,[]);
    }
  }
  for(const text of ['编号 R-404 如何？订单号 A101 发货了吗','检修和派送 R-404？订单号 A101 发货了吗']){
    assert.equal((await ask(text)).kind,'clarify');
  }
  assert.equal(calls.length,16);
});

test('fallback records only a fixed rejection category, never salvages an ID from text',async()=>{
  const reads=[],events=[];
  for(const [choice,reason] of [[null,'non_text'],['','empty'],['private.id','unknown_id'],
    ['order.refund|private','multiple_values'],['"order.refund"','extra_text'],['秘密！','invalid_format']]){
    const {customerRead}=serviceQueries({shipping:()=>reads.push(1),refund:()=>reads.push(2)},
      {splitIntents:true,audit:e=>events.push(e),complete:()=>choice});
    const reply=await customerRead({content:'订单号 A101 发货了吗？订单号 B202 钱退回来了没？',
      customerID:'private',checkSession:()=>{}});
    assert.equal(reply.kind,'unavailable');
    assert.equal(events.at(-1).selection_failure,reason);
    assert.equal(events.at(-1).clause,2);
  }
  assert.deepEqual(reads,[]);
  assert.doesNotMatch(JSON.stringify(events),/秘密|private|A101|B202|order.refund/);
});
