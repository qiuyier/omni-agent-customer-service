<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require_once __DIR__.'/../host-kit/ActionDraft.php';
use OmniChat\ActionDraft;
use OmniChat\CustomerAction;

$data=json_decode(file_get_contents(__DIR__.'/preflight.json'),true,16,JSON_THROW_ON_ERROR);
$registry=CustomerAction::register($data['definitions']);
foreach ($data['cases'] as [$name,$status,$checks,$reads]) {
    $action=$data['definitions'][(int)($name==='repair')]['id'];
    $now=$auth=$read=0;
    $draft=new ActionDraft($registry,$action,'login-A',[
        'initial'=>$name==='missing'?[]:['ticket'=>'T1'],
        'now'=>static function() use (&$now){return $now;}
    ]);
    if ($name==='expired') $now=300000;
    $actor=['binding'=>$name==='foreign-session'?'login-B':'login-A','customerID'=>'A'];
    $identity=static function() use (&$actor,$name){return $name==='logout'?null:$actor;};
    $state=$name==='repair'?'scheduled':'open';
    $received=null;
    $policy=['action'=>$action,'target'=>'ticket','allowedStates'=>[$state],
        'authorize'=>static function() use (&$auth,&$actor,$name){
            ++$auth;
            if ($name==='auth-error') throw new RuntimeException('private');
            if ($name==='revoked') $actor['binding']='other';
            if ($name==='invalid-permission') return 1;
            return $name!=='denied';
        },
        'lookup'=>static function($input) use (&$read,&$actor,&$received,$draft,$name,$state){
            ++$read;
            $received=$input;
            if ($name==='timeout') usleep(50000);
            if ($name==='db-error') throw new RuntimeException('private');
            if ($name==='absent') return null;
            if ($name==='switch') $actor['customerID']='B';
            if ($name==='changed') {
                $draft->reply('login-A','ticket:T2');
                $draft->reply('login-A','ticket:T1');
            }
            if ($name==='cancelled') $draft->reply('login-A','取消');
            return ['customerID'=>$name==='foreign-owner'?'B':'A','reference'=>$name==='wrong-ticket'?'T2':'T1',
                'state'=>['invalid-row'=>false,'closed'=>'closed','unknown-state'=>'unrecognized'][$name]??$state];
        }
    ];
    $result=$draft->preflight($identity,$policy,$name==='timeout'?20:2000);
    if ($result!==['status'=>$status] || $auth!==$checks || $read!==$reads ||
        ($read && $received!==['action'=>$action,'customerID'=>'A','reference'=>'T1','params'=>['ticket'=>'T1']])) {
        throw new RuntimeException('preflight '.$name);
    }
}
echo count($data['cases'])." preflight checks passed\n";
