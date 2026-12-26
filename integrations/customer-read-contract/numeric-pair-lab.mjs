import {readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {intentModel} from '../host-kit/intent-model.mjs';
import {serviceQueries} from '../device-repair/service-queries.mjs';
import {pairs} from './pair-cases.mjs';

const live=process.argv[2]==='--allow-real-ai';
const parallel=process.argv[3]==='--parallel';
if(process.argv.length!==(parallel?4:3)||(!live&&process.argv[2]!=='--offline'))throw Error('choose --offline or --allow-real-ai [--parallel]');
const ids=['order.shipping','order.refund','order.delivery','repair.progress'];
const cases=[
  ['prior','订单号 LAB404 退回的款项到哪一步了？订单号 LAB101 物流状态',
    'order.refund|order.delivery','answer','order.refund','LAB404','order.delivery','LAB101'],
  ...pairs.filter(c=>c[2])
];
if(cases.length!==5)throw Error('fixed budget');
let client,requests=0;
if(live){
  const env=parseEnv(readFileSync(new URL('../../.env',import.meta.url),'utf8'));
  if(env.AI_PROTOCOL!=='chat_completions'||env.AI_MODEL!=='deepseek-flash'||
    env.AI_BASE_URL?.replace(/\/$/,'')!=='https://api.deepseek.com')throw Error('unexpected experiment settings');
  client=intentModel({model:env.AI_MODEL,endpoint:'https://api.deepseek.com/chat/completions',
    apiKey:env.AI_API_KEY,thinking:'disabled'},(url,init)=>{
    if(++requests>(parallel?13:10))throw Error('budget exceeded');
    return fetch(url,init);
  });
}
const rows=[];
outer:for(const [i,[id,content,expected,kind,first,a,second,b]] of cases.entries()){
  for(const experiment of i%2?[true,false]:[false,true]){
    const numericPairs=experiment&&!parallel,parallelIntents=experiment&&parallel;
    const inputs=content.replace(/[？?]+$/u,'').split(/[，？](?:另外|还有)?/u);
    let calls=0,start,end;
    const reads=[],events=[];
    const lookup=(key,state)=>(owner,no)=>{reads.push([key,no,owner]);return {state};};
    const complete=(messages,options)=>{
      start??=performance.now();
      const index=calls++;
      const catalog=JSON.parse(messages[0].content.split('候选：').at(-1));
      if(id==='hybrid'||id==='prior'){
        const local=id==='hybrid'?first:second;
        const text=inputs[id==='hybrid'?1:0];
        if(messages.length!==2||messages[1].content!==text||catalog.some(c=>c.id===local))throw Error('unexpected fallback');
        return live?client(messages,options):'order.refund';
      }
      if(catalog.length!==ids.length||catalog.some((c,n)=>c.id!==(numericPairs?n+1:ids[n]))||
        messages.length!==2||messages[1].content!==(parallelIntents?inputs[index]:JSON.stringify(inputs))){
        throw Error('unexpected input');
      }
      if(live)return client(messages,options);
      if(parallelIntents)return expected.split('|')[index];
      return numericPairs?expected.split('|').map(key=>ids.indexOf(key)+1).join(','):expected;
    };
    const {customerRead}=serviceQueries({
      shipping:lookup(ids[0],'pending'),refund:lookup(ids[1],'processing'),
      delivery:lookup(ids[2],'sent'),repair:lookup(ids[3],'ready')
    },{splitIntents:true,numericPairs,parallelIntents,complete,audit:r=>{
      if(r.event==='customer_intent'){end=performance.now();events.push(r);}
    }});
    const result=await customerRead({customerID:'fixture',content,checkSession:()=>{},previousExchange:()=>null});
    if(calls!==(parallelIntents&&id!=='hybrid'&&id!=='prior'?2:1)||events.length!==calls)throw Error('expected model case');
    events.sort((a,b)=>a.clause-b.clause);
    const match=JSON.stringify(reads)===JSON.stringify([[first,a,'fixture'],[second,b,'fixture']]);
    const row={id,experiment,calls,correct:match&&result.kind===kind,wrongRead:reads.length>0&&!match,
      ms:Math.floor(end-start),results:events.map(e=>({outcome:e.outcome,response:e.response,selectionFailure:e.selection_failure,diagnostic:e.diagnostic}))};
    console.log(JSON.stringify(row));
    rows.push(row);
    if(live&&events.some(e=>!e.response?.status||[400,401,403,422,429].includes(e.response.status)))break outer;
  }
}
for(const experiment of [false,true]){
  const batch=rows.filter(r=>r.experiment===experiment);
  const times=batch.map(r=>r.ms).sort((a,b)=>a-b);
  const results=batch.flatMap(r=>r.results);
  const sum=key=>results.length&&results.every(r=>Number.isSafeInteger(r.response?.[key]))
    ?results.reduce((n,r)=>n+r.response[key],0):null;
  const mode=experiment?(parallel?'parallel':'numeric'):'joint';
  console.log(JSON.stringify({live,mode,calls:results.length,input:sum('input_tokens'),
    cached:sum('cached_tokens'),output:sum('output_tokens'),total:batch.length,correct:batch.filter(r=>r.correct).length,
    wrongReads:batch.filter(r=>r.wrongRead).length,medianMs:live&&times.length===5?times[2]:null}));
}
if(rows.length!==10||rows.some(r=>r.wrongRead||(!live&&!r.correct)))process.exitCode=1;
