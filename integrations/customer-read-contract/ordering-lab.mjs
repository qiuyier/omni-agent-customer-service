// Manual acceptance: node --test integrations/customer-read-contract/ordering-lab.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createFixture} from '../fresh-onboarding/fixture.mjs';
import {serviceQueries} from '../device-repair/service-queries.mjs';

const first='订单号 A101 退款进度',second='订单号 B202 退款进度';
const repeat='刚才那个退款呢？',prompt='请提供要查询退款进度的订单号。';
const labels={A101:'退款正在处理中。',B202:'订单显示已退款。',C303:'订单未显示正在退款或已退款。'};
const cases=[
  {name:'serial control',serial:true,text:second,expected:'B202'},
  {name:'explicit replacement',text:second,expected:'B202'},
  {name:'first-turn correction',text:'不是这笔，是 B202',expected:'B202'},
  {name:'correction with prior context',seed:true,text:'不是这笔，是 B202',expected:'B202'},
  {name:'withdrawal with prior context',seed:true,text:'不是这笔，是另外一个',expected:null},
  {name:'other customer',other:true,text:second,expected:'A101'}
];

for(const scenario of cases)test(scenario.name,{timeout:20000},async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE refunds(owner TEXT, ref TEXT, state TEXT, PRIMARY KEY(owner,ref))');
  const get=db.prepare('SELECT state FROM refunds WHERE owner=? AND ref=?');
  const reads=[],completed=[];
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const {customerRead}=serviceQueries({refund:async(owner,ref)=>{
    reads.push([owner,ref]);
    const row=get.get(owner,ref);
    if(ref==='A101'&&!scenario.serial){
      started.resolve();
      await release.promise;
    }
    return row;
  }},{audit:()=>{},readTimeoutMs:5000});
  const lab=await createFixture({customerRead});
  t.after(()=>lab.close());
  await lab.attach();
  async function call(path,user={},body){
    const headers={Origin:lab.origin,'Content-Type':'application/json'};
    if(user.cookie)headers.Cookie=user.cookie;
    if(user.token)headers.Authorization='Bearer '+user.token;
    const response=await fetch(lab.origin+path,{headers,method:body?'POST':'GET',body:JSON.stringify(body)});
    assert.equal(response.status,200,path);
    return {data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  async function login(account){
    const password=lab.accounts.find(a=>a.handle===account).passphrase;
    const {cookie}=await call('/auth/customer/login',{},{account,password});
    const {data}=await call('/host/chat-session',{cookie},{});
    return {cookie,token:data.access_token,id:data.user.id};
  }
  const a=await login('lin'),b=scenario.other?await login('zhou'):a;
  const insert=db.prepare('INSERT INTO refunds VALUES (?,?,?)');
  insert.run(a.id,'A101','processing');
  insert.run(b.id,'B202','refunded');
  insert.run(a.id,'C303','none');
  const path='/chat/v1/messages';
  async function send(user,event_id,content){
    const {data}=await call(path,user,{event_id,content});
    completed.push(event_id);
    return {user,content,...data};
  }
  const history=async user=>(await call(path,user)).data.messages;
  async function reply(sent){
    const messages=await history(sent.user);
    const question=messages.find(m=>m.id===sent.message_id);
    const answer=messages.find(m=>m.id===sent.reply_message_id);
    assert.equal(question?.content,sent.content);
    assert.equal(answer?.role,'bot');
    assert.equal(answer.reply_to_message_id,question.id);
    return answer.content;
  }
  if(scenario.seed){
    assert.equal(await reply(await send(a,'seed','订单号 C303 退款进度')),labels.C303);
    assert.deepEqual(reads.splice(0),[[a.id,'C303']]);
  }
  const slow=send(a,'first',first);
  let fast;
  if(scenario.serial){
    await slow;
    fast=send(b,'second',scenario.text);
  }else{
    await Promise.race([started.promise,slow.then(()=>assert.fail('first lookup did not block'))]);
    fast=send(b,'second',scenario.text);
    // Bound the gate so a serializing host can still finish both requests.
    let timer;
    try{
      await Promise.race([fast,new Promise(resolve=>{timer=setTimeout(resolve,scenario.other?2000:250);})]);
      assert.equal(completed.includes('second'),!!scenario.other,'completion while first lookup is blocked');
    }
    finally{clearTimeout(timer);release.resolve();}
  }
  const [one,two]=await Promise.all([slow,fast]);
  assert.equal(await reply(one),labels.A101);
  const secondReply=await reply(two);
  const expected=scenario.expected;
  assert.equal(secondReply,expected?labels.B202:prompt);
  const initial=reads.splice(0);
  assert.deepEqual(initial,expected?[[a.id,'A101'],[b.id,'B202']]:[[a.id,'A101']]);
  const saved=(await history(a)).filter(m=>m.role==='customer').map(m=>m.content);
  const follow=await reply(await send(a,'follow',repeat));
  t.diagnostic(JSON.stringify({completed,saved,linked:true,secondReply,initial:initial.map(r=>r[1]),follow,refs:reads.map(r=>r[1])}));
  assert.deepEqual(reads.splice(0),expected?[[a.id,expected]]:[],'follow-up lookup');
  assert.equal(follow,labels[expected]??prompt);
  assert.deepEqual(saved,scenario.other?[first]:[...(scenario.seed?['订单号 C303 退款进度']:[]),first,scenario.text]);
  if(scenario.other){
    assert.deepEqual(completed.slice(0,2),['second','first'],'independent customer must finish before release');
    assert.equal(await reply(await send(b,'follow-b',repeat)),labels.B202);
    assert.deepEqual(reads,[[b.id,'B202']]);
  }
});
