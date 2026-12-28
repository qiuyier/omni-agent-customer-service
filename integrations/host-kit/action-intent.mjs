import {readFileSync} from 'node:fs';

const rules=JSON.parse(readFileSync(new URL('./action-intent.json',import.meta.url),'utf8'));
const patterns=Object.fromEntries(['stop','query','consult','request','ending','veto'].map(k=>[k,new RegExp(rules[k],'u')]));
const qualifiers=new RegExp(rules.qualifier,'gu');
const compact=text=>text.replace(/\s+/gu,'').replace(qualifiers,'');
const clarify=()=>({kind:'clarify'});

// Only a locally grounded, explicit request can nominate an action.
export function createActionRecognizer(registry,{aliases={},complete=null,timeoutMs=5000}={}){
  if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000||
     (complete!==null&&typeof complete!=='function')||
     !aliases||Object.getPrototypeOf(aliases)!==Object.prototype)throw TypeError('invalid intent options');
  const catalog=new Map(registry.list().map(entry=>[entry.id,{entry,words:[compact(entry.title)]}]));
  for(const [id,words] of Object.entries(aliases)){
    if(!catalog.has(id)||!Array.isArray(words)||words.length>32)throw TypeError('invalid action aliases');
    for(const word of words){
      if(typeof word!=='string'||!word.isWellFormed()||!compact(word)||Buffer.byteLength(word)>128)throw TypeError('invalid action alias');
      catalog.get(id).words.push(compact(word));
    }
  }
  return async content=>{
    if(typeof content!=='string'||!content.trim()||!content.isWellFormed()||Buffer.byteLength(content)>4000){
      throw TypeError('invalid action text');
    }
    const text=content.trim().replace(/[。！？!?]+$/u,'').replace(/[^\S\r\n]+/gu,'');
    const normalized=compact(text);
    const hits=[...catalog.values()].filter(({words})=>words.some(w=>w&&normalized.includes(w)));
    if(hits.length>1)return clarify();
    if(hits.length&&!hits[0].entry.enabled)return {kind:'pass'};
    if(patterns.stop.test(text))return (hits.length||patterns.request.test(text))?clarify():{kind:'pass'};
    if(patterns.query.test(text))return {kind:'query'};
    if(patterns.consult.test(text))return {kind:'consult'};
    if(!hits.length)return {kind:'pass'};
    const {entry:{id,title,description},words}=hits[0];
    if(!patterns.request.test(text)||/[?？]$/u.test(content.trim()))return clarify();
    const body=compact(text.replace(patterns.request,'').replace(patterns.ending,''));
    if(words.includes(body))return {kind:'action',action:id};
    if(!complete)return clarify();
    const messages=[
      {role:'system',content:rules.prompt+JSON.stringify({id,title,description})},
      {role:'user',content}
    ];
    const controller=new AbortController();
    let timer;
    const start=performance.now();
    try{
      const deadline=new Promise(resolve=>{
        timer=setTimeout(()=>{controller.abort();resolve(null);},timeoutMs);
      });
      const raw=await Promise.race([complete(messages,{signal:controller.signal,timeoutMs}),deadline]);
      if(controller.signal.aborted||performance.now()-start>=timeoutMs||typeof raw!=='string')return clarify();
      const choice=raw.replace(/^[ \t\r\n]+|[ \t\r\n]+$/gu,'');
      // A model nomination must not override local evidence against acting.
      if(choice===id)return patterns.veto.test(text)?clarify():{kind:'action',action:id};
      if(['PASS','CONSULT','QUERY'].includes(choice))return {kind:choice.toLowerCase()};
      return clarify();
    }catch{return clarify();}
    finally{clearTimeout(timer);}
  };
}
