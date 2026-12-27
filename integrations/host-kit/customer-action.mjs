// Host-local declarations only. Registration never grants permission to execute.
const fields=new Set(['id','title','description','enabled']);

function validText(value,limit){
  return typeof value==='string'&&value.trim()!==''&&value.isWellFormed()&&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(value)&&Buffer.byteLength(value)<=limit;
}

export function registerActions(definitions){
  if(!Array.isArray(definitions))throw TypeError('expected action definitions');
  const entries=new Map();
  for(const definition of definitions){
    if(!definition||Object.getPrototypeOf(definition)!==Object.prototype||
       !['id','title','description'].every(key=>Object.hasOwn(definition,key))||
       Reflect.ownKeys(definition).some(key=>!fields.has(key)||
         !Object.hasOwn(Object.getOwnPropertyDescriptor(definition,key),'value'))){
      throw TypeError('invalid action definition');
    }
    const {id,title,description}=definition;
    const enabled=Object.hasOwn(definition,'enabled')?definition.enabled:false;
    if(typeof id!=='string'||!/^[a-z][a-z0-9_.-]{0,63}$/.test(id)||entries.has(id)||
       typeof enabled!=='boolean'||!validText(title,128)||!validText(description,512)){
      throw TypeError('invalid or duplicate action capability');
    }
    entries.set(id,Object.freeze({kind:'action',id,title,description,enabled}));
  }
  return Object.freeze({
    list:()=>Array.from(entries.values()),
    findEnabled(id){
      const entry=entries.get(id);
      return entry?.enabled?entry:null;
    }
  });
}
