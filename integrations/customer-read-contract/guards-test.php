<?php
declare(strict_types=1);
require_once __DIR__.'/../crmeb/CustomerRead.php';
use OmniChat\CustomerRead;

$rows=[];
$audit=static function($row) use (&$rows) {
    $rows[]=$row;
    throw new RuntimeException('log offline');
};
$request=['customerID'=>'private-owner','content'=>'private-question','previousExchange'=>static fn()=>null];
foreach (['timeout','error','invalid_result','unavailable','not_found','found'] as $expected) {
    $budget=null;
    $entry=['id'=>'sample','enabled'=>true,
        'plan'=>static fn()=>['selector'=>'reference','reference'=>'private-ticket'],
        'labels'=>['clarify'=>'which','ready'=>'ok','not_found'=>'missing','unavailable'=>'retry'],
        'execute'=>static function($input,$ms) use ($expected,&$budget) {
            $budget=$ms;
            if ($expected==='timeout') usleep(10000);
            if ($expected==='error') throw new RuntimeException('private');
            if ($expected==='invalid_result') return ['outcome'=>'found','state'=>'ready','raw'=>'private'];
            if (in_array($expected,['unavailable','not_found'],true)) return ['outcome'=>$expected];
            return ['outcome'=>'found','state'=>'ready'];
        }];
    $limit=$expected==='timeout'?2:2000;
    $handler=CustomerRead::register([$entry],$limit,$audit)['customerRead'];
    $answer=$handler($request);
    $text=['not_found'=>'missing','found'=>'ok'][$expected]??'retry';
    if ($answer['text']!==$text || $budget!==$limit || end($rows)['outcome']!==$expected ||
        array_keys(end($rows))!==['event','at','capability','outcome','elapsed_ms']) throw new RuntimeException($expected);
}
if (count($rows)!==6 || strpos(json_encode($rows),'private')!==false) throw new RuntimeException('unsafe audit');
foreach ([0,10001] as $ms) {
    try { CustomerRead::register([],$ms); throw new RuntimeException('invalid timeout accepted'); }
    catch (InvalidArgumentException $ok) {}
}
