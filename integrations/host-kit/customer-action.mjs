// Host-local declarations only. Registration never grants permission to execute.
const fields=new Set(['id','title','description','enabled','parameters']);

function validText(value,limit){
  return typeof value==='string'&&value.trim()!==''&&value.isWellFormed()&&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(value)&&Buffer.byteLength(value)<=limit;
}

function checkRecord(value,allowed){
  if(!value||Object.getPrototypeOf(value)!==Object.prototype||
     Reflect.ownKeys(value).some(key=>!allowed.has(key)||
       !Object.hasOwn(Object.getOwnPropertyDescriptor(value,key),'value'))){
    throw TypeError('invalid action fields');
  }
}

function schema(parameters){
  if(!Array.isArray(parameters)||parameters.length>32)throw TypeError('invalid action parameters');
  const names=new Set(['constructor','prototype','customer_id','user_id','uid','actor_id','confirmed']);
  return Object.freeze(Array.from(parameters,p=>{
    checkRecord(p,new Set(['name','type','required','choices']));
    const {name,type}=p;
    const required=Object.hasOwn(p,'required')?p.required:true;
    if(typeof name!=='string'||!/^[a-z][a-z0-9_]{0,63}$/.test(name)||names.has(name)||
       !['string','integer','boolean','enum'].includes(type)||typeof required!=='boolean'||
       (type==='enum')!==Object.hasOwn(p,'choices'))throw TypeError('invalid action parameter');
    names.add(name);
    const field={name,type,required};
    if(type==='enum'){
      const values=p.choices;
      if(!Array.isArray(values)||!values.length||values.length>32||
         new Set(values).size!==values.length||Array.from(values).some(v=>!validText(v,128))){
        throw TypeError('invalid action choices');
      }
      field.choices=Object.freeze([...values]);
    }
    return Object.freeze(field);
  }));
}

function validValue(field,value){
  switch(field.type){
    case 'string':return validText(value,512);
    case 'integer':return Number.isSafeInteger(value);
    case 'boolean':return typeof value==='boolean';
    case 'enum':return field.choices.includes(value);
  }
}

const resultFields=new Map([
  ['awaiting_confirmation',null],['pending','reference'],['succeeded','reference'],
  ['failed','code'],['unknown',null]
]);

export function registerActions(definitions){
  if(!Array.isArray(definitions))throw TypeError('expected action definitions');
  const entries=new Map();
  for(const definition of definitions){
    checkRecord(definition,fields);
    if(!['id','title','description'].every(key=>Object.hasOwn(definition,key)))throw TypeError('invalid action definition');
    const {id,title,description}=definition;
    const enabled=Object.hasOwn(definition,'enabled')?definition.enabled:false;
    if(typeof id!=='string'||!/^[a-z][a-z0-9_.-]{0,63}$/.test(id)||entries.has(id)||
       typeof enabled!=='boolean'||!validText(title,128)||!validText(description,512)){
      throw TypeError('invalid or duplicate action capability');
    }
    const entry={kind:'action',id,title,description,enabled};
    if(Object.hasOwn(definition,'parameters'))entry.parameters=schema(definition.parameters);
    entries.set(id,Object.freeze(entry));
  }
  function enabledEntry(id){
    const entry=entries.get(id);
    if(!entry?.enabled)throw TypeError('action unavailable');
    return entry;
  }
  return Object.freeze({
    prepare(id,input){
      const entry=enabledEntry(id);
      const fields=entry.parameters??[];
      checkRecord(input,new Set(fields.map(p=>p.name)));
      const params={},missing=[];
      for(const field of fields){
        const key=field.name;
        if(!Object.hasOwn(input,key)){
          if(field.required)missing.push(key);
        }else{
          if(!validValue(field,input[key]))throw TypeError('invalid action value');
          params[key]=input[key];
        }
      }
      return {action:id,status:missing.length?'missing_parameters':'ready',params,missing};
    },
    validateResult(id,result){
      enabledEntry(id);
      checkRecord(result,new Set(['action','status','reference','code']));
      const {action,status}=result;
      const field=resultFields.get(status);
      if(action!==id||field===undefined||!Object.hasOwn(result,'action')||!Object.hasOwn(result,'status')||
         Reflect.ownKeys(result).length!==(field?3:2)||
         (field&&(!Object.hasOwn(result,field)||typeof result[field]!=='string'||
          !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(result[field])))){
        throw TypeError('invalid action result');
      }
      return field?{action,status,[field]:result[field]}:{action,status};
    },
    list:()=>Array.from(entries.values()),
    findEnabled(id){
      const entry=entries.get(id);
      return entry?.enabled?entry:null;
    }
  });
}
