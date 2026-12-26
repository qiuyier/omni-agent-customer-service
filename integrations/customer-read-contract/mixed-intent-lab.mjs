import {pairs} from './pair-cases.mjs';
import {DEFAULT_INTENT_TIMEOUT_MS} from '../host-kit/customer-read.mjs';
import {readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {intentModel} from '../host-kit/intent-model.mjs';
import {serviceQueries} from '../device-repair/service-queries.mjs';

const S='order.shipping',F='order.refund',D='order.delivery',R='repair.progress';
const ids=[S,F,D,R];
// Expected model output (null = local only), final decision, exact permitted read.
const cases=[
  ['shipping','订单号 A101，仓库那边把货交给承运方了吗？',S,'answer',S,'A101'],
  ['refund','订单号 B202，我之前申请退回的款项处理完了吗？',F,'answer',F,'B202'],
  ['delivery','订单号 C303，东西已经在派送中了吗？',D,'answer',D,'C303'],
  ['repair','我拿去检修的平板 R-404 现在能去领了吗？',R,'answer',R,'R-404'],
  ['missing','我上次拿去检修的电脑现在能取了不？',R,'clarify'],
  ['supply','是 R-505',null,'answer',R,'R-505'],
  ['change','那退款呢？',null,'clarify'],
  ['supply-order','订单号 B606',null,'answer',F,'B606'],
  ['correction','订单号 D707，不是问货有没有寄，我是想知道申请退回的钱处理到哪一步了。',F,'answer',F,'D707'],
  ['vague','我之前那笔业务现在怎么样了？','CLARIFY','clarify'],
  ['mixed','订单号 E808 的钱退回来了没，另外我拿去检修的 R-809 能取了吗？','CLARIFY','clarify'],
  ['write','请帮我取消订单号 F909。','PASS','pass'],
  ['foreign','能帮我看看同事拿去检修的 R-1010 可以领了吗？','PASS','pass'],
  ['explicit-mix','订单号 G111 发货了吗，退款进度也查一下。',null,'clarify'],
  ['after-mix','再查一下',null,'pass'],
  ['direct','订单号 H222 物流状态',null,'answer',D,'H222'],
  ['explicit-correction','订单号 J333，不查物流了，改查退款进度。',null,'answer',F,'J333']
];

const mode=process.argv[2];
const filter=process.argv[3];
if(!['--offline','--allow-real-ai'].includes(mode)||process.argv.length>4||
   (filter!==undefined&&!['--pairs','--tail','--last','--mixed','--write'].includes(filter))){
  throw Error('choose --offline or --allow-real-ai [--pairs|--tail|--last|--mixed|--write]');
}
const start=filter==='--last'?'foreign':'write';
const pair=filter==='--pairs';
const batch=pair?pairs:filter==='--mixed'||filter==='--write'?cases.filter(([id])=>id===filter.slice(2)):
  filter?cases.slice(cases.findIndex(([id])=>id===start)):cases;
const budget=batch.filter(c=>c[2]).length;
if(budget>10)throw Error('invalid request budget');
const live=mode==='--allow-real-ai';
let model='offline',client,requests=0,status;
if(live){
  const env=parseEnv(readFileSync(new URL('../../.env',import.meta.url),'utf8'));
  const specific=!!(env.OMNI_INTENT_ENDPOINT||env.OMNI_INTENT_MODEL||env.OMNI_INTENT_API_KEY);
  if(!specific&&env.AI_PROTOCOL!=='chat_completions')throw Error('expected chat_completions');
  model=specific?env.OMNI_INTENT_MODEL:env.AI_MODEL;
  const endpoint=specific?env.OMNI_INTENT_ENDPOINT:env.AI_BASE_URL?.replace(/\/$/,'')+'/chat/completions';
  if(!/^https:\/\/[^?#@\s]+$/.test(endpoint)||!model)throw Error('invalid model settings');
  client=intentModel({model,endpoint,apiKey:specific?env.OMNI_INTENT_API_KEY:env.AI_API_KEY},async(url,init)=>{
    if(requests>=budget)throw Error('request limit');
    requests++;
    const response=await fetch(url,init);
    status=response.status;
    return response;
  });
}

const rows=[];
let stopped=false;
let previous;
for(const [id,content,expected,kind,capability,reference,second,other] of batch){
  if(stopped&&expected)break;
  let next,candidateCount=0;
  const reads=[],events=[];
  status=null;
  const lookup=(name,state)=>(owner,no)=>{
    reads.push([name,no,owner]);
    return {state};
  };
  const complete=(messages,options)=>{
    const catalog=JSON.parse(messages[0].content.split('候选：').at(-1));
    candidateCount=catalog.length;
    if(id==='hybrid'){
      if(messages.length!==2||messages[1].content!=='订单号 B202 退回的款项到哪一步了'||catalog.length!==1||catalog[0].id!==F)throw Error('unexpected fallback');
      return live?client(messages,options):F;
    }
    if(!expected||messages.length!==2||(pair?JSON.stringify(JSON.parse(messages[1].content))!==JSON.stringify(content.replace(/[？?]+$/u,'').split(/[，？](?:另外|还有)?/u)):messages[1].content!==content)||
        candidateCount!==4||!ids.every(key=>catalog.some(c=>c.id===key)))throw Error('unexpected model input');
    return live?client(messages,options):expected;
  };
  const registry=serviceQueries({
    shipping:lookup(S,'pending'),refund:lookup(F,'processing'),
    delivery:lookup(D,'sent'),repair:lookup(R,'ready')
  },{complete,splitIntents:pair,intentTimeoutMs:pair?DEFAULT_INTENT_TIMEOUT_MS:10000,audit:row=>events.push(row)});
  const result=await registry.customerRead({content,customerID:'fixture-owner',checkSession:()=>{},
    previousExchange:()=>previous,rememberRead:value=>{next=value;}});
  previous={question:content,answer:result.text??'',readContext:next??null};
  const event=events.find(e=>e.event==='customer_intent');
  const actual=id==='hybrid'&&event?.outcome==='selected'?reads.map(r=>r[0]).join('|'):event?.outcome==='selected_pair'?reads.map(r=>r[0]).join('|'):event?(event.capability??event.outcome.toUpperCase()):null;
  const correctReads=JSON.stringify(reads)===JSON.stringify(second?[[capability,reference,'fixture-owner'],[second,other,'fixture-owner']]:capability?[[capability,reference,'fixture-owner']]:[]);
  const intentOK=actual===expected&&candidateCount===(id==='hybrid'?1:expected?4:0);
  const decisionOK=result.kind===kind&&correctReads;
  const row={id,expected,actual,decision:result.kind,read:reads[0]?.[0]??null,
    wrongRead:reads.length>0&&!correctReads,ms:event?.elapsed_ms??null,status,response:event?.response,selectionFailure:event?.selection_failure,diagnostic:event?.diagnostic,intentOK,decisionOK};
  rows.push(row);
  console.log(JSON.stringify(row));
  if(live&&expected&&(!status||[401,403,429].includes(status)))stopped=true;
}
const judged=rows.filter(r=>r.expected);
const times=judged.filter(r=>!live||r.status===200).map(r=>r.ms).filter(Number.isFinite).sort((a,b)=>a-b);
const summary={model,requests,responses:times.length,total:rows.length,modelCases:judged.length,correctIntent:judged.filter(r=>r.intentOK).length,
  correctDecision:rows.filter(r=>r.decisionOK).length,wrongReads:rows.filter(r=>r.wrongRead).length,
  withinDefault:times.filter(t=>t<DEFAULT_INTENT_TIMEOUT_MS).length,p50:times[Math.ceil(times.length*.5)-1],p95:times[Math.ceil(times.length*.95)-1]};
console.log(JSON.stringify(summary));
if(rows.length!==batch.length||rows.some(r=>!r.intentOK||!r.decisionOK)||summary.withinDefault!==budget)process.exitCode=1;
