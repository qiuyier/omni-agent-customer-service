import {randomUUID} from 'node:crypto';

// A local simulation only. The simulated effect and the receipt commit together.
export class SimulationJournal {
  #db;
  #mode;
  constructor(db,mode='success'){
    if(!['success','lost_response','reject','unresolved'].includes(mode))throw TypeError('invalid simulation');
    this.#db=db;
    this.#mode=mode;
    db.exec('PRAGMA busy_timeout=5000');
  }

  confirm(request,target,expires){
    const {key,action,customerID,binding,params}=request;
    this.#db.prepare(`INSERT INTO simulation_jobs(card,action,customer,binding,params,target,expires,mode)
      VALUES(?,?,?,?,?,?,?,?)`).run(key,action,customerID,binding,JSON.stringify(params),target,expires,this.#mode);
  }

  async run(registry,actor,key,policy,verify,now){
    const {customerID,binding}=actor??{};
    if(typeof customerID!=='string'||typeof binding!=='string'||typeof key!=='string'||!key)return {status:'inactive'};
    const read=()=>this.#db.prepare(`SELECT * FROM simulation_jobs
      WHERE card=? AND customer=? AND binding=? AND action=?`).get(key,customerID,binding,policy.action);
    const decode=row=>{
      const result=JSON.parse(row.result);
      return result.action?registry.validateResult(row.action,result):result;
    };
    let committing=false;
    try{
      const row=read();
      if(!row||row.target!==policy.target)return {status:'inactive'};
      if(row.result!==null)return decode(row);
      const check=now()>=row.expires?{status:'expired'}:await verify(JSON.parse(row.params));
      if(actor.customerID!==customerID||actor.binding!==binding)return {status:'inactive'};
      if(check.status==='unavailable')return check;

      // No remote calls while holding the write lock. Always read the winner.
      this.#db.exec('BEGIN IMMEDIATE');
      try{
        const current=read();
        if(current.result!==null){
          this.#db.exec('COMMIT');
          return decode(current);
        }
        let result=now()>=row.expires?{status:'expired'}:check;
        const action=row.action;
        if(result.status==='eligible'){
          switch(row.mode){
            case 'reject':result={action,status:'failed',code:'mock_rejected'};break;
            case 'unresolved':result={action,status:'unknown'};break;
            default:result={action,status:'succeeded',reference:'mock-'+randomUUID()};
          }
          result=registry.validateResult(action,result);
        }
        committing=true;
        if(result.status==='succeeded'){
          this.#db.prepare('INSERT INTO simulation_effects(card,receipt) VALUES(?,?)').run(key,result.reference);
        }
        const write=this.#db.prepare(`UPDATE simulation_jobs SET result=?,finished_at=CURRENT_TIMESTAMP
          WHERE card=? AND result IS NULL`).run(JSON.stringify(result),key);
        if(write.changes!==1)throw Error('simulation conflict');
        this.#db.exec('COMMIT');
        if(row.mode==='lost_response'&&result.status==='succeeded')return {action,status:'unknown'};
        return result;
      }catch(error){
        try{this.#db.exec('ROLLBACK');}catch{}
        throw error;
      }
    }catch{
      return committing?{action:policy.action,status:'unknown'}:{status:'unavailable'};
    }
  }
}
