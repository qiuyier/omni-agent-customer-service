import {readFileSync} from 'node:fs';

const rules=JSON.parse(readFileSync(new URL('./action-progress.json',import.meta.url)));
const pattern=key=>new RegExp(rules[key],'u');
const words=new RegExp(rules.words,'gu');
const reply=(status,title='',message=status)=>({kind:'progress',status,
  prompt:(title?title+'：':'')+rules.messages[message]});

// Format trusted execution results without passing through codes or raw receipts.
export function actionFeedback(registry,action,result){
  const entry=registry.findEnabled(action);
  if(!entry)return reply('not_found');
  if(result&&Object.keys(result).length===1){
    if(['forbidden','not_visible','blocked','inactive','expired'].includes(result.status)){
      return reply('failed',entry.title,result.status==='expired'?'expired':'failed');
    }
    if(result.status==='in_progress')return reply('pending',entry.title);
  }
  try{
    const {status}=registry.validateResult(action,result);
    if(status!=='awaiting_confirmation')return reply(status,entry.title);
  }catch{}
  return reply('unknown',entry.title);
}

// Run before action nomination. Only pass permits another handler to run.
export function createActionProgress(registry,db,{aliases={},now=Date.now}={}){
  const catalog=registry.list().map(({id,title})=>({id,
    names:[title,...(aliases[id]??[])].map(word=>word.replace(/\s+/gu,'')).filter(Boolean)}));
  return (actor,content)=>{
    if(typeof content!=='string'||!content.isWellFormed()||Buffer.byteLength(content)>4000)return reply('clarify');
    let text=content.replace(/\s+/gu,'').replace(/[。！？!?]+$/u,'');
    const hits=catalog.filter(({names})=>names.some(name=>text.includes(name)));
    const number=text.match(pattern('number'));
    const latest=pattern('latest').test(text);
    if(!pattern('question').test(text)&&
       !((hits.length||number||latest||/办理|申请|处理/u.test(text))&&pattern('suffix').test(text))){
      return {kind:'pass'};
    }
    if(hits.length>1||pattern('stop').test(text))return reply('clarify');
    const action=hits[0]?.id??null;
    if(action){
      const name=hits[0].names.filter(n=>text.includes(n)).sort((a,b)=>b.length-a.length)[0];
      text=text.replace(name,'');
    }
    if(number)text=text.replace(number[0],'');
    if(text.replace(pattern('latest'),'').replace(words,'')){
      if(!action&&!number&&!pattern('specific').test(text))return {kind:'pass'};
      return reply('clarify');
    }
    const {customerID,binding}=actor??{};
    if(typeof customerID!=='string'||!customerID.trim()||typeof binding!=='string'||!binding.trim())return reply('inactive');
    try{
      const ref=number?.[1]??null;
      const rows=db.prepare(rules.sql).all(customerID,binding,action,action,ref,ref);
      const row=rows[0];
      if(!row||!registry.findEnabled(row.action))return reply('not_found');
      if(rows.length>1&&!latest)return reply('clarify');
      if(row.result===null){
        if(now()>=row.expires)return actionFeedback(registry,row.action,{status:'expired'});
        return reply('pending',registry.findEnabled(row.action).title,'waiting');
      }
      return actionFeedback(registry,row.action,JSON.parse(row.result));
    }catch{return reply('unknown');}
  };
}
