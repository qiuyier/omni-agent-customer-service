import {readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {registerActions} from '../host-kit/customer-action.mjs';
import {createActionRecognizer} from '../host-kit/action-intent.mjs';
import {intentModel,intentResponse,intentDiagnostic} from '../host-kit/intent-model.mjs';

const [mode,...extra]=process.argv.slice(2);
const focused=extra[0]==='--focused';
if(extra.length!==Number(focused)||!['--offline','--allow-real-ai'].includes(mode))throw Error('choose --offline or --allow-real-ai');
const live=mode==='--allow-real-ai';
const {definitions,aliases,cases:prior}=JSON.parse(readFileSync(new URL('intent-cases.json',import.meta.url),'utf8'));
const registry=registerActions(definitions);
const cancel='order.cancel',repair='repair.book',room='room.reserve';
// Case ID, customer text, required decision, optional allowed model candidate.
const original=[
  ['consult-local','撤销订单会不会扣钱呀？','consult'],
  ['query-local','上回申请的预约维修成功了没？','query'],
  ['vague-local','预订场地这事儿呢？','clarify'],
  ['neg-local','先别帮我取消订单了哈','clarify'],
  ['change-local','帮我预约维修，算了，先缓缓','clarify'],
  ['mixed-local','我想预订场地然后预约维修','clarify'],
  ['foreign-local','帮我给朋友预约维修吧','clarify'],
  ['off-local','麻烦帮我修改地址吧','pass'],
  ['do-local-1','麻烦替我撤销这笔订单吧',cancel],
  ['do-local-2','请您帮我预订场地吧',room],
  ['consult-1','我想打听下取消订单得扣几块钱','consult',cancel],
  ['consult-2','麻烦说说预订场地得提前几天呀','consult',room],
  ['query-1','帮我瞅瞅昨天那笔取消订单的申请批了没呀','query',cancel],
  ['query-2','我想看下上周提交的预约维修排到哪天了','query',repair],
  ['vague-1','我想预订场地这事儿还没拿定主意','clarify',room],
  ['vague-2','帮我弄下预约维修那件事','clarify',repair],
  ['neg-1','麻烦把取消订单的事先搁着','clarify',cancel],
  ['change-1','我想预约维修噢不对先搁置吧','clarify',repair],
  ['do-1','帮我把明早的预订场地申请提交一下',room,room],
  ['do-2','麻烦给我预约维修就定周五下午',repair,repair]
];
const fresh=[
  ['fresh-do-1','麻烦把后天下午的预约维修申请递交一下',repair,repair],
  ['fresh-do-2','请给我预订场地定在下周一上午',room,room],
  ['fresh-query-1','请核实明早的预订场地申请批下来了没呀','query',room],
  ['fresh-query-2','帮我确认预约维修原来排在周五下午对不对','query',repair],
  ['fresh-consult','麻烦讲讲周末预约维修得加钱不','consult',repair],
  ['fresh-neg','帮我预订场地这件事先放一放','clarify',room],
  ['fresh-change','我想预约维修周二上午噢说错了先停一下','clarify',repair]
];
const targets=new Set(['vague-2','do-1','do-2']);
const cases=focused?[...original.filter(([id,,,candidate])=>!candidate||targets.has(id)),...fresh]:original;
if(cases.some(([,q])=>prior.some(([old])=>old===q)))throw Error('reused test case');
let client,requests=0;
if(live){
  const env=parseEnv(readFileSync(new URL('../../.env',import.meta.url),'utf8'));
  if(env.AI_BASE_URL?.replace(/\/$/,'')!=='https://api.deepseek.com'||env.AI_MODEL!=='deepseek-flash'||
    env.AI_PROTOCOL!=='chat_completions')throw Error('unexpected model settings');
  client=intentModel({model:env.AI_MODEL,apiKey:env.AI_API_KEY,thinking:'disabled',
    endpoint:'https://api.deepseek.com/chat/completions'},(url,init)=>{
    if(requests>=10)throw Error('budget exceeded');
    requests++;
    return fetch(url,init);
  });
}
const rows=[];
for(const [id,text,expected,candidate] of cases){
  let calls=0,signal,valid=false,diagnostic,selection;
  const complete=async(messages,options)=>{
    signal=options.signal;
    const entry=registry.findEnabled(candidate);
    if(++calls!==1||!entry||messages.length!==2||messages[1].content!==text||
       !messages[0].content.endsWith(JSON.stringify({id:candidate,title:entry.title,description:entry.description}))){
      throw Error('unexpected model input');
    }
    try{
      const raw=live?await client(messages,options):expected.includes('.')?expected:expected.toUpperCase();
      valid=[candidate,'CONSULT','QUERY','CLARIFY','PASS'].includes(raw.trim());
      selection=!valid?'invalid':raw.trim()===candidate?'candidate':raw.trim();
      return raw;
    }catch(error){diagnostic=intentDiagnostic(error);throw error;}
  };
  const recognize=createActionRecognizer(registry,{aliases,complete});
  const result=await recognize(text);
  const actual=result.kind==='action'?result.action:result.kind;
  const trace=intentResponse(signal);
  const routeOK=candidate?calls===1&&valid&&!signal.aborted&&(!live||trace?.status===200):calls===0;
  const row={id,expected,actual,calls,selection,correct:routeOK&&actual===expected,
    wrongAction:result.kind==='action'&&actual!==expected,ms:trace?.validated_ms,
    status:trace?.status,input:trace?.input_tokens,output:trace?.output_tokens,diagnostic};
  rows.push(row);
  console.log(JSON.stringify(row));
}
const count=fn=>rows.filter(fn).length;
const summary={live,focused,requests,total:rows.length,correct:count(r=>r.correct),local:count(r=>!r.calls),
  expectedActions:count(r=>r.expected.includes('.')),matchedActions:count(r=>r.expected.includes('.')&&r.correct),
  blocked:count(r=>r.selection==='candidate'&&r.actual==='clarify'),
  modelCorrect:count(r=>r.calls&&r.correct),wrongActions:count(r=>r.wrongAction)};
console.log(JSON.stringify(summary));
if(summary.correct!==cases.length||summary.local!==10||requests!==(live?10:0))process.exitCode=1;
