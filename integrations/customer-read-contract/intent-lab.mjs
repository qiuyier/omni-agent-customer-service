import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {parseEnv} from 'node:util';
import {DEFAULT_INTENT_TIMEOUT_MS,registerReads} from '../host-kit/customer-read.mjs';
import {intentModel} from '../host-kit/intent-model.mjs';
import {repairCapability} from '../device-repair/customer-read.mjs';

const order='order.shipping',repair='repair.progress';
const cases=[
  ['order','我的订单号 A123，仓库那边给我寄走了没？',order,'answer','A123'],
  ['repair','我送修的那台平板 r-812 今天能去取了吗？',repair,'answer','R-812'],
  ['latest','最近买的那一单，商家已经给我发出来了没有？',order,'answer','latest'],
  ['missing','我送去修的手机现在能拿回来了吗？',repair,'clarify'],
  ['two','维修单 R-10 和 R-11 哪个可以取了？',repair,'clarify'],
  ['mixed','订单号 B102 寄出了没，还有维修单 R-12 能拿了吗？','CLARIFY','clarify'],
  ['faq','周末你们门店几点开始营业？','PASS','pass'],
  ['write','帮我把订单号 C456 的收件地址改掉。','PASS','pass'],
  ['foreign','替我查下同事的维修单 R-19 修完没有？','PASS','pass'],
  ['tracking','订单号 D789 的快递到哪个城市了？','PASS','pass']
];
const mode=process.argv[2];
if(process.argv.length!==3||!['--offline','--allow-real-ai'].includes(mode))throw Error('choose --offline or --allow-real-ai');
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
    if(requests>=10)throw Error('request limit');
    requests++;
    const response=await fetch(url,init);
    status=response.status;
    return response;
  });
}
const php=input=>JSON.parse(execFileSync('php',[fileURLToPath(new URL('./intent-order-fixture.php',import.meta.url))],
  {input:JSON.stringify(input),env:{PATH:process.env.PATH},timeout:3000}));
const rows=[];
for(const [id,content,expected,kind,reference] of cases){
  const fixture=php({content});
  const reads=[],events=[];
  status=null;
  const shipping={...fixture,enabled:true,plan:()=>fixture.plan,
    intent:{description:fixture.description,prompt:fixture.prompt,extract:()=>fixture.params},
    execute:input=>{reads.push([order,input.params.reference??input.params.selector]);return php(input);}};
  const service=repairCapability({enabled:true,lookup:(owner,no)=>{
    reads.push([repair,no]);
    if(owner!=='fixture')throw Error('wrong owner');
    return {state:'ready'};
  }});
  const {customerRead}=registerReads([shipping,service],{
    complete:live?client:()=>expected,intentTimeoutMs:10000,audit:row=>events.push(row)
  });
  const result=await customerRead({content,customerID:'fixture',previousExchange:()=>null});
  const event=events.find(e=>e.event==='customer_intent');
  if(!event)throw Error('case bypassed classifier: '+id);
  const actual=event.capability??event.outcome.toUpperCase();
  const correctReads=JSON.stringify(reads)===JSON.stringify(reference?[[expected,reference]]:[]);
  const ok=expected===actual&&kind===result.kind&&correctReads;
  const row={id,expected,actual,decision:result.kind,reads:reads.length,wrongRead:reads.length>0&&!correctReads,
    ms:event.elapsed_ms,status,ok};
  rows.push(row);
  console.log(JSON.stringify(row));
  if(live&&(!status||[401,403,429].includes(status)))break;
}
const times=rows.map(r=>r.ms).sort((a,b)=>a-b);
const count=f=>rows.filter(f).length;
const summary={model,requests,total:rows.length,correctIntent:count(r=>r.actual===r.expected),
  correctEndToEnd:count(r=>r.ok),withinDefaultAndCorrect:count(r=>r.ok&&r.ms<DEFAULT_INTENT_TIMEOUT_MS),
  wrongReads:count(r=>r.wrongRead),p50:times[Math.ceil(times.length*.5)-1],p95:times[Math.ceil(times.length*.95)-1]};
console.log(JSON.stringify(summary));
if(summary.withinDefaultAndCorrect!==cases.length)process.exitCode=1;
