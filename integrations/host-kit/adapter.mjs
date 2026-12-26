// Reusable local reverse-proxy adapter. Identity providers must authenticate
// existing business sessions; no customer/staff identity comes from request bodies.
import http from 'node:http';
import {replyText} from './customer-read.mjs';
import {randomBytes, createHash, createHmac} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const assets = fileURLToPath(new URL('../../internal/webchat/ui/', import.meta.url));
const cookieName = 'standalone_login';
const digest = value => createHash('sha256').update(value).digest('hex');

class HostFailure extends Error {}
const failure = (status,code) => Object.assign(new HostFailure(code),{status,code});
const routes = new Map([['/','index.html'],['/chat/','index.html'],['/assets/app.js','assets/app.js'],['/assets/app.css','assets/app.css']]);

async function boundedBody(stream, limit) {
  let size=0;const chunks=[];
  for await (const data of stream) {size+=data.length;if(size>limit)throw failure(413,'request_too_large');chunks.push(data);}
  return Buffer.concat(chunks);
}
function strictObject(value, fields) {
  if(!value || Array.isArray(value) || typeof value!=='object' || Object.keys(value).some(k=>!fields.includes(k)))throw failure(400,'invalid_request');
  return value;
}
export async function startAdapter({gatewayOrigin,hostSecret,now=Date.now,storage='memory',replyMode='fake',agents=[],port=0,identity, demoAccounts,customerRead}) {
  if(customerRead!==undefined && (typeof customerRead!=='function'||demoAccounts!==undefined))throw Error('authenticated customer read binding required');
  const demo=demoAccounts!==undefined;
  if(demo&&identity)throw Error('demo and real identity cannot be combined');
  if(!demo&&(!identity||typeof identity.customer!=='function'||(agents.length&&typeof identity.staff!=='function')))throw Error('identity provider required');
  const users=demoAccounts||{};
  function validIdentity(value){return value&&typeof value.id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value.id)&&typeof value.sessionID==='string'&&value.sessionID.length>=16&&value.sessionID.length<=512&&Number.isFinite(value.expiresAt)&&value.expiresAt>now();}
  async function verified(kind,req){
    try{const value=await identity[kind](req);return validIdentity(value)?{id:value.id,sessionID:value.sessionID,expiresAt:value.expiresAt,name:typeof value.name==='string'?value.name.slice(0,80):value.id}:null;}
    catch{throw failure(503,'authentication_unavailable');}
  }
  const sameIdentity=(a,b)=>!!b&&a.id===b.id&&a.sessionID===b.sessionID;

  if(!['fake','ai'].includes(replyMode)||!['memory','postgres'].includes(storage)||!Number.isInteger(port)||port<0||port>65535)throw Error('invalid trusted local host configuration');
  if(!Array.isArray(agents)||agents.length>32||agents.some(a=>!a||!['string'].includes(typeof a.id)||!a.id||!a.name||!/^[A-Za-z0-9_-]{32,128}$/.test(a.secret)||a.secret===hostSecret)||new Set(agents.map(a=>a.id)).size!==agents.length||new Set(agents.map(a=>a.secret)).size!==agents.length)throw Error('invalid trusted agents');
  const metadata={demo,storage,reply_mode:replyMode,human_enabled:agents.length>0,new_consultation_enabled:true};
  const deskSessions=new Map();
  const deskCookie='standalone_desk';
  const deskLogin=req=>{const cookies=(req.headers.cookie||'').split(';').map(v=>v.trim()).filter(v=>v.startsWith(deskCookie+'='));if(cookies.length!==1)return null;const raw=cookies[0].slice(deskCookie.length+1);if(!/^[A-Za-z0-9_-]{43}$/.test(raw))return null;const key=digest(raw),s=deskSessions.get(key);return s&&s.expires>now()?{key,...s}:null;};
  const upstream=new URL(gatewayOrigin);
  if(upstream.protocol!=='http:'||upstream.hostname!=='127.0.0.1'||!upstream.port||upstream.pathname!=='/'||upstream.search||upstream.hash||upstream.username||upstream.password)throw Error('private loopback gateway required');
  if(!/^[A-Za-z0-9_-]{32,128}$/.test(hostSecret)||hostSecret.startsWith('chat_'))throw Error('independent host credential required');
  const sessions=new Map();let origin,active=0,loginIssues=0,loginWindow=now();
  // Order validated sends, not lookup completion times. Only the gate is
  // shared: login state and the saved reference stay private to each session.
  const sends=new Map();
  async function enterSend(conversation){
    const queue=sends.get(conversation)??{size:0,tail:null};
    // Leave capacity for other customers, history, handoff and logout.
    if(queue.size>=8)throw failure(429,'busy');
    const previous=queue.tail;
    let release;
    queue.tail=new Promise(resolve=>{release=resolve;});
    queue.size++;
    sends.set(conversation,queue);
    if(previous)await previous;
    return ()=>{
      if(--queue.size===0)sends.delete(conversation);
      release();
    };
  }
  const respond=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(data===undefined?'':JSON.stringify(data));};
  async function loginSession(req) {
    for(const [key,s] of sessions)if(s.expires<=now())sessions.delete(key);
    if(!demo){
      const principal=await verified('customer',req);if(!principal)return null;
      const key=digest('customer:'+principal.sessionID),existing=sessions.get(key);
      if(existing&&existing.user.id!==principal.id)throw failure(401,'identity_changed');
      if(!existing){if(sessions.size>=128)throw failure(429,'session_limit');sessions.set(key,{user:{id:principal.id,display_name:principal.name||principal.id},expires:principal.expiresAt,cap:null,minting:false,issues:0});}
      const value=sessions.get(key);value.expires=Math.min(value.expires,principal.expiresAt);
      return {key,value,principal,req};
    }
    const cookies=(req.headers.cookie||'').split(';').map(v=>v.trim()).filter(v=>v.startsWith(cookieName+'='));
    if(cookies.length!==1)return null;
    const token=cookies[0].slice(cookieName.length+1);
    if(!/^[A-Za-z0-9_-]{43}$/.test(token))return null;
    const key=digest(token),value=sessions.get(key);
    return value?{key,value}:null;
  }
  async function current(login) {
    if(!login||sessions.get(login.key)!==login.value||login.value.expires<=now())return false;
    if(demo)return true;
    const valid=sameIdentity(login.principal,await verified('customer',login.req));
    if(!valid)sessions.delete(login.key);return valid;
  }
  async function staffLogin(req){
    if(demo)return deskLogin(req);
    const principal=await verified('staff',req);if(!principal)return null;
    const agent=agents.find(a=>a.id===principal.id);return agent?{agent,principal,expires:principal.expiresAt}:null;
  }
  async function staffCurrent(login,req){return demo?deskSessions.get(login.key)?.agent===login.agent&&login.expires>now():sameIdentity(login.principal,await verified('staff',req))&&login.expires>now();}
  async function remote(path,method,token,body,proof) {
    let response;
    try {
      // AI gateway budget is 110s; the business proxy must outlive it.
      const timeout=replyMode==='ai'&&path==='/chat/v1/messages'&&method==='POST'?120000:15000;
      response=await fetch(upstream.origin+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',...(proof?{'X-Omni-Reply-Proof':proof}:{})},body:body===undefined?undefined:JSON.stringify(body),redirect:'manual',signal:AbortSignal.timeout(timeout)});
      if(!response.headers.get('content-type')?.startsWith('application/json'))throw Error('invalid type');
      const data=JSON.parse((await boundedBody(response.body,1<<20)).toString());
      if(![200,201].includes(response.status))throw failure([400,401,403,409,412,429,503,504].includes(response.status)?response.status:502,'gateway_unavailable');
      return data;
    }catch(e){if(e.code==='gateway_unavailable')throw e;throw failure(502,'gateway_unavailable');}
  }
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if(active>=16){respond(res,429,{code:'busy'});return;}active++;
    let leaveSend;
    try {
      const count=name=>req.rawHeaders.filter((_,i)=>i%2===0&&req.rawHeaders[i].toLowerCase()===name).length;
      if(req.headers.host!==new URL(origin).host||count('host')!==1||req.headers['sec-fetch-site']==='cross-site'||count('origin')>1||(req.headers.origin&&req.headers.origin!==origin))throw failure(403,'request_not_allowed');
      if(!req.url.startsWith('/')||req.url.includes('?')||req.url.includes('%')||req.url.includes('#'))throw failure(400,'invalid_path');
      if(req.method==='POST'&&(req.headers.origin!==origin))throw failure(403,'origin_required');
      if(req.method==='POST'&&(count('content-type')!==1||req.headers['content-type'].split(';')[0].trim()!=='application/json'))throw failure(415,'json_required');
      const url=req.url;
      if(demo&&req.method==='GET'&&(routes.has(url)||(url==='/desk/'&&agents.length))) {
        const data=await readFile(assets+(routes.get(url)||'index.html'));
        res.writeHead(200,{'Content-Type':url.endsWith('.js')?'text/javascript':url.endsWith('.css')?'text/css':'text/html; charset=utf-8'});res.end(data);return;
      }
      const allowed={'/host/me':['GET'],'/demo/login':['POST'],'/demo/logout':['POST'],'/host/chat-session':['POST'],'/chat/v1/messages':['GET','POST'],'/chat/v1/consultations':['POST'],'/chat/v1/previous-consultation':['GET'],...(agents.length?{'/chat/v1/handoff':['POST'],'/desk/me':['GET'],'/desk/login':['POST'],'/desk/logout':['POST'],'/desk/queue':['GET'],'/desk/search':['POST'],'/desk/action':['POST']}:{})};
      allowed['/chat/v1/message-receipt']=['POST'];
      if(!demo)for(const route of ['/demo/login','/demo/logout','/desk/login','/desk/logout'])delete allowed[route];
      if(!Object.hasOwn(allowed,url))throw failure(404,'not_found');
      if(!allowed[url].includes(req.method))throw failure(405,'method_not_allowed');
      let body;
      if(req.method==='POST') {try{body=JSON.parse((await boundedBody(req,32768)).toString());}catch(e){if(e.status)throw e;throw failure(400,'invalid_request');}}
      const login=url.startsWith('/desk/')?null:await loginSession(req);
      if(url.startsWith('/desk/')) {
        const currentDesk=await staffLogin(req);
        if(url==='/desk/me'){respond(res,200,{agent:currentDesk?{id:currentDesk.agent.id,name:currentDesk.agent.name}:null,accounts:demo?agents.map(a=>({id:a.id,name:a.name})):[]});return;}
        if(url==='/desk/login'){
          strictObject(body,['account']);const agent=agents.find(a=>a.id===body.account);if(!agent)throw failure(400,'invalid_request');
          for(const [k,v] of deskSessions)if(v.expires<=now())deskSessions.delete(k);
          if(now()-loginWindow>=3600000){loginWindow=now();loginIssues=0;}if(++loginIssues>128||deskSessions.size>=128)throw failure(429,'login_limit');
          if(currentDesk)deskSessions.delete(currentDesk.key);const raw=randomBytes(32).toString('base64url');deskSessions.set(digest(raw),{agent,expires:now()+1800000});
          res.setHeader('Set-Cookie',`${deskCookie}=${raw}; Path=/; HttpOnly; SameSite=Strict; Max-Age=1800`);respond(res,200,{agent:{id:agent.id,name:agent.name}});return;
        }
        if(url==='/desk/logout'){strictObject(body,[]);if(currentDesk)deskSessions.delete(currentDesk.key);res.setHeader('Set-Cookie',`${deskCookie}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);respond(res,204);return;}
        if(!currentDesk)throw failure(401,'desk_login_required');
        if(url==='/desk/action'){
          strictObject(body,['conversation_id','action','revision','event_id','content','message_ids','expected_agent_id','before_message_id','after_message_id','from_message_id']);
          // A stale browser tab must not acknowledge messages as a different staff member.
          if(body.action==='read'&&body.expected_agent_id!==currentDesk.agent.id)throw failure(409,'desk_identity_changed');
          const {expected_agent_id,...forward}=body;body=forward;
        }
        if(url==='/desk/search'){
          strictObject(body,['keyword','conversation_id','status','after','expected_agent_id']);
          if(body.expected_agent_id!==currentDesk.agent.id)throw failure(409,'desk_identity_changed');
          const {expected_agent_id,...forward}=body;body=forward;
        }
        const result=await remote(url==='/desk/search'?'/internal/chat/desk/search':url==='/desk/queue'?'/internal/chat/desk/queue':'/internal/chat/desk/action',req.method,currentDesk.agent.secret,body);
        if(!await staffCurrent(currentDesk,req))throw failure(401,'desk_login_required');
        respond(res,200,result);return;
      }
      if(url==='/host/me'){respond(res,200,{user:login?.value.user||null,...metadata});return;}
      if(url==='/demo/login') {
        strictObject(body,['account']);if(typeof body.account!=='string'||!Object.hasOwn(users,body.account))throw failure(400,'unknown_demo_account');
        if(now()-loginWindow>=3600000){loginWindow=now();loginIssues=0;}
        if(++loginIssues>128||sessions.size>=128)throw failure(429,'login_limit');
        if(login)sessions.delete(login.key);
        const raw=randomBytes(32).toString('base64url');
        sessions.set(digest(raw),{user:users[body.account],expires:now()+1800000,cap:null,minting:false,issues:0});
        res.setHeader('Set-Cookie',`${cookieName}=${raw}; Path=/; HttpOnly; SameSite=Strict; Max-Age=1800`);
        respond(res,200,{user:users[body.account],...metadata});return;
      }
      if(url==='/demo/logout') {
        strictObject(body,[]);if(login)sessions.delete(login.key);
        res.setHeader('Set-Cookie',`${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);respond(res,204);return;
      }
      if(!await current(login))throw failure(401,'host_login_required');
      const s=login.value;
      if(url==='/host/chat-session') {
        strictObject(body,[]);
        if(s.cap&&Date.parse(s.cap.expires_at)>now()+30000){respond(res,200,{...s.cap,user:s.user,...metadata});return;}
        if(s.minting||s.issues>=32)throw failure(429,'session_limit');
        s.minting=true;s.issues++;
        try {
          const cap=await remote('/internal/chat/sessions','POST',hostSecret,{customer_id:s.user.id});
          if(!await current(login))throw failure(401,'host_login_required');
          strictObject(cap,['access_token','expires_at','conversation_id']);
          const expires=Date.parse(cap.expires_at);
          if(!/^chat_[A-Za-z0-9_-]{43}$/.test(cap.access_token)||!/^wbc_[a-f0-9]{64}$/.test(cap.conversation_id)||!Number.isFinite(expires)||expires<=now()||expires>now()+600000)throw failure(502,'gateway_unavailable');
          s.cap={...cap,expires_at:new Date(Math.min(expires,s.expires)).toISOString()};
          respond(res,200,{...s.cap,user:s.user,...metadata});return;
        } finally {s.minting=false;}
      }
      if(count('authorization')!==1||!s.cap||Date.parse(s.cap.expires_at)<=now()||req.headers.authorization!=='Bearer '+s.cap.access_token)throw failure(401,'chat_session_required');
      const cap=s.cap;
      if(url==='/chat/v1/consultations'||url==='/chat/v1/previous-consultation'){
        if(req.method==='POST')strictObject(body,[]);
        let result;
        try{result=await remote(url,req.method,cap.access_token,body);}
        catch(e){if(e.status===401&&s.cap===cap)s.cap=null;throw e;}
        if(!await current(login)||s.cap!==cap)throw failure(401,'chat_session_required');
        // Only this old capability is invalidated. The next host exchange
        // resolves the persisted latest round, including after a lost response.
        if(url==='/chat/v1/consultations')s.cap=null;
        respond(res,200,result);return;
      }
      if(url==='/chat/v1/handoff'){
        strictObject(body,[]);const result=await remote(url,'POST',cap.access_token,{});
        if(!await current(login)||s.cap!==cap)throw failure(401,'chat_session_required');respond(res,200,result);return;
      }
      if(req.method==='POST') {
        strictObject(body,['event_id','content']);
        if(typeof body.event_id!=='string'||typeof body.content!=='string'||!body.content.trim()||Buffer.byteLength(body.content)>4000)throw failure(400,'invalid_request');
      }
      let data,pendingRead;
      try {
        let proof;
        if(customerRead && req.method==='POST' && url==='/chat/v1/messages'){
          if(!/^[A-Za-z0-9_-]{1,128}$/.test(body.event_id))throw failure(400,'invalid_request');
          const check=async()=>{if(!await current(login)||s.cap!==cap||Date.parse(cap.expires_at)<=now())throw failure(401,'chat_session_required');};
          leaveSend=await enterSend(cap.conversation_id);
          if(res.destroyed)return;
          await check();
          const previousExchange=async()=>{
            await check();
            const h=await remote(url,'GET',cap.access_token);
            await check();
            if(h.status!=='bot_active'||h.conversation_id!==cap.conversation_id||!Array.isArray(h.messages))return null;
            const [q,a]=h.messages.slice(-2);
            if(q?.role!=='customer'||!q.id||a?.role!=='bot'||a.reply_to_message_id!==q.id)return null;
            const last=s.lastRead;
            const valid=last&&last.binding===digest(cap.access_token)&&last.until>now()&&last.question===q.id&&last.reply===a.id&&last.answer===digest(a.content);
            return {question:q.content,answer:a.content,readContext:valid?last.context:null};
          };
          const receipt=await remote('/chat/v1/message-receipt','POST',cap.access_token,body);
          await check();
          if(receipt?.conversation_id!==cap.conversation_id||receipt.event_id!==body.event_id||
             typeof receipt.read_allowed!=='boolean'||typeof receipt.accepted!=='boolean'||
             (receipt.read_allowed&&receipt.accepted&&receipt.retry_allowed!==true)){
            throw failure(503,'read_preflight_unavailable');
          }
          let answer=null;
          if(receipt.read_allowed){
            try{
              answer=replyText(await customerRead({customerID:s.user.id,content:body.content,previousExchange,checkSession:check,
                rememberRead:context=>{pendingRead=context;}}));
            }catch(error){
              await check();
              if(error instanceof HostFailure)throw error;
              throw failure(503,'read_unavailable');
            }
          }
          await check();
          if(answer!==null){
            const mac=createHmac('sha256',createHash('sha256').update(hostSecret).digest()).update('omni-host-reply-v1');
            for(const value of [cap.access_token,body.event_id,body.content,answer])mac.update(createHash('sha256').update(value).digest());
            proof=mac.digest('hex');body={...body,host_reply:answer};
          }
        }
        data=await remote(url,req.method,cap.access_token,body,proof);
      }
      catch(e){if(e.status===401&&s.cap===cap)s.cap=null;throw e;}
      // Logout cannot undo an admitted send, but must suppress its late response.
      if(!await current(login)||s.cap!==cap||Date.parse(cap.expires_at)<=now())throw failure(401,'chat_session_required');
      if(pendingRead&&body.host_reply&&data.outcome==='replied'&&data.conversation_id===cap.conversation_id&&data.message_id&&data.reply_message_id){
        s.lastRead={binding:digest(cap.access_token),until:Math.min(now()+300000,Date.parse(cap.expires_at)),question:data.message_id,reply:data.reply_message_id,
          answer:digest(body.host_reply),context:pendingRead};
      }
      respond(res,200,data);
    }catch(e){if(!res.headersSent)respond(res,e.status||500,{code:e.code||'internal_error'});else res.end();}
    finally{leaveSend?.();active--;}
  });
  server.requestTimeout=20000;server.headersTimeout=5000;server.keepAliveTimeout=5000;server.maxHeadersCount=64;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  origin=`http://127.0.0.1:${server.address().port}`;
  return {origin,close:async()=>{sessions.clear();deskSessions.clear();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
