import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {serviceQueries} from './service-queries.mjs';
import {DatabaseSync} from 'node:sqlite';
import {createFixture} from '../fresh-onboarding/fixture.mjs';
import {repairProgress,sqliteRepairRead} from './customer-read.mjs';

async function openLab(t,customerRead){
  const lab=await createFixture({customerRead});
  t.after(()=>lab.close());await lab.attach();
  async function call(path,{body,cookie,token,status=200}={}){
    const r=await fetch(lab.origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:lab.origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
    assert.equal(r.status,status,path);return {data:r.status===204?null:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};
  }
  async function customer(account){
    const {cookie}=await call('/auth/customer/login',{body:{account,password:lab.accounts.find(a=>a.handle===account).passphrase}});
    const {data}=await call('/host/chat-session',{body:{},cookie});
    return {cookie,token:data.access_token,id:data.user.id,conversation:data.conversation_id};
  }
  const a=await customer('lin'),b=await customer('zhou');
  const staff=()=>call('/auth/staff/login',{body:{account:'staff',password:lab.accounts.find(x=>x.handle==='staff').passphrase}});
  return {call,a,b,customer,staff};
}

async function interruptionLab(t){
  const reads=[],models=[];
  const {customerRead}=serviceQueries({
    refund:(owner,no)=>{reads.push([owner,no]);return {state:'processing'};}
  },{audit:()=>{},complete:messages=>{models.push(messages[1].content);return 'PASS';}});
  const lab=await openLab(t,customerRead);
  let n=0;
  async function send(user,content,reference){
    const {data}=await lab.call('/chat/v1/messages',{...user,body:{event_id:'break-'+(++n),content}});
    assert.deepEqual(reads.splice(0),reference?[[user.id,reference]]:[],content);
    return data;
  }
  async function resume(user){
    const sent=await send(user,'刚才那个退款呢？');
    const history=(await lab.call('/chat/v1/messages',user)).data.messages;
    assert.match(history.find(m=>m.id===sent.reply_message_id)?.content,/请提供要查询退款进度的订单号/);
    await send(user,'B202','B202');
  }
  return {...lab,models,send,resume};
}

test('topic changes and same-account re-login both invalidate the previous lookup',async t=>{
  const {a,b,customer,send,call,resume,models}=await interruptionLab(t);
  await send(a,'订单号 A101 退款进度','A101');
  await send(a,'周六门店营业吗？');
  await resume(a);
  assert.deepEqual(models,['周六门店营业吗？']);

  await send(b,'订单号 C303 退款进度','C303');
  await call('/auth/customer/logout',{cookie:b.cookie,body:{},status:204});
  const next=await customer('zhou');
  assert.equal(next.id,b.id);
  assert.equal(next.conversation,b.conversation);
  assert.ok(next.token!==b.token);
  await call('/chat/v1/messages',{cookie:next.cookie,token:b.token,status:401});
  await resume(next);
  assert.deepEqual(models,['周六门店营业吗？']);
});

test('a verified reference expires at five minutes even while chat is still valid',async t=>{
  // Freeze only this test process. The Go gateway mints its token later in real time.
  let clock=Date.now()-1000;
  t.mock.method(Date,'now',()=>clock);
  const {a,b,send,resume,models}=await interruptionLab(t);
  await send(a,'订单号 A101 退款进度','A101');
  await send(b,'订单号 C303 退款进度','C303');
  clock+=299999;
  await send(a,'刚才那个退款呢？','A101');
  clock++;
  await resume(b);
  assert.deepEqual(models,[]);
});

test('waiting, human service and a new consultation cannot reuse a bot lookup',async t=>{
  const {a,send,call,staff,resume,models}=await interruptionLab(t);
  await send(a,'订单号 A101 退款进度','A101');
  const {data:waiting}=await call('/chat/v1/handoff',{...a,body:{}});
  assert.equal(waiting.status,'waiting_human');
  assert.ok(!(await send(a,'再查一下')).reply_message_id);
  const {cookie}=await staff();
  const action=async(action,extra={})=>(await call('/desk/action',{cookie,body:{
    action,expected_agent_id:'staff-1',conversation_id:a.conversation,...extra
  }})).data;
  const queued=await action('history');
  assert.equal((await action('claim',{revision:queued.revision})).status,'human_active');
  assert.ok(!(await send(a,'刚才那个退款呢？')).reply_message_id);
  await action('reply',{event_id:'staff-answer',content:'已为您核实。'});
  await action('close',{revision:(await action('history')).revision});
  await call('/chat/v1/consultations',{...a,body:{}});
  const {data:next}=await call('/host/chat-session',{cookie:a.cookie,body:{}});
  assert.notEqual(next.conversation_id,a.conversation);
  await call('/chat/v1/messages',{...a,status:401});
  await resume({...a,token:next.access_token});
  assert.deepEqual(models,[]);
});

test('two native customer logins query only their own SQLite repair records through the real gateway',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec('CREATE TABLE repairs(customer TEXT, ticket TEXT, state TEXT, PRIMARY KEY(customer,ticket))');
  const read=sqliteRepairRead(db);
  let reads=0;
  const {call,a,b}=await openLab(t,repairProgress({lookup:(id,ticket)=>{reads++;return read(id,ticket);}}));
  const seed=db.prepare('INSERT INTO repairs VALUES(?,?,?)');seed.run(a.id,'R-123','repairing');seed.run(b.id,'R-456','inspecting');
  let n=0;
  async function ask(customer,content,event='evt-'+(++n)){
    const {data}=await call('/chat/v1/messages',{...customer,body:{event_id:event,content}});
    const history=await call('/chat/v1/messages',customer);
    return history.data.messages.find(m=>m.id===data.reply_message_id)?.content;
  }
  assert.match(await ask(a,'我送修的设备修好了吗？'),/请提供维修单号/);
  await ask(b,'R-123');assert.equal(reads,0);
  assert.equal(await ask(a,'R-123','repair-follow'),'这笔维修单正在维修。');
  db.prepare('UPDATE repairs SET state=? WHERE customer=? AND ticket=?').run('ready',a.id,'R-123');
  assert.equal(await ask(a,'R-123','repair-follow'),'这笔维修单正在维修。');
  assert.equal(await ask(a,'维修单号 R-123 修好了吗？'),'这笔维修单已修好，可以领取。');
  assert.equal(await ask(b,'维修单号 R-456 修好了吗？','direct'),'这笔维修单正在检测。');
  const afterDirect=reads;
  await call('/chat/v1/messages',{...b,body:{event_id:'direct',content:'维修单号 R-456 修好了吗？'}});
  await call('/chat/v1/messages',{...b,status:409,body:{event_id:'direct',content:'维修单号 R-123 修好了吗？'}});
  assert.equal(reads,afterDirect);
  assert.equal(await ask(b,'维修单号 R-123 修好了吗？'),'没有找到你可查看的维修单。');
  assert.equal(await ask(b,'维修单号 R-999 修好了吗？'),'没有找到你可查看的维修单。');
  const before=reads;await ask(a,'维修一般要多久？');assert.equal(reads,before);
  await call('/chat/v1/handoff',{...b,body:{}});
  await call('/chat/v1/messages',{...b,body:{event_id:'human',content:'维修单号 R-456 修好了吗？'}});
  assert.equal(reads,before);
  db.exec('DROP TABLE repairs');assert.equal(await ask(a,'维修单 R-123 进度'),'暂时查不到维修进度，请稍后再试。');
});

test('model clarification continues only for the last verified turn of the same login',async t=>{
  const queries=[],prompts=[];
  const {call,a,b}=await openLab(t,repairProgress({
    complete:async messages=>{
      prompts.push(messages[1].content);
      return prompts.length===1?'repair.progress':'PASS';
    },
    lookup:(id,ticket)=>{
      queries.push([id,ticket]);
      return {state:queries.length===1?'repairing':'ready'};
    }
  }));
  let n=0;
  async function send(customer,content,event_id='multi-'+(++n)){
    const {data}=await call('/chat/v1/messages',{...customer,body:{event_id,content}});
    return data.reply_message_id;
  }
  const initial='我送去修的平板可以拿回去了吗？';
  await send(a,initial);
  await send(b,'R-123');
  assert.deepEqual(queries,[]);
  const first=await send(a,'是 R-123','original');
  const updated=await send(a,'再查一下');
  await send(a,'那另一笔呢？');
  assert.equal(queries.length,2);
  await send(a,'那 R-456 呢？');
  const {data}=await call('/chat/v1/messages',a);
  const text=id=>data.messages.find(m=>m.id===id)?.content;
  assert.match(text(first),/正在维修/);
  assert.match(text(updated),/已修好/);
  assert.deepEqual(queries,[[a.id,'R-123'],[a.id,'R-123'],[a.id,'R-456']]);
  await send(b,'维修单号 R-999 修好了吗？');
  await send(b,'周末营业吗？');
  await send(b,'现在呢？');
  assert.deepEqual(prompts,[initial,'周末营业吗？']);
  assert.deepEqual(queries.slice(3),[[b.id,'R-999']]);
});

test('one signed conversation switches among four services without carrying an old reference',async t=>{
  const reads=[],models=[];
  const lookup=(id,state)=>(owner,number)=>{reads.push([owner,id,number]);return {state};};
  const registry=serviceQueries({
    shipping:lookup('shipping','pending'),refund:lookup('refund','processing'),
    delivery:lookup('delivery','sent'),repair:lookup('repair','ready')
  },{audit:()=>{},complete:m=>{models.push(m);return 'order.shipping';}});
  const {call,a,b}=await openLab(t,registry.customerRead);
  let n=0;
  async function send(user,content){
    await call('/chat/v1/messages',{...user,body:{event_id:'mix-'+(++n),content}});
  }
  await send(a,'订单号 A101 发货了吗？');
  await send(a,'那退款呢？');
  assert.equal(reads.length,1);
  await send(a,'订单号 B202');
  await send(a,'订单号 C303 物流到哪了？');
  await send(a,'那维修呢？');
  assert.equal(reads.length,3);
  await send(a,'R-404');
  const history=(await call('/chat/v1/messages',a)).data.messages.filter(m=>m.role==='bot');
  assert.deepEqual(history.map(m=>m.content),['这笔订单尚未发货。','请提供要查询退款进度的订单号。',
    '退款正在处理中。','已发出，暂不提供实时轨迹。','你想查哪一笔维修？请提供维修单号，例如 R-123。','这笔维修单已修好，可以领取。']);
  await send(b,'再查一下');
  await send(b,'订单号 A101 发货了吗，退款进度呢？');
  assert.equal(models.length,0);
  await send(b,'订单号 A101 的退款现在办到哪一步了？');
  assert.equal(models.length,1);
  assert.match(models[0][0].content,/order\.refund/);
  assert.doesNotMatch(models[0][0].content,/order\.shipping|repair\.progress/);
  assert.deepEqual(reads,[[a.id,'shipping','A101'],[a.id,'refund','B202'],[a.id,'delivery','C303'],[a.id,'repair','R-404']]);
});

test('correction clears previous context and binds the next turn to the revised service',async t=>{
  const reads=[];
  const {customerRead}=serviceQueries({
    delivery:(owner,no)=>{reads.push(['delivery',owner,no]);return {state:'sent'};},
    refund:(owner,no)=>{reads.push(['refund',owner,no]);return {state:'processing'};}
  },{audit:()=>{},complete:()=>reads.push('model')});
  const {a,call}=await openLab(t,customerRead);
  const turns=['订单号 A101 物流状态','改查退款','订单号 B202','物流和退款我都想查','再查一下'];
  for(const [i,content] of turns.entries()){
    await call('/chat/v1/messages',{...a,body:{event_id:'correction-'+i,content}});
  }
  const {data}=await call('/chat/v1/messages',a);
  const replies=data.messages.filter(m=>m.role==='bot').map(m=>m.content);
  assert.match(replies[1],/退款.*订单号/);
  assert.match(replies[2],/退款正在处理中/);
  assert.match(replies[3],/一次只/);
  assert.deepEqual(reads,[['delivery',a.id,'A101'],['refund',a.id,'B202']]);
});

test('two services share one signed reply, never a customer or replayed lookup',async t=>{
  const reads=[];
  const lookup=state=>(owner,no)=>{reads.push([owner,no]);return owner===a.id?{state}:null;};
  const {customerRead}=serviceQueries({refund:lookup('processing'),repair:lookup('ready')},
    {splitIntents:true,audit:()=>{},complete:()=>reads.push('model')});
  const {call,a,b}=await openLab(t,customerRead);
  const body={event_id:'pair-1',content:'订单号 A101 退款进度？另外维修单号 R-404 修好了吗？'};
  for(const user of [a,a,b])await call('/chat/v1/messages',{...user,body});
  const replies=async user=>(await call('/chat/v1/messages',user)).data.messages.filter(m=>m.role==='bot').map(m=>m.content);
  assert.deepEqual(await replies(a),['退款：退款正在处理中。\n维修进度：这笔维修单已修好，可以领取。']);
  assert.deepEqual(await replies(b),['退款：没有找到你可查看的订单记录。\n维修进度：没有找到你可查看的维修单。']);
  await call('/chat/v1/messages',{...a,body:{event_id:'pair-2',content:'再查一下'}});
  assert.deepEqual(reads,[[a.id,'A101'],[a.id,'R-404'],[b.id,'A101'],[b.id,'R-404']]);
});

test('verified follow-ups keep only the requested record and never borrow another login',async t=>{
  const reads=[],models=[];
  const lookup=(id,state)=>(owner,no)=>{reads.push([owner,id,no]);return {state};};
  const {customerRead}=serviceQueries({
    refund:lookup('order.refund','processing'),delivery:lookup('order.delivery','sent'),repair:lookup('repair','ready')
  },{audit:()=>{},complete:m=>{models.push(m);return 'order.refund';}});
  const {call,a,b}=await openLab(t,customerRead);
  let n=0;
  async function send(user,content){
    await call('/chat/v1/messages',{...user,body:{event_id:'turn-'+(++n),content}});
  }
  await send(a,'订单号 A101 退款进度');
  await send(b,'刚才那个退款呢？');
  await send(a,'刚才那个退款呢？');
  await send(a,'不是这笔，是另外一个');
  await send(a,'再查一下');
  assert.deepEqual(reads.splice(0),[[a.id,'order.refund','A101'],[a.id,'order.refund','A101']]);
  await send(b,'维修单 R-123 进度');
  await send(b,'刚才那台呢？');
  await send(b,'不是这台，是另外一台');
  await send(b,'再查一下');
  assert.deepEqual(reads,[[b.id,'repair','R-123'],[b.id,'repair','R-123']]);
  assert.equal(models.length,0);
});

test('continuation contract verifies each capability, reference and lookup',async()=>{
  const reads=[],models=[];
  const lookup=(id,state)=>(owner,no)=>{reads.push([owner,id,no]);return {state};};
  const {customerRead}=serviceQueries({
    refund:lookup('order.refund','processing'),delivery:lookup('order.delivery','sent')
  },{audit:()=>{},complete:m=>{models.push(m);return 'order.refund';}});
  let context=null;
  const cases=JSON.parse(readFileSync(new URL('../customer-read-contract/continuation-cases.json',import.meta.url),'utf8'));
  for(const [text,kind,id,ref] of cases){
    const previous=context;
    context=null;
    const result=await customerRead({customerID:'owner',content:text,previousExchange:()=>({readContext:previous}),
      rememberRead:value=>{context=value;}});
    assert.equal(result.kind,kind,text);
    assert.deepEqual(context,{capability:id,reference:ref},text);
    assert.deepEqual(reads.splice(0),ref?[['owner',id,ref]]:[],text);
    assert.equal(models.length,0,text);
  }
});
