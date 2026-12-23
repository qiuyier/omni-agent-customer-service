// Never log arbitrary error objects, provider text, addresses or request headers.
const failures=new WeakMap();
// One signal per classification. Snapshot even if the deadline wins the race
// before fetch reports an error. Never retain the response or abort reason.
const progress=new WeakMap();
export function intentResponse(signal){
  const trace=progress.get(signal);
  return trace&&{...trace,aborted:signal.aborted===true};
}
const categories=new Map();
for(const [category,codes] of Object.entries({
  dns:['ENOTFOUND','EAI_AGAIN'],
  connect:['ECONNREFUSED','ENETUNREACH','EHOSTUNREACH','UND_ERR_CONNECT_TIMEOUT'],
  socket:['ECONNRESET','EPIPE','UND_ERR_SOCKET','ECONNABORTED'],
  tls:['ERR_TLS_CERT_ALTNAME_INVALID','CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY','SELF_SIGNED_CERT_IN_CHAIN','ERR_SSL_WRONG_VERSION_NUMBER'],
  timeout:['ETIMEDOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','ABORT_ERR']
}))for(const code of codes)categories.set(code,category);

function transport(error){
  const cause=error?.cause??error;
  const errors=Array.isArray(cause?.errors)?[cause,...cause.errors]:[cause];
  for(const item of errors){
    const code=item?.code;
    if(categories.has(code))return {category:categories.get(code),code};
  }
  return {category:'unknown'};
}

// Only allow diagnostics created by this adapter into the audit event.
export function intentDiagnostic(error){
  return failures.get(error)??{stage:'callback',category:'unknown'};
}

// Server-side only. The endpoint is the complete Chat Completions URL.
export function intentModel({endpoint,model,apiKey,thinking},send=fetch){
  if(thinking!==undefined&&!['enabled','disabled'].includes(thinking))throw TypeError('invalid intent thinking mode');
  const url=new URL(endpoint);
  if(url.protocol!=='https:'||url.username||url.password||!model||!apiKey||/[\r\n]/.test(apiKey)){
    throw TypeError('invalid intent model configuration');
  }
  return async (messages,{signal})=>{
    let stage='request',status;
    const start=performance.now();
    const elapsed=()=>Math.floor(performance.now()-start);
    const trace={headers_ms:null,body_ms:null,json_ms:null,validated_ms:null};
    if(signal)progress.set(signal,trace);
    try{
      const response=await send(url,{
        method:'POST',signal,redirect:'error',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+apiKey},
        body:JSON.stringify({model,messages,stream:false,thinking:thinking===undefined?undefined:{type:thinking}})
      });
      if(Number.isInteger(response.status)&&response.status>=100&&response.status<=599)status=response.status;
      trace.headers_ms=elapsed();
      if(status!==undefined)trace.status=status;
      stage='http';
      if(!response.ok)throw Error();
      stage='body';
      const chunks=[];
      let bytes=0;
      for await(const chunk of response.body){
        bytes+=chunk.length;
        if(bytes>65536){stage='size';throw Error();}
        chunks.push(chunk);
      }
      trace.body_ms=elapsed();
      stage='json';
      const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      trace.json_ms=elapsed();
      stage='schema';
      const choices=data?.choices;
      if(!Array.isArray(choices)||choices.length!==1||choices[0]?.finish_reason!=='stop'||
         choices[0].message?.tool_calls?.length||typeof choices[0].message?.content!=='string')throw Error();
      trace.validated_ms=elapsed();
      const usage=data.usage;
      if(usage&&Number.isSafeInteger(usage.prompt_tokens)&&usage.prompt_tokens>=0&&
          Number.isSafeInteger(usage.completion_tokens)&&usage.completion_tokens>=0){
        trace.input_tokens=usage.prompt_tokens;
        trace.output_tokens=usage.completion_tokens;
        const hit=usage.prompt_cache_hit_tokens??usage.prompt_tokens_details?.cached_tokens;
        if(Number.isSafeInteger(hit)&&hit>=0&&hit<=usage.prompt_tokens)trace.cached_tokens=hit;
      }
      return choices[0].message.content;
    }catch(error){
      const failure=Error('intent model unavailable');
      const detail=signal?.aborted?{category:'aborted'}:stage==='request'||stage==='body'?transport(error):{category:stage==='http'?'http':'invalid_response'};
      failures.set(failure,{stage,...detail,...(status===undefined?{}:{status})});
      throw failure;
    }
  };
}
