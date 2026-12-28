<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require_once __DIR__.'/../host-kit/ActionDraft.php';
use OmniChat\ActionDraft;
use OmniChat\CustomerAction;
use OmniChat\SimulationJournal;

[, $file,$operation,$key,$mode]=$argv;
if (!preg_match('~/omni-sim-[\w-]+/lab\.sqlite$~D',$file) || !is_file($file)) exit(1);
$db=new PDO('sqlite:'.$file);
$journal=new SimulationJournal($db,$mode);
$data=json_decode(file_get_contents(__DIR__.'/preflight.json'),true,16,JSON_THROW_ON_ERROR);
$registry=CustomerAction::register($data['definitions']);
$actor=['binding'=>'lab-session','customerID'=>'A'];
$identity=static fn()=>$actor;
$policy=['action'=>'repair.reschedule','target'=>'ticket','allowedStates'=>['open'],
    'authorize'=>static fn()=>$operation!=='deny',
    'lookup'=>static function($input) use ($operation){
        if ($operation==='race') fwrite(STDERR,"ready\n");
        return ['reference'=>$input['reference'],'customerID'=>$input['customerID'],'state'=>'open'];
    }
];
if ($operation==='create' || $operation==='execute') {
    $draft=new ActionDraft($registry,$policy['action'],$actor['binding'],['initial'=>['ticket'=>'T1'],'simulation'=>$journal]);
    $key=$draft->requestConfirmation($identity,$policy)['confirmationID'];
    if ($draft->respond($actor,$key,'确认')['status']!=='confirmed') throw new RuntimeException('not confirmed');
    $result=$operation==='execute'?$draft->executeSimulation($actor,$key):null;
    echo json_encode(compact('key','result'),JSON_THROW_ON_ERROR);
} else {
    echo json_encode(ActionDraft::recoverSimulation($registry,$journal,$actor,$key,$identity,$policy),JSON_THROW_ON_ERROR);
}
