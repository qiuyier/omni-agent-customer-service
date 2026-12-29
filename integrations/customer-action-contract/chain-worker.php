<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require_once __DIR__.'/../host-kit/ActionIntent.php';
require_once __DIR__.'/../host-kit/ActionDraft.php';
require_once __DIR__.'/../host-kit/ActionProgress.php';
use OmniChat\{CustomerAction,ActionIntent,ActionDraft,ActionProgress,SimulationJournal};

$file=$argv[1]??'';
if (!preg_match('~/omni-chain-[\w-]+/lab\.sqlite$~D',$file) || !is_file($file)) exit(1);
$input=json_decode(stream_get_contents(STDIN),true,16,JSON_THROW_ON_ERROR);
$registry=CustomerAction::register($input['definitions']);
$db=new PDO('sqlite:'.$file);
$journal=new SimulationJournal($db,$input['mode']);
$reader=new PDO('sqlite:'.$file);
$reader->exec('PRAGMA query_only=ON');
$ask=ActionProgress::create($registry,$reader);
$recognize=ActionIntent::create($registry);
$actor=$owner=['customerID'=>'A','binding'=>'session-A'];
$authorized=true;
$closed=false;
$offset=$reads=$checks=0;
$draft=null;
$action=$input['resume']['action']??null;
$key=$input['resume']['key']??null;
$cards=$trace=[];
$identity=static function() use (&$actor){return $actor;};
$policy=['target'=>'ticket','allowedStates'=>['open'],
    'authorize'=>static function() use (&$checks,&$authorized){++$checks;return $authorized;},
    'lookup'=>static function($params) use (&$reads,&$closed){
        ++$reads;
        $ref=$params['reference'];
        if ($ref==='NONE') return null;
        return ['reference'=>$ref,'customerID'=>$ref==='OTHER'?'B':'A','state'=>$closed?'closed':'open'];
    }
];
foreach ($input['turns'] as $turn) {
    $message=$turn[0];
    switch ($message) {
        case '@deny':$authorized=false;continue 2;
        case '@close':$closed=true;continue 2;
        case '@expire':$offset+=120000;continue 2;
        case '@other':$actor=['customerID'=>'B']+$owner;continue 2;
        case '@login':$actor=['binding'=>'new-session']+$owner;continue 2;
        case '@owner':$actor=$owner;continue 2;
    }
    if ($message==='@execute' || $message==='@recover') {
        $raw=$message==='@execute'?$draft->executeSimulation($actor,$key):
            ActionDraft::recoverSimulation($registry,$journal,$actor,$key,$identity,['action'=>$action]+$policy);
        $reply=ActionProgress::feedback($registry,$action,$raw)+['raw'=>$raw['status']];
    } elseif (isset($turn[1])) {
        $reply=$draft->respond($actor,$cards[$turn[1]],$message);
        if ($reply['status']==='confirmed') $key=$cards[$turn[1]];
    } else {
        $reply=$ask($actor,$message);
        if ($reply['kind']==='pass') {
            if ($draft && $draft->view($actor['binding'])['status']!=='inactive') {
                $reply=$draft->reply($actor['binding'],$message);
            } else {
                $reply=$recognize($message);
                if ($reply['kind']==='action') {
                    $action=$reply['action'];
                    $draft=new ActionDraft($registry,$action,$actor['binding'],[
                        'labels'=>$input['labels'][$action],'simulation'=>$journal,
                        'now'=>static function() use (&$offset){return (int)(microtime(true)*1000)+$offset;}
                    ]);
                    $reply=$draft->view($actor['binding']);
                }
            }
        }
    }
    if (($reply['status']??null)==='ready') {
        $reply=$draft->requestConfirmation($identity,['action'=>$action]+$policy);
        if ($reply['status']==='awaiting_confirmation') $cards[]=$reply['confirmationID'];
    }
    $jobs=(int)$db->query('SELECT count(*) FROM simulation_jobs')->fetchColumn();
    $effects=(int)$db->query('SELECT count(*) FROM simulation_effects')->fetchColumn();
    $trace[]=[$reply['status']??$reply['kind'],$reply['prompt']??'',$jobs,$effects,$checks,$reads,$reply['raw']??''];
}
echo json_encode(['trace'=>$trace,'resume'=>$key?compact('key','action'):null],JSON_THROW_ON_ERROR);
