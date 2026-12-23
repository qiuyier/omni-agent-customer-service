import {registerReads} from '../host-kit/customer-read.mjs';

// Host-owned vocabulary and state labels. The gateway receives only the answer.
const prompt='你想查哪一笔维修？请提供维修单号，例如 R-123。';
const vague=/^(?:请问)?(?:我(?:送修的|的)?(?:设备|手机|电脑)?|这台设备)(?:现在)?(?:修好了吗|修好了没|修到哪了|维修进度怎么样)[？?。]?$/u;
const direct=/^(?:帮我查一下|查一下|请问)?维修单(?:号)?[:：]?\s*(R-[0-9]{1,12})\s*(?:的)?(?:进度|现在修好了吗|修好了吗|修到哪了)[？?。]?$/iu;
const choice=/^(?:维修单(?:号)?[:：]?\s*)?(R-[0-9]{1,12})[。]?$/iu;

// Only the host knows this schema. No customer ID is taken from the message.
export function sqliteRepairRead(db){
  const read=db.prepare('SELECT state FROM repairs WHERE customer=? AND ticket=?');
  return (customerID,number)=>read.get(customerID,number);
}

export function repairProgress({lookup,complete,intentTimeoutMs,readTimeoutMs}){
  return registerReads([repairCapability({lookup,enabled:true})],{complete,intentTimeoutMs,readTimeoutMs}).customerRead;
}

export function repairCapability({lookup,enabled=false}){
  if(typeof lookup!=='function')throw TypeError('repair lookup required');
  return {
    id:'repair.progress',enabled,
    intent:{
      description:'查询本人送修设备的维修进度、是否修好或能否领取。',
      prompt:'请用一条消息说明要查询的维修单，例如“维修单号 R-123 修好了吗？”',
      extract(content){
        const tokens=content.match(/[A-Za-z0-9_-]+/g)??[];
        if(tokens.length!==1||!/^R-[0-9]{1,12}$/i.test(tokens[0]))return {selector:'clarify'};
        return {selector:'reference',reference:tokens[0].toUpperCase()};
      }
    },
    labels:{
      clarify:prompt,not_found:'没有找到你可查看的维修单。',unavailable:'暂时查不到维修进度，请稍后再试。',
      inspecting:'这笔维修单正在检测。',repairing:'这笔维修单正在维修。',ready:'这笔维修单已修好，可以领取。'
    },
    followUp(content){
      const q=content.trim().replace(/[？?。！!]+$/u,'');
      if(/^(?:那|再查下|帮我看看)?另(?:外)?一(?:笔|单|个|台)(?:维修单|设备)?(?:呢)?$/u.test(q))return {selector:'clarify'};
      if(/^(?:再查一下|再查一次|刷新一下|现在呢|刚才那(?:笔|单|台)呢)$/u.test(q))return 'repeat';
      const match=/^(?:那|换成|是|查一下)?(?:维修单(?:号)?[:：]?)?\s*(R-[0-9]{1,12})\s*(?:呢|吧)?$/iu.exec(q);
      return match?{selector:'reference',reference:match[1].toUpperCase()}:null;
    },
    async plan({content,previousExchange}){
      const text=content.trim();
      if(vague.test(text))return {selector:'clarify'};
      let match=direct.exec(text);
      if(!match){
        match=choice.exec(text);
        if(!match)return null;
        const prev=await previousExchange();
        if(prev&&Object.hasOwn(prev,'readContext'))return null;
        if(prev?.answer!==prompt||!vague.test(prev.question.trim()))return null;
      }
      return {selector:'reference',reference:match[1].toUpperCase()};
    },
    async execute({customerID,params},options){
      if(!/^R-[0-9]{1,12}$/.test(params.reference))return {outcome:'unavailable'};
      const row=await lookup(customerID,params.reference,options);
      if(row==null)return {outcome:'not_found'};
      return ['inspecting','repairing','ready'].includes(row.state)
        ? {outcome:'found',state:row.state} : {outcome:'unavailable'};
    }
  };
}
