<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require __DIR__.'/../crmeb/CustomerRead.php';
use OmniChat\CustomerRead;
$cases=json_decode(file_get_contents(__DIR__.'/structured-cases.json'),true,16,JSON_THROW_ON_ERROR);
foreach ($cases as $i=>$case) {
    [$params,$result,$kind,$text,$count]=$case;
    $calls=[];
    $registry=CustomerRead::register([[
        'id'=>'fixture','enabled'=>true,'latest'=>$case[5]??true,
        'labels'=>['clarify'=>'which','ready'=>'ok','unavailable'=>'retry','not_found'=>'missing'],
        'plan'=>static function($input)use($params){
            if (isset($input['customerID'])) throw new RuntimeException('identity passed to planner');
            return $params;
        },
        'execute'=>static function($input)use(&$calls,$result){$calls[]=$input;return $result;},
    ]]);
    try {
        $decision=$registry['customerRead'](['customerID'=>'owner','content'=>'private question','previousExchange'=>static fn()=>null]);
        if ($decision!==['kind'=>$kind,'text'=>$text]) throw new RuntimeException("decision $i");
    } catch (InvalidArgumentException $e) {
        if ($kind!=='reject' || $e->getMessage()!=='invalid read selector') throw $e;
    }
    if ($calls!==($count?[['customerID'=>'owner','params'=>$params]]:[])) throw new RuntimeException("calls $i");
}
