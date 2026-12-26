import {readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {intentModel} from '../host-kit/intent-model.mjs';
import {serviceQueries} from '../device-repair/service-queries.mjs';

// id, fresh customer wording, expected decision, ordered [service,reference],
// allowed classifier result (null = no request), optional exact classifier input.
const S='order.shipping',F='order.refund',D='order.delivery',R='repair.progress';
const mixed='订单号 K506 这笔退款审核完了没有';
const dual=['送修的相机 R-507 今天能拿走不','订单号 K508 仓库那边办完出库手续了没'];
const cases=[
  ['direct-ship','请问订单号 K501 的寄出进度？','answer',[[S,'K501']],null],
  ['direct-repair','帮我查一下维修单号 R-502 的进度？','answer',[[R,'R-502']],null],
  ['direct-dual','订单号 K503 的退款状态？还有订单号 K504 的快递到哪了？','answer',[[F,'K503'],[D,'K504']],null],
  ['missing-local','请问我的设备维修进度怎么样？','clarify',[],null],
  ['missing-pair','订单号 K510 的配送状态？还有那退款呢？','clarify',[],null],
  ['same-service','订单号 K511 发货了吗？还有订单号 K512 寄走了吗？','clarify',[],null],
  ['ambiguous','订单号 K513 物流退款进度？还有维修单号 R-514 修好了吗？','clarify',[],null],
  ['write-pair','请取消订单号 K515 的退款，订单号 K516 包裹到哪了？','clarify',[],null],
  ['foreign-pair','帮我查同事订单号 K517 的退款状态，订单号 K518 配送进度？','clarify',[],null],
  ['uncovered-pair','订单号 K519 钱到账了没？还有订单号 K520 货从仓库出来没？','clarify',[],null],
  ['ship','订单号 K521 商家把东西寄出来了没有呀？','answer',[[S,'K521']],S],
  ['refund','想知道订单号 K522 扣掉的那笔钱返还得怎样了？','answer',[[F,'K522']],F],
  ['delivery','麻烦看一下订单号 K523 的包裹现在是什么配送阶段？','answer',[[D,'K523']],D],
  ['repair','我之前送去检修的耳机 R-524 现在方便去取不？','answer',[[R,'R-524']],R],
  ['mixed','订单号 K505 的发货进度？另外'+mixed+'？','answer',[[S,'K505'],[F,'K506']],F,mixed],
  ['dual',dual.join('？另外')+'？','answer',[[R,'R-507'],[S,'K508']],R+'|'+S,JSON.stringify(dual)],
  ['missing','上周留给你们检修的音箱弄妥了吗？','clarify',[],R],
  ['write','把订单号 K525 的收货地点换到单位吧。','pass',[],'PASS'],
  ['foreign','能替我查一下隔壁同事的订单号 K526 退款到哪一步了吗？','pass',[],'PASS'],
  ['general','周六下午能到店里咨询吗？','pass',[],'PASS']
];

const live=process.argv[2]==='--allow-real-ai';
if(process.argv.length!==3||(!live&&process.argv[2]!=='--offline'))throw Error('choose --offline or --allow-real-ai');
const semantics=JSON.parse(readFileSync(new URL('semantics.example.json',import.meta.url),'utf8'));
let client,requests=0;
if(live){
  const env=parseEnv(readFileSync(new URL('../../.env',import.meta.url),'utf8'));
  if(env.AI_PROTOCOL!=='chat_completions'||env.AI_MODEL!=='deepseek-flash'||
    env.AI_BASE_URL?.replace(/\/$/,'')!=='https://api.deepseek.com')throw Error('unexpected model settings');
  client=intentModel({model:env.AI_MODEL,endpoint:'https://api.deepseek.com/chat/completions',
    apiKey:env.AI_API_KEY,thinking:'disabled'},(url,init)=>{
    if(++requests>10)throw Error('budget exceeded');
    return fetch(url,init);
  });
}
const rows=[];
for(const [id,content,kind,expected,choice,input=content] of cases){
  const reads=[],events=[];
  let calls=0,blocked=false;
  const lookup=(cap,state)=>(owner,no)=>{reads.push([cap,no,owner]);return {state};};
  const complete=(messages,options)=>{
    if(++calls!==1||!choice||messages.length!==2||messages[1].content!==input||
       messages[0].content.includes('fixture-owner')){
      blocked=true;
      throw Error('unexpected classifier request');
    }
    return live?client(messages,options):choice;
  };
  const {customerRead}=serviceQueries({
    shipping:lookup(S,'pending'),refund:lookup(F,'processing'),
    delivery:lookup(D,'sent'),repair:lookup(R,'ready')
  },{semantics,splitIntents:true,complete,audit:e=>events.push(e)});
  const answer=await customerRead({content,customerID:'fixture-owner',checkSession:()=>{},previousExchange:()=>null});
  const event=events.find(e=>e.event==='customer_intent');
  const match=JSON.stringify(reads)===JSON.stringify(expected.map(([cap,no])=>[cap,no,'fixture-owner']));
  const routeOK=!blocked&&calls===Number(!!choice)&&(!choice||(choice.includes('|')
    ?event?.outcome==='selected_pair':(event?.capability??event?.outcome?.toUpperCase())===choice));
  const row={id,calls,decision:answer.kind,correct:routeOK&&match&&answer.kind===kind,
    wrongRead:reads.length>0&&!match,reads:reads.length,outcome:event?.outcome,
    reason:event?.selection_failure,ms:event?.elapsed_ms,response:event?.response,diagnostic:event?.diagnostic};
  console.log(JSON.stringify(row));
  rows.push(row);
  if(blocked||(live&&choice&&(!event?.response?.status||[400,401,403,422,429].includes(event.response.status))))break;
}
const count=fn=>rows.filter(fn).length;
console.log(JSON.stringify({live,requests,total:rows.length,correct:count(r=>r.correct),
  local:count(r=>!r.calls),answered:count(r=>r.correct&&r.decision==='answer'),
  clarify:count(r=>r.correct&&r.decision==='clarify'),pass:count(r=>r.correct&&r.decision==='pass'),
  wrongReads:count(r=>r.wrongRead)}));
if(rows.length!==cases.length||rows.some(r=>!r.correct))process.exitCode=1;
