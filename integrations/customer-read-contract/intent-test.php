<?php
declare(strict_types=1);
require_once __DIR__.'/../crmeb/IntentModel.php';
require_once __DIR__.'/../crmeb/CustomerRead.php';
require_once __DIR__.'/../crmeb/OrderShipping.php';
use OmniChat\CustomerRead;
use OmniChat\IntentModel;
use OmniChat\OrderShipping;

foreach ([null,'','disabled','enabled'] as $mode) {
    $expected=['model'=>'test','messages'=>[],'stream'=>false];
    if ($mode) $expected['thinking']=['type'=>$mode];
    if (IntentModel::payload('test',[],$mode)!==$expected) throw new RuntimeException('unexpected thinking setting');
}
try {
    IntentModel::payload('test',[],'invalid');
    throw new RuntimeException('invalid mode accepted');
} catch (InvalidArgumentException $expectedError) {}

$calls=$rows=$requests=[];
$order=OrderShipping::capability(true,static function($owner,$number) use (&$calls) {
    $calls[]=[$owner,$number];
    return null;
});
$response='order.shipping';
$complete=static function($messages,$limit) use (&$requests,&$response) {
    $requests[]=$messages;
    if ($response==='slow') usleep(10000);
    return IntentModel::decode(json_encode(['choices'=>[['finish_reason'=>'stop','message'=>['content'=>$response]]]]));
};
$audit=static function($row) use (&$rows) { $rows[]=$row; };
$hidden=['id'=>'hidden','enabled'=>false]+$order;
$read=CustomerRead::register([$order,$hidden],2000,$audit,$complete)['customerRead'];
$ask=static fn($text)=>$read(['customerID'=>'private-owner','content'=>$text,'previousExchange'=>static fn()=>null]);
$ask('最近一笔订单发货了吗');
if ($requests) throw new RuntimeException('rule should win');
$question='帮我瞅瞅，订单号 A123 到底出库了没？';
$ask($question);
$ask('最近那一笔出仓了吗');
if ($calls!==[['private-owner',null],['private-owner','A123'],['private-owner',null]] ||
    preg_match('/hidden|private-owner/',json_encode($requests))) throw new RuntimeException('unexpected lookup or prompt');
if ($ask('订单号 A123 和 B456 出库了吗')['kind']!=='clarify') throw new RuntimeException('ambiguous');
foreach (['hidden'=>'unavailable','order.shipping A123'=>'unavailable','PASS'=>'pass','CLARIFY'=>'clarify'] as $response=>$kind) {
    if ($ask($question)['kind']!==$kind) throw new RuntimeException('bad selection');
}
$response='slow';
$slow=CustomerRead::register([$order],2000,$audit,$complete,2)['customerRead'];
$slow(['content'=>$question,'customerID'=>'private-owner','previousExchange'=>static fn()=>null]);
if (end($rows)['outcome']!=='timeout' || count($calls)!==3 || preg_match('/A123|private-owner|hidden/',json_encode($rows))) {
    throw new RuntimeException('unsafe audit or lookup');
}
