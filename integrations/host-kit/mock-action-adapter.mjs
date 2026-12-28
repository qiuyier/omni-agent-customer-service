import {randomUUID} from 'node:crypto';

// In-memory test double. No transport, database or host write callback.
export class MockActionAdapter {
  #receipts=new Map();
  #mode;
  #calls=0;

  constructor(mode='success'){
    if(!['success','reject','lost_response','unresolved'].includes(mode))throw TypeError('invalid simulation');
    this.#mode=mode;
  }
  get submissions(){return this.#calls;}
  get effects(){return [...this.#receipts.values()].filter(row=>row.result.status==='succeeded').length;}

  lookup(request){
    const row=this.#receipts.get(request.key);
    if(!row||row.input!==JSON.stringify(request))return {action:request.action,status:'unknown'};
    return {...row.result};
  }

  submit(request){
    this.#calls++;
    if(this.#receipts.has(request.key))return this.lookup(request);
    const {action}=request;
    let result;
    switch(this.#mode){
      case 'reject':result={action,status:'failed',code:'mock_rejected'};break;
      case 'unresolved':result={action,status:'unknown'};break;
      default:result={action,status:'succeeded',reference:'mock-'+randomUUID()};
    }
    this.#receipts.set(request.key,{input:JSON.stringify(request),result});
    if(this.#mode==='lost_response')throw Error('simulated response loss');
    return {...result};
  }
}
