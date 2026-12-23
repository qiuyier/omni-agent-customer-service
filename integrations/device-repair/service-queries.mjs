import {registerReads} from '../host-kit/customer-read.mjs';
import {repairCapability} from './customer-read.mjs';

// Example host combining independent order and workshop services. No shared schema.
const definitions=[
  ['shipping','发货',['发货','寄出','寄走','出库'],'(?:发货|寄出|寄走|出库)(?:了吗|了没|状态|进度|呢)?',
    {pending:'这笔订单尚未发货。',shipped:'这笔订单已发货。'}],
  ['refund','退款',['退款','退钱','退费'],'退款(?:进度|状态|成功了吗|怎么样了|呢)',
    {processing:'退款正在处理中。',refunded:'订单显示已退款。',none:'订单未显示正在退款或已退款。'}],
  ['delivery','配送',['物流','配送','快递','包裹'],'(?:物流|配送|快递|包裹)(?:进度|状态|到哪了|怎么样了|呢)?',
    {pending:'暂未发出。',sent:'已发出，暂不提供实时轨迹。',received:'订单显示已收货。'}]
];

function orderCapability([key,title,topic,question,states],lookup,enabled){
  if(enabled&&typeof lookup!=='function')throw TypeError('order lookup required');
  const direct=new RegExp('^(?:请问|那|我的|查一下)?(?:订单(?:号)?[:：#]?\\s*([A-Za-z0-9_-]{1,32})?)?\\s*的?'+question+'[？?。！!]*$','u');
  return {
    id:'order.'+key,enabled,topic,
    pairAliases:{shipping:['交给承运方'],refund:['钱退回','退回的款项'],delivery:['派送']}[key],
    labels:{...states,clarify:'请提供要查询'+title+'进度的订单号。',not_found:'没有找到你可查看的订单记录。',
      unavailable:'暂时无法确认'+title+'状态，请稍后再试。'},
    intent:{
      description:'只查本人已有订单的'+title+'状态，不执行修改或查询实时轨迹。',
      extract(content){
        const match=/订单(?:号)?[:：#]?\s*([A-Za-z0-9_-]{1,32})(?![A-Za-z0-9_-])/u.exec(content);
        return match&&content.match(/[A-Za-z0-9_-]+/g)?.length===1
          ? {selector:'reference',reference:match[1]}:{selector:'clarify'};
      }
    },
    plan({content,corrected}){
      const text=content.trim();
      const match=direct.exec(corrected&&key==='refund'?text.replace(/退款$/u,'退款进度'):text);
      if(!match)return null;
      return match[1]?{selector:'reference',reference:match[1]}:{selector:'clarify'};
    },
    followUp(content){
      const q=content.trim().replace(/[？?。！!]+$/u,'');
      if(/^(?:再查一下|再查一次|刷新一下|现在呢|刚才那笔呢)$/u.test(q))return 'repeat';
      if(/^(?:那)?另(?:外)?一(?:笔|单)(?:呢)?$/u.test(q))return {selector:'clarify'};
      const match=/^(?:那|换成|是)?(?:订单号[:：#]?)?\s*([A-Za-z0-9_-]{1,32})\s*(?:呢|吧)?$/u.exec(q);
      return match&&/\d/.test(match[1])?{selector:'reference',reference:match[1]}:null;
    },
    async execute({customerID,params},options){
      const row=await lookup(customerID,params.reference,options);
      if(row==null)return {outcome:'not_found'};
      return typeof row.state==='string'&&Object.hasOwn(states,row.state)
        ? {outcome:'found',state:row.state}:{outcome:'unavailable'};
    }
  };
}

export function serviceQueries(lookups,options){
  const capabilities=definitions.map(def=>orderCapability(def,lookups[def[0]],Object.hasOwn(lookups,def[0])));
  if(Object.hasOwn(lookups,'repair')){
    const repair=repairCapability({enabled:true,lookup:lookups.repair});
    capabilities.push({...repair,
      pairAliases:['检修'],
      topic:['维修进度','送修','修好','修到','维修呢'],
      plan(input){
        const text=input.content.trim();
        if(/^(?:那)?维修(?:进度)?呢[？?。]*$/u.test(text)||(input.corrected&&text==='维修进度')){
          return {selector:'clarify'};
        }
        return repair.plan(input);
      }});
  }
  return registerReads(capabilities,options);
}
