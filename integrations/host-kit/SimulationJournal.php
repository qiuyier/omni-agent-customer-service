<?php
declare(strict_types=1);
namespace OmniChat;

// Local simulation only. Use a dedicated PDO connection, not a host database.
final class SimulationJournal
{
    private \PDO $db;
    private string $mode;

    public function __construct(\PDO $db,string $mode='success')
    {
        if ($db->getAttribute(\PDO::ATTR_DRIVER_NAME)!=='sqlite' ||
            !in_array($mode,['success','lost_response','reject','unresolved'],true)) {
            throw new \InvalidArgumentException('invalid simulation');
        }
        $this->db=$db;
        $this->mode=$mode;
        $db->setAttribute(\PDO::ATTR_ERRMODE,\PDO::ERRMODE_EXCEPTION);
        $db->exec('PRAGMA busy_timeout=5000');
    }

    public function confirm(array $request,string $target,int $expires): void
    {
        $this->db->prepare('INSERT INTO simulation_jobs(card,action,customer,binding,params,target,expires,mode)
            VALUES(?,?,?,?,?,?,?,?)')->execute([$request['key'],$request['action'],$request['customerID'],
                $request['binding'],json_encode($request['params'],JSON_THROW_ON_ERROR),$target,$expires,$this->mode]);
    }

    private static function decode(CustomerAction $registry,array $row): array
    {
        $result=json_decode($row['result'],true,16,JSON_THROW_ON_ERROR);
        return isset($result['action'])?$registry->validateResult($row['action'],$result):$result;
    }

    public function run(CustomerAction $registry,?array $actor,string $key,array $policy,callable $verify,callable $now): array
    {
        $customer=$actor['customerID']??null;
        $binding=$actor['binding']??null;
        if (!is_string($customer) || !is_string($binding) || $key==='') return ['status'=>'inactive'];
        $action=$policy['action'];
        $read=function() use ($key,$customer,$binding,$action) {
            $stmt=$this->db->prepare('SELECT * FROM simulation_jobs WHERE card=? AND customer=? AND binding=? AND action=?');
            $stmt->execute([$key,$customer,$binding,$action]);
            return $stmt->fetch(\PDO::FETCH_ASSOC);
        };
        $committing=false;
        try {
            $row=$read();
            if (!$row || $row['target']!==$policy['target']) return ['status'=>'inactive'];
            if ($row['result']!==null) return self::decode($registry,$row);
            $check=$now()>=(int)$row['expires']?['status'=>'expired']:$verify(json_decode($row['params'],true,16,JSON_THROW_ON_ERROR));
            if ($check['status']==='unavailable') return $check;
            $this->db->exec('BEGIN IMMEDIATE');
            try {
                $current=$read();
                if ($current['result']!==null) {
                    $this->db->exec('COMMIT');
                    return self::decode($registry,$current);
                }
                $result=$now()>=(int)$row['expires']?['status'=>'expired']:$check;
                if ($result['status']==='eligible') {
                    switch ($row['mode']) {
                        case 'reject':$result=['action'=>$action,'status'=>'failed','code'=>'mock_rejected'];break;
                        case 'unresolved':$result=['action'=>$action,'status'=>'unknown'];break;
                        default:$result=['action'=>$action,'status'=>'succeeded','reference'=>'mock-'.bin2hex(random_bytes(16))];
                    }
                    $result=$registry->validateResult($action,$result);
                }
                $committing=true;
                if ($result['status']==='succeeded') {
                    $this->db->prepare('INSERT INTO simulation_effects(card,receipt) VALUES(?,?)')->execute([$key,$result['reference']]);
                }
                $write=$this->db->prepare('UPDATE simulation_jobs SET result=?,finished_at=CURRENT_TIMESTAMP WHERE card=? AND result IS NULL');
                $write->execute([json_encode($result,JSON_THROW_ON_ERROR),$key]);
                if ($write->rowCount()!==1) throw new \RuntimeException('simulation conflict');
                $this->db->exec('COMMIT');
                if ($row['mode']==='lost_response' && $result['status']==='succeeded') return ['action'=>$action,'status'=>'unknown'];
                return $result;
            } catch (\Throwable $error) {
                try { $this->db->exec('ROLLBACK'); } catch (\Throwable $ignored) {}
                throw $error;
            }
        } catch (\Throwable $ignored) {
            return $committing?['action'=>$action,'status'=>'unknown']:['status'=>'unavailable'];
        }
    }
}
