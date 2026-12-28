<?php
declare(strict_types=1);
namespace OmniChat;
require_once __DIR__.'/CustomerAction.php';
require_once __DIR__.'/MockActionAdapter.php';
require_once __DIR__.'/SimulationJournal.php';

final class ActionDraft
{
    private CustomerAction $registry;
    private string $id;
    private string $binding;
    private array $fields=[];
    private array $names=[];
    private array $titles=[];
    private ?array $state;
    private ?string $last=null;
    private $clock;
    private int $until;
    private int $revision=0;
    private string $title;
    private ?array $pending=null;
    private ?array $confirmed=null;
    /** @var MockActionAdapter|SimulationJournal|null */
    private $simulation;

    private function invalidate(): void
    {
        $this->pending=null;
        ++$this->revision;
    }

    public function __construct(CustomerAction $registry,string $id,string $binding,array $options=[])
    {
        $entry=$registry->findEnabled($id);
        if (!$entry || trim($binding)==='') throw new \InvalidArgumentException('invalid draft');
        $this->simulation=$options['simulation']??null;
        if ($this->simulation!==null && !($this->simulation instanceof MockActionAdapter) && !($this->simulation instanceof SimulationJournal)) {
            throw new \InvalidArgumentException('invalid simulation');
        }
        $this->registry=$registry;
        $this->title=$entry['title'];
        $this->id=$id;
        $this->binding=$binding;
        $this->clock=$options['now']??null;
        foreach ($entry['parameters']??[] as $field) {
            $key=$field['name'];
            $this->fields[$key]=$field;
            $this->names[$key]=$this->titles[$key]=$key;
        }
        foreach ($options['labels']??[] as $key=>$label) {
            if (!isset($this->fields[$key]) || !is_string($label) ||
                !preg_match('/^[\p{L}\p{N}_]{1,32}$/uD',$label) || isset($this->names[$label])) {
                throw new \InvalidArgumentException('invalid draft label');
            }
            $this->names[$label]=$key;
            $this->titles[$key]=$label;
        }
        $this->state=$registry->prepare($id,$options['initial']??[]);
        $this->until=$this->now()+300000;
    }

    private function now(): int
    {
        return $this->clock?($this->clock)():(int)(microtime(true)*1000);
    }

    public function view(string $scope): array
    {
        if ($scope!==$this->binding) return ['status'=>'inactive'];
        if (!$this->state || $this->now()>=$this->until) {
            $this->state=null;
            return ['status'=>'inactive'];
        }
        $copy=$this->state;
        $copy['params']=clone $copy['params'];
        $next=$copy['missing'][0]??null;
        return $copy+['next'=>$next,'prompt'=>$next?'请提供'.$this->titles[$next].'。':null];
    }

    private static function parse(array $field,string $value)
    {
        if ($field['type']==='integer' && preg_match('/^-?(?:0|[1-9][0-9]*)$/D',$value)) return (int)$value;
        if ($field['type']==='boolean') {
            if (in_array($value,['是','需要','要','true'],true)) return true;
            if (in_array($value,['否','不需要','不要','false'],true)) return false;
        }
        return $value;
    }

    public function reply(string $scope,string $content): array
    {
        $snapshot=$this->view($scope);
        if ($snapshot['status']==='inactive') return $snapshot;
        $this->invalidate();
        $retry=['status'=>'clarify','prompt'=>'请明确要补充或修改的字段和值。']+$snapshot;
        if (strlen($content)>4000 || !preg_match('//u',$content)) return $retry;
        $text=trim(preg_replace('/[。！!]+$/uD','',trim($content)));
        if (preg_match('/^(取消|取消办理|取消本次办理|取消这次办理|我不办了|不用了|算了|不办了|先不办了|放弃办理)$/uD',$text)) {
            $this->state=null;
            return ['status'=>'cancelled'];
        }
        if ($text==='' || preg_match('/[?？]|取消|确认|算了|不办|不要办|不要了|我想|我要|请帮|帮我|请问|怎么|如何|查一下|换话题|转人工|改天再说|你好|谢谢|还是|或者|吗$/uD',$text)) return $retry;
        $parts=preg_split('/[,，;；]/u',$text);
        $patch=[];
        foreach ($parts as $part) {
            $item=trim($part);
            if (preg_match('/^(?:改成|改为|换成)(.+)$/uD',$item,$m)) {
                $key=$this->last;
                $value=$m[1];
            } elseif (preg_match('/^(.+?)(?:改成|改为|换成|[:：=是])(.+)$/uD',$item,$m)) {
                $key=$this->names[trim($m[1])]??null;
                $value=$m[2];
            } else {
                if (count($parts)!==1 || preg_match('/[:：=]|改成|改为|换成/u',$item)) return $retry;
                $key=$snapshot['next'];
                $value=$item;
            }
            if (!$key || isset($patch[$key]) || trim($value)==='') return $retry;
            $patch[$key]=self::parse($this->fields[$key],trim($value));
        }
        try {
            $this->state=$this->registry->prepare($this->id,array_merge((array)$this->state['params'],$patch));
        } catch (\InvalidArgumentException $e) {
            return $retry;
        }
        $this->last=count($parts)===1?array_key_first($patch):null;
        $this->until=$this->now()+300000;
        return $this->view($scope);
    }

    /** Read-only assessment; never a permission token or an execution result. */
    public function preflight(callable $identity,array $policy,int $timeoutMs=2000): array
    {
        return $this->check($identity,$policy,$timeoutMs,false);
    }

    private function preview(string $customerID): array
    {
        $expiresAt=min($this->until,$this->now()+120000);
        $confirmationID=bin2hex(random_bytes(16));
        $this->pending=compact('customerID','confirmationID','expiresAt');
        $lines=['请核对办理内容：'.$this->title];
        foreach ($this->state['params'] as $key=>$value) {
            $shown=is_bool($value)?($value?'是':'否'):json_encode($value,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);
            $lines[]=$this->titles[$key].'：'.$shown;
        }
        $lines[]='请在有效期内回复“确认办理”、发送“字段名改成新值”或回复“取消”。确认只记录意愿，不会实际办理。';
        return ['status'=>'awaiting_confirmation','prompt'=>implode("\n",$lines)]+compact('confirmationID','expiresAt');
    }

    public function respond(?array $actor,string $confirmationID,string $content): array
    {
        $card=$this->pending;
        if (!$card || $card['confirmationID']!==$confirmationID) return ['status'=>'inactive'];
        $this->invalidate();
        if (($actor['binding']??null)!==$this->binding || ($actor['customerID']??null)!==$card['customerID']) return ['status'=>'inactive'];
        if ($this->now()>=$card['expiresAt']) return ['status'=>'expired'];
        if ($this->view($this->binding)['status']!=='ready') return ['status'=>'inactive'];
        if (preg_match('/^(确认|确认办理)[。！!]?$/uD',trim($content))) {
            if ($this->simulation) {
                $request=['key'=>$confirmationID,'action'=>$this->id,'customerID'=>$card['customerID'],
                    'binding'=>$this->binding,'params'=>(array)$this->state['params']];
                if ($this->simulation instanceof SimulationJournal) {
                    try { $this->simulation->confirm($request,$card['policy']['target'],$card['expiresAt']); }
                    catch (\Throwable $ignored) { return ['status'=>'unavailable']; }
                }
                $this->confirmed=$card+['request'=>$request,'busy'=>false,'sent'=>false];
            }
            $this->state=null;
            return ['status'=>'confirmed','prompt'=>'已收到您的确认，尚未实际办理。'];
        }
        $result=$this->reply($this->binding,$content);
        if ($result['status']==='clarify') return ['status'=>'clarify','prompt'=>'未确认，请重新核对办理内容或明确要修改的字段。'];
        return $result;
    }

    public function requestConfirmation(callable $identity,array $policy,int $timeoutMs=2000): array
    {
        return $this->check($identity,$policy,$timeoutMs,true);
    }

    public function executeSimulation(?array $actor,string $confirmationID): array
    {
        $job=&$this->confirmed;
        if (!$job || $job['confirmationID']!==$confirmationID || ($actor['binding']??null)!==$this->binding ||
            ($actor['customerID']??null)!==$job['customerID']) return ['status'=>'inactive'];
        if ($this->simulation instanceof SimulationJournal) {
            return self::recoverSimulation($this->registry,$this->simulation,$actor,$confirmationID,
                $job['identity'],$job['policy'],$job['timeoutMs'],$this->clock);
        }
        if ($job['busy']) return ['status'=>'in_progress'];
        if (isset($job['result']) && $job['result']['status']!=='unknown') return $job['result'];
        $job['busy']=true;
        try {
            // After dispatch even a lost reply may represent a completed operation.
            if (!$job['sent']) {
                if ($this->now()>=$job['expiresAt']) return ['status'=>'expired'];
                $verifier=new self($this->registry,$this->id,$this->binding,[
                    'initial'=>$job['request']['params'],'now'=>$this->clock
                ]);
                $resolve=static function($budget) use ($job) {
                    $current=$job['identity']($budget);
                    return ($current['customerID']??null)===$job['customerID']?$current:null;
                };
                $check=$verifier->preflight($resolve,$job['policy'],$job['timeoutMs']);
                if ($check['status']!=='eligible') {
                    if ($check['status']!=='unavailable') $job['result']=$check;
                    return $check;
                }
                if ($this->now()>=$job['expiresAt']) return ['status'=>'expired'];
            }
            $method=$job['sent']?'lookup':'submit';
            $job['sent']=true;
            $response=$this->simulation->$method($job['request']);
            $job['result']=$this->registry->validateResult($this->id,$response);
        } catch (\Throwable $ignored) {
            if (!$job['sent']) return ['status'=>'unavailable'];
            $job['result']=['action'=>$this->id,'status'=>'unknown'];
        } finally {
            $job['busy']=false;
        }
        return $job['result'];
    }

    public static function recoverSimulation(CustomerAction $registry,SimulationJournal $journal,?array $actor,
        string $key,callable $identity,array $policy,int $timeoutMs=2000,?callable $now=null): array
    {
        $now=$now??static fn()=>(int)(microtime(true)*1000);
        $verify=static function($initial) use ($registry,$policy,$actor,$now,$identity,$timeoutMs) {
            $verifier=new self($registry,$policy['action'],$actor['binding'],['initial'=>$initial,'now'=>$now]);
            $resolve=static function($budget) use ($identity,$actor) {
                $current=$identity($budget);
                return ($current['customerID']??null)===$actor['customerID']?$current:null;
            };
            return $verifier->preflight($resolve,$policy,$timeoutMs);
        };
        return $journal->run($registry,$actor,$key,$policy,$verify,$now);
    }

    private function check(callable $identity,array $policy,int $timeoutMs,bool $show): array
    {
        $this->invalidate();
        $target=$policy['target']??null;
        $field=is_string($target)?($this->fields[$target]??null):null;
        $allowed=$policy['allowedStates']??null;
        if (($policy['action']??null)!==$this->id || empty($field['required']) ||
            !in_array($field['type'],['string','enum'],true) ||
            !is_callable($policy['authorize']??null) || !is_callable($policy['lookup']??null) ||
            !is_array($allowed) || !$allowed || array_values($allowed)!==$allowed ||
            $timeoutMs<1 || $timeoutMs>10000) {
            throw new \InvalidArgumentException('invalid preflight policy');
        }
        foreach ($allowed as $value) {
            if (!is_string($value) || trim($value)==='') throw new \InvalidArgumentException('invalid allowed state');
        }
        $version=$this->revision;
        $deadline=hrtime(true)+$timeoutMs*1000000;
        $budget=static function() use ($deadline): int {
            $left=$deadline-hrtime(true);
            if ($left<=0) throw new \RuntimeException('deadline');
            return (int)ceil($left/1000000);
        };
        $session=function() use ($identity,$budget,$version) {
            $actor=$identity($budget());
            $budget();
            $id=$actor['customerID']??null;
            return is_string($id) && trim($id)!=='' && ($actor['binding']??null)===$this->binding &&
                $version===$this->revision && $this->view($this->binding)['status']!=='inactive'?$id:null;
        };
        try {
            $customerID=$session();
            if ($customerID===null) return ['status'=>'inactive'];
            $draft=$this->view($this->binding);
            if ($draft['status']!=='ready') return ['status'=>$draft['status']];
            $params=(array)$draft['params'];
            $reference=$params[$target];
            $input=['action'=>$this->id,'customerID'=>$customerID,'reference'=>$reference,'params'=>$params];
            $permission=$policy['authorize']($input,$budget());
            $budget();
            if ($session()!==$customerID) return ['status'=>'inactive'];
            if ($permission!==true) return ['status'=>$permission===false?'forbidden':'unavailable'];
            $record=$policy['lookup']($input,$budget());
            $budget();
            if ($session()!==$customerID) return ['status'=>'inactive'];
            if ($record===null) return ['status'=>'not_visible'];
            if (!is_array($record) || !is_string($record['customerID']??null) ||
                !is_string($record['reference']??null)) return ['status'=>'unavailable'];
            if ($record['customerID']!==$customerID || $record['reference']!==$reference) return ['status'=>'not_visible'];
            if (!is_string($record['state']??null) || trim($record['state'])==='') return ['status'=>'unavailable'];
            if (!in_array($record['state'],$allowed,true)) return ['status'=>'blocked'];
            if (!$show) return ['status'=>'eligible'];
            $card=$this->preview($customerID);
            if ($this->simulation) $this->pending+=compact('identity','policy','timeoutMs');
            return $card;
        } catch (\Throwable $ignored) {
            return ['status'=>'unavailable'];
        }
    }
}
