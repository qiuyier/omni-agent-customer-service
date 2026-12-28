<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require_once __DIR__.'/../host-kit/ActionIntent.php';
use OmniChat\ActionIntent;
use OmniChat\CustomerAction;

$data=json_decode(file_get_contents(__DIR__.'/intent-cases.json'),true,16,JSON_THROW_ON_ERROR);
$registry=CustomerAction::register($data['definitions']);
foreach ($data['cases'] as $i=>$case) {
    [$text,$expected]=$case;
    $calls=[];
    $complete=static function($messages,$timeout) use (&$calls,$case) {
        $calls[]=[$messages,$timeout];
        return $case[2]??null;
    };
    $recognize=ActionIntent::create($registry,$data['aliases'],$complete);
    $want=strpos($expected,'.')===false?['kind'=>$expected]:['kind'=>'action','action'=>$expected];
    if ($recognize($text)!==$want || count($calls)!==(int)isset($case[2])) throw new RuntimeException('case '.$i);
    if ($calls) {
        [$messages,$timeout]=$calls[0];
        $candidate=json_decode(explode('候选：',$messages[0]['content'])[1],true,16,JSON_THROW_ON_ERROR);
        if ($timeout!==5000 || count($messages)!==2 || $messages[1]!==['role'=>'user','content'=>$text] ||
            array_keys($candidate)!==['id','title','description'] ||
            $candidate['id']!==(strpos($text,'维修')!==false?'repair.book':'order.cancel')) {
            throw new RuntimeException('candidate '.$i);
        }
    }
}
foreach ([null,static function(){throw new RuntimeException('private');},
    static function(){usleep(20000);return 'order.cancel';}] as $complete) {
    $recognize=ActionIntent::create($registry,[],$complete,5);
    if ($recognize('帮我取消订单 A123')!==['kind'=>'clarify']) throw new RuntimeException('unsafe fallback');
}
echo count($data['cases'])." shared intent checks passed\n";
foreach ($data['nominationChecks'] as [$text,$id,$kind]) {
    $calls=0;
    $recognize=ActionIntent::create($registry,$data['aliases'],static function() use (&$calls,$id) {
        ++$calls;
        return $id;
    });
    $want=$kind==='action'?['kind'=>$kind,'action'=>$id]:['kind'=>$kind];
    if ($recognize($text)!==$want || $calls!==1) throw new RuntimeException('unsafe nomination');
}
echo count($data['nominationChecks'])." nomination checks passed\n";
