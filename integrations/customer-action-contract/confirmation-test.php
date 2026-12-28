<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require_once __DIR__.'/../host-kit/ActionDraft.php';
use OmniChat\ActionDraft;
use OmniChat\CustomerAction;

function check(bool $ok,string $name): void
{
    if (!$ok) throw new RuntimeException($name);
}

$cases=json_decode(file_get_contents(__DIR__.'/confirmation.json'),true,16,JSON_THROW_ON_ERROR);
$data=json_decode(file_get_contents(__DIR__.'/preflight.json'),true,16,JSON_THROW_ON_ERROR);
$registry=CustomerAction::register($data['definitions']);
$actor=['customerID'=>'customer-A','binding'=>'login-A'];
$identity=static fn()=>$actor;
$policy=['action'=>'repair.reschedule','target'=>'ticket','allowedStates'=>['scheduled'],
    'authorize'=>static fn()=>true,
    'lookup'=>static fn($input)=>['customerID'=>$input['customerID'],'reference'=>$input['reference'],'state'=>'scheduled']
];
foreach ($cases as [$text,$expected]) {
    $now=0;
    $draft=new ActionDraft($registry,$policy['action'],$actor['binding'],[
        'initial'=>['ticket'=>'T1'],'labels'=>['ticket'=>'编号'],
        'now'=>static function() use (&$now){return $now;}
    ]);
    if ($text==='草稿期限') $now=290000;
    $card=$draft->requestConfirmation($identity,$policy);
    check($card['status']==='awaiting_confirmation' && $card['expiresAt']===min($now+120000,300000),$text);
    check(strpos($card['prompt'],"维修改期\n编号：\"T1\"")!==false && !preg_match('/customer-A|login-A/',$card['prompt']),$text);
    $id=$card['confirmationID'];
    $current=$actor;
    $message='确认办理';
    switch ($text) {
        case '过期':case '草稿期限':$now=$card['expiresAt'];break;
        case '换人':$current['customerID']='B';break;
        case '换会话':$current['binding']='B';break;
        case '登出':$current=null;break;
        case '换卡':$draft->requestConfirmation($identity,$policy);break;
        case '重新拒绝':
            $denied=$draft->requestConfirmation($identity,['authorize'=>static fn()=>false]+$policy);
            check($denied===['status'=>'forbidden'],$text);
            break;
        case '直接改口':$draft->reply($actor['binding'],'编号:T2');break;
        default:$message=$text;
    }
    check($draft->respond($current,$id,$message)['status']===$expected,$text);
    check($draft->respond($actor,$id,'确认')['status']==='inactive',$text);
    if (in_array($expected,['cancelled','confirmed'],true)) check($draft->view($actor['binding'])['status']==='inactive',$text);
    if ($expected==='ready') {
        $next=$draft->requestConfirmation($identity,$policy);
        check(strpos($next['prompt'],'编号："T2"')!==false,$text);
        check($draft->respond($actor,$id,'确认')['status']==='inactive',$text);
        check($draft->respond($actor,$next['confirmationID'],'确认')['status']==='confirmed',$text);
    }
}
echo count($cases)." confirmation checks passed\n";
