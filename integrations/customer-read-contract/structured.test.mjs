import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {registerReads} from '../host-kit/customer-read.mjs';

const cases=JSON.parse(readFileSync(new URL('./structured-cases.json',import.meta.url),'utf8'));
test('Node: typed selectors, owner binding and result allowlist',async()=>{
  for(const [params,result,kind,text,count,latest=true] of cases){
    const calls=[];
    const {customerRead}=registerReads([{
      id:'fixture',enabled:true,latest,
      labels:{clarify:'which',ready:'ok',unavailable:'retry',not_found:'missing'},
      plan:input=>{assert.equal('customerID' in input,false);return params;},
      execute:input=>{calls.push(input);return result;}
    }]);
    const run=()=>customerRead({customerID:'owner',content:'private question'});
    if(kind==='reject')await assert.rejects(run,/invalid read selector/);
    else assert.deepEqual(await run(),{kind,text});
    assert.deepEqual(calls,count?[{customerID:'owner',params}]:[]);
  }
});
test('PHP: same selector and result cases',()=>{
  execFileSync('php',[fileURLToPath(new URL('./structured-test.php',import.meta.url))],{timeout:5000});
});
