<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require_once __DIR__.'/../crmeb/CustomerRead.php';
require_once __DIR__.'/../crmeb/OrderQueries.php';

use OmniChat\CustomerRead;
use OmniChat\OrderQueries;

// Only the fixed synthetic question and the public catalog leave this fixture.
$choice=json_decode(stream_get_contents(STDIN),true,4,JSON_THROW_ON_ERROR);
$reads=$events=$prompts=[];
$lookup=static function($owner,$number,$ms)use(&$reads){
    $reads[]=[$owner,$number,$ms];
    return ['refund_status'=>1,'paid'=>1,'is_cancel'=>0,'shipping_type'=>1,'status'=>0,'delivery_type'=>'express'];
};
$definitions=OrderQueries::definitions(['order_shipping_lookup'=>true,'order_refund_lookup'=>true,'order_delivery_lookup'=>true],$lookup);
$complete=static function($messages)use(&$prompts,$choice){
    $prompts[]=$messages;
    return $choice;
};
$audit=static function($event)use(&$events){$events[]=$event;};
$read=CustomerRead::register($definitions,2000,$audit,$complete,10000,true)['customerRead'];
$answer=$read(['customerID'=>'fixture','content'=>'订单号 LAB404 退回的款项到哪一步了？订单号 LAB101 物流现在什么情况',
    'previousExchange'=>static fn()=>null,'checkSession'=>static function(){}]);
if(count($prompts)!==1)throw new RuntimeException('expected one classification');
$ok=$reads===[['fixture','LAB404',2000],['fixture','LAB101',2000]]
    && array_column($events,'capability')===[null,'order.refund','order.delivery']
    && $answer===['kind'=>'answer','text'=>"退款：这笔订单的退款正在处理中。\n物流：这笔订单尚未发货。"];
$classification=$events[0]['outcome']??null;
if (!in_array($classification,['selected_pair','invalid_result','pass','clarify'],true)) throw new RuntimeException('unexpected classification');
echo json_encode(['messages'=>$prompts[0],'correct'=>$ok,'wrongRead'=>!$ok && count($reads)>0,
    'classification'=>$classification],JSON_THROW_ON_ERROR);
