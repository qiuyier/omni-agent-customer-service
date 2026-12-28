<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require_once __DIR__.'/../host-kit/ActionDraft.php';
use OmniChat\ActionDraft;
use OmniChat\CustomerAction;
use OmniChat\MockActionAdapter;

function check(bool $ok,string $name): void
{
    if (!$ok) throw new RuntimeException($name);
}

$cases=json_decode(file_get_contents(__DIR__.'/execution.json'),true,16,JSON_THROW_ON_ERROR);
$data=json_decode(file_get_contents(__DIR__.'/preflight.json'),true,16,JSON_THROW_ON_ERROR);
$registry=CustomerAction::register($data['definitions']);
$actor=['customerID'=>'A','binding'=>'login-A'];
foreach ($cases as [$name,$mode,$first,$next,$calls,$effects]) {
    $simulation=new MockActionAdapter($mode);
    $action=$name==='normal'?'order.cancel':'repair.reschedule';
    $now=$checks=0;
    $phase='';
    $draft=new ActionDraft($registry,$action,$actor['binding'],[
        'simulation'=>$name==='disabled'?null:$simulation,'initial'=>['ticket'=>'T1'],
        'now'=>static function() use (&$now){return $now;}
    ]);
    $identity=static function() use (&$phase,$actor){
        return $phase==='logout'?null:($phase==='switch'?['customerID'=>'B']+$actor:$actor);
    };
    $nested=null;
    $policy=['action'=>$action,'target'=>'ticket','allowedStates'=>['open'],
        'authorize'=>static function() use (&$phase,&$checks,&$nested,&$run){
            ++$checks;
            if ($phase==='normal') $nested=$run();
            return $phase!=='revoked';
        },
        'lookup'=>static function($input) use (&$phase,&$now){
            if ($phase==='temporary') throw new RuntimeException('private');
            if ($phase==='missing') return null;
            if ($phase==='during') $now=120000;
            return ['reference'=>$input['reference'],'customerID'=>$phase==='owner'?'B':'A',
                'state'=>$phase==='closed'?'closed':'open'];
        }
    ];
    $key=$draft->requestConfirmation($identity,$policy)['confirmationID'];
    $run=static fn()=>$draft->executeSimulation($actor,$key);
    check($run()===['status'=>'inactive'],$name);
    $draft->respond($actor,$key,$name==='cancel'?'取消':($name==='edit'?'ticket:T2':'确认'));
    check($simulation->submissions()===0,$name);
    check($draft->executeSimulation(['binding'=>'other']+$actor,$key)===['status'=>'inactive'],$name);
    check($draft->executeSimulation($actor,'other')===['status'=>'inactive'],$name);
    $phase=$name;
    if ($name==='expired') $now=120000;
    $result=$run();
    check($result['status']===$first,$name);
    if ($first==='unknown') check($result===['action'=>$action,'status'=>'unknown'],$name);
    if ($name==='normal') check($nested===['status'=>'in_progress'],$name);
    if ($name==='temporary') check($simulation->submissions()===0,$name);
    if ($name==='lost') $now=310000;
    $phase='';
    $again=$run();
    check($again['status']===$next && $run()===$again,$name);
    if ($name==='normal') check($again===$result,$name);
    check($draft->executeSimulation(['customerID'=>'B']+$actor,$key)===['status'=>'inactive'],$name);
    check($simulation->submissions()===$calls && $simulation->effects()===$effects,$name);
    if ($calls) check($checks===($name==='temporary'?3:2),$name);
}
$mock=new MockActionAdapter();
$input=['key'=>'unique','action'=>'repair.reschedule','customerID'=>'A','binding'=>'login-A','params'=>['ticket'=>'T1']];
$result=$mock->submit($input);
check($mock->submit($input)===$result,'duplicate');
$input['params']['ticket']='T2';
check($mock->submit($input)['status']==='unknown' && $mock->effects()===1,'conflict');
echo count($cases)." execution checks passed\n";
