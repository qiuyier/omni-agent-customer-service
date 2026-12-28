import {SimulationJournal} from './simulation-journal.mjs';
import {MockActionAdapter} from './mock-action-adapter.mjs';
import {randomUUID} from 'node:crypto';

// One instance per server-side draft, never populated from client history.
const cancel=/^(取消|取消办理|取消本次办理|取消这次办理|我不办了|不用了|算了|不办了|先不办了|放弃办理)$/u;
const unclear=/[?？]|取消|确认|算了|不办|不要办|不要了|我想|我要|请帮|帮我|请问|怎么|如何|查一下|换话题|转人工|改天再说|你好|谢谢|还是|或者|吗$/u;
const named=/^(.+?)(?:改成|改为|换成|[:：=是])(.+)$/u;
const change=/^(?:改成|改为|换成)(.+)$/u;

function parse(field,value){
  if(field.type==='integer'&&/^-?(?:0|[1-9][0-9]*)$/.test(value))return Number(value);
  if(field.type==='boolean'){
    if(['是','需要','要','true'].includes(value))return true;
    if(['否','不需要','不要','false'].includes(value))return false;
  }
  return value;
}

export function createActionDraft(registry,id,binding,{labels={},initial={},now=Date.now,simulation=null}={}){
  if(simulation!==null&&!(simulation instanceof MockActionAdapter)&&!(simulation instanceof SimulationJournal))throw TypeError('invalid simulation');
  let confirmed=null;
  const entry=registry.findEnabled(id);
  if(!entry||typeof binding!=='string'||!binding.trim())throw TypeError('invalid draft');
  const fields=new Map((entry.parameters??[]).map(p=>[p.name,p]));
  const names=new Map([...fields.keys()].map(key=>[key,key]));
  const titles=new Map(names);
  for(const [key,label] of Object.entries(labels)){
    if(!fields.has(key)||typeof label!=='string'||!/^[\p{L}\p{N}_]{1,32}$/u.test(label)||names.has(label)){
      throw TypeError('invalid draft label');
    }
    titles.set(key,label);
    names.set(label,key);
  }
  let state=registry.prepare(id,initial),last=null,until=now()+300000;
  let pending=null,revision=0;
  function invalidate(){
    pending=null;
    return ++revision;
  }
  function view(scope){
    if(scope!==binding)return {status:'inactive'};
    if(!state||now()>=until){
      state=null;
      return {status:'inactive'};
    }
    const next=state.missing[0]??null;
    return {...state,params:{...state.params},missing:[...state.missing],next,
      prompt:next?'请提供'+titles.get(next)+'。':null};
  }
  function reply(scope,content){
    const snapshot=view(scope);
    if(snapshot.status==='inactive')return snapshot;
    invalidate();
    const retry=()=>({...snapshot,status:'clarify',prompt:'请明确要补充或修改的字段和值。'});
    if(typeof content!=='string'||!content.isWellFormed()||Buffer.byteLength(content)>4000)return retry();
    const text=content.trim().replace(/[。！!]+$/u,'').trim();
    if(cancel.test(text)){
      state=null;
      return {status:'cancelled'};
    }
    if(!text||unclear.test(text))return retry();
    const parts=text.split(/[,，;；]/u),patch={};
    for(const part of parts){
      const item=part.trim(),edit=change.exec(item),pair=named.exec(item);
      let key,value;
      if(edit){
        key=last;value=edit[1];
      }else if(pair){
        key=names.get(pair[1].trim());value=pair[2];
      }else{
        if(parts.length!==1||/[:：=]|改成|改为|换成/u.test(item))return retry();
        key=snapshot.next;value=item;
      }
      if(!key||Object.hasOwn(patch,key)||!value.trim())return retry();
      patch[key]=parse(fields.get(key),value.trim());
    }
    try{
      state=registry.prepare(id,{...state.params,...patch});
    }catch(error){
      if(error instanceof TypeError)return retry();
      throw error;
    }
    last=parts.length===1?Object.keys(patch)[0]:null;
    until=now()+300000;
    return view(scope);
  }
  // The binding is resolved by the host, never taken from the customer message.
  async function check(identity,policy,timeoutMs,show){
    const version=invalidate();
    let customerID;
    const field=fields.get(policy?.target);
    if(typeof identity!=='function'||policy?.action!==id||!field?.required||
       !['string','enum'].includes(field.type)||typeof policy.authorize!=='function'||
       typeof policy.lookup!=='function'||!Array.isArray(policy.allowedStates)||!policy.allowedStates.length||
       Array.from(policy.allowedStates).some(s=>typeof s!=='string'||!s.trim())||
       !Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000){
      throw TypeError('invalid preflight policy');
    }
    const {authorize,lookup,target}=policy;
    const allowed=new Set(policy.allowedStates);
    const original=state;
    const controller=new AbortController();
    const started=performance.now();
    const remaining=()=>timeoutMs-Math.floor(performance.now()-started);
    const options=()=>({signal:controller.signal,timeoutMs:Math.max(1,remaining())});
    const expired=()=>controller.signal.aborted||remaining()<=0;
    const current=(actor,customerID)=>{
      return actor?.binding===binding&&actor.customerID===customerID&&
        version===revision&&original===state&&view(binding).status==='ready'&&!expired();
    };
    async function inspect(){
      const actor=await identity(options());
      customerID=actor?.customerID;
      if(actor?.binding!==binding||typeof customerID!=='string'||!customerID.trim()||
         version!==revision||original!==state||expired())return 'inactive';
      const draft=view(binding);
      if(draft.status!=='ready')return draft.status;
      const reference=draft.params[target];
      const input=Object.freeze({action:id,customerID,reference,params:Object.freeze(draft.params)});
      const permission=await authorize(input,options());
      if(expired()||!current(await identity(options()),customerID))return 'inactive';
      if(permission!==true)return permission===false?'forbidden':'unavailable';
      const record=await lookup(input,options());
      if(expired()||!current(await identity(options()),customerID))return 'inactive';
      if(record===null)return 'not_visible';
      if(!record||Object.getPrototypeOf(record)!==Object.prototype||
         typeof record.customerID!=='string'||typeof record.reference!=='string')return 'unavailable';
      if(record.customerID!==customerID||record.reference!==reference)return 'not_visible';
      if(typeof record.state!=='string'||!record.state.trim())return 'unavailable';
      return allowed.has(record.state)?'eligible':'blocked';
    }
    let timer;
    try{
      const deadline=new Promise(resolve=>{
        timer=setTimeout(()=>{controller.abort();resolve('unavailable');},timeoutMs);
      });
      const status=await Promise.race([inspect(),deadline]);
      if(expired()){controller.abort();return {status:'unavailable'};}
      if(version!==revision||original!==state||view(binding).status==='inactive')return {status:'inactive'};
      if(show&&status==='eligible'){
        const card=preview(customerID);
        if(simulation)Object.assign(pending,{identity,timeoutMs,
          policy:{action:id,target,authorize,lookup,allowedStates:[...allowed]}});
        return card;
      }
      return {status};
    }catch{return {status:'unavailable'};}
    finally{clearTimeout(timer);}
  }
  function preview(customerID){
    const expiresAt=Math.min(until,now()+120000);
    const confirmationID=randomUUID();
    pending={customerID,confirmationID,expiresAt};
    const lines=['请核对办理内容：'+entry.title];
    for(const [key,value] of Object.entries(state.params)){
      const shown=typeof value==='boolean'?(value?'是':'否'):JSON.stringify(value);
      lines.push(titles.get(key)+'：'+shown);
    }
    lines.push('请在有效期内回复“确认办理”、发送“字段名改成新值”或回复“取消”。确认只记录意愿，不会实际办理。');
    return {status:'awaiting_confirmation',confirmationID,expiresAt,prompt:lines.join('\n')};
  }

  // The host supplies the current trusted actor and the ID of the displayed card.
  function respond(actor,confirmationID,content){
    if(!pending||pending.confirmationID!==confirmationID)return {status:'inactive'};
    const card=pending;
    invalidate();
    if(actor?.binding!==binding||actor.customerID!==card.customerID)return {status:'inactive'};
    if(now()>=card.expiresAt)return {status:'expired'};
    if(view(binding).status!=='ready')return {status:'inactive'};
    if(typeof content==='string'&&/^(确认|确认办理)[。！!]?$/u.test(content.trim())){
      if(simulation){
        const request={key:confirmationID,action:id,customerID:card.customerID,binding,params:state.params};
        if(simulation instanceof SimulationJournal){
          try{simulation.confirm(request,card.policy.target,card.expiresAt);}
          catch{return {status:'unavailable'};}
        }
        confirmed={...card,request,busy:false,sent:false};
      }
      state=null;
      return {status:'confirmed',prompt:'已收到您的确认，尚未实际办理。'};
    }
    const result=reply(binding,content);
    if(result.status==='clarify')return {status:'clarify',prompt:'未确认，请重新核对办理内容或明确要修改的字段。'};
    return result;
  }

  function preflight(identity,policy,timeoutMs=2000){
    return check(identity,policy,timeoutMs,false);
  }
  function requestConfirmation(identity,policy,timeoutMs=2000){
    return check(identity,policy,timeoutMs,true);
  }
  async function executeSimulation(actor,confirmationID){
    const job=confirmed;
    if(!job||job.confirmationID!==confirmationID||actor?.binding!==binding||
       actor.customerID!==job.customerID)return {status:'inactive'};
    if(simulation instanceof SimulationJournal){
      return recoverSimulation(registry,simulation,actor,confirmationID,job.identity,job.policy,job.timeoutMs,now);
    }
    if(job.busy)return {status:'in_progress'};
    if(job.result&&job.result.status!=='unknown')return {...job.result};
    job.busy=true;
    try{
      // After dispatch even a lost reply may represent a completed operation.
      if(!job.sent){
        if(now()>=job.expiresAt)return {status:'expired'};
        const verifier=createActionDraft(registry,id,binding,{initial:job.request.params,now});
        const resolve=async options=>{
          const current=await job.identity(options);
          return current?.customerID===job.customerID?current:null;
        };
        const check=await verifier.preflight(resolve,job.policy,job.timeoutMs);
        if(check.status!=='eligible'){
          if(check.status!=='unavailable')job.result=check;
          return {...check};
        }
        if(now()>=job.expiresAt)return {status:'expired'};
        if(actor.binding!==binding||actor.customerID!==job.customerID)return {status:'inactive'};
      }
      const method=job.sent?'lookup':'submit';
      job.sent=true;
      const response=MockActionAdapter.prototype[method].call(simulation,job.request);
      job.result=registry.validateResult(id,response);
    }catch{
      if(!job.sent)return {status:'unavailable'};
      job.result={action:id,status:'unknown'};
    }finally{job.busy=false;}
    return {...job.result};
  }
  return Object.freeze({view,reply,preflight,requestConfirmation,respond,executeSimulation});
}

// A fresh process must supply live host callbacks; none are serialized.
export function recoverSimulation(registry,journal,actor,key,identity,policy,timeoutMs=2000,now=Date.now){
  if(!(journal instanceof SimulationJournal))throw TypeError('invalid journal');
  const {customerID,binding}=actor??{};
  const verify=initial=>{
    const verifier=createActionDraft(registry,policy.action,binding,{initial,now});
    return verifier.preflight(async options=>{
      const current=await identity(options);
      return current?.customerID===customerID?current:null;
    },policy,timeoutMs);
  };
  return journal.run(registry,actor,key,policy,verify,now);
}
