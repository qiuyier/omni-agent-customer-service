// Server-side only. The endpoint is the complete Chat Completions URL.
export function intentModel({endpoint,model,apiKey},send=fetch){
  const url=new URL(endpoint);
  if(url.protocol!=='https:'||url.username||url.password||!model||!apiKey||/[\r\n]/.test(apiKey)){
    throw TypeError('invalid intent model configuration');
  }
  return async (messages,{signal})=>{
    const response=await send(url,{
      method:'POST',signal,redirect:'error',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+apiKey},
      body:JSON.stringify({model,messages,stream:false})
    });
    if(!response.ok)throw Error('intent model unavailable');
    const chunks=[];
    let bytes=0;
    for await(const chunk of response.body){
      bytes+=chunk.length;
      if(bytes>65536)throw Error('invalid intent response');
      chunks.push(chunk);
    }
    const {choices}=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!Array.isArray(choices)||choices.length!==1||choices[0].finish_reason!=='stop'||choices[0].message.tool_calls?.length){
      throw Error('invalid intent response');
    }
    return choices[0].message.content;
  };
}
