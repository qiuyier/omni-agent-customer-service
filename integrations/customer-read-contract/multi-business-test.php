<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require_once __DIR__.'/../crmeb/CustomerRead.php';
require_once __DIR__.'/../crmeb/OrderQueries.php';
use OmniChat\CustomerRead;
use OmniChat\OrderQueries;

function expectBusiness($ok,$label) { if (!$ok) throw new RuntimeException($label); }
$reads=$models=$audits=[];
$row=['refund_status'=>1,'paid'=>1,'is_cancel'=>0,'shipping_type'=>1,'status'=>1,'delivery_type'=>'express'];
$lookup=static function($uid,$number,$ms) use (&$reads,&$row) {
    $reads[]=[$uid,$number,$ms];
    return $uid==='owner'?$row:null;
};
$config=['order_shipping_lookup'=>true,'order_refund_lookup'=>true,'order_delivery_lookup'=>true];
$audit=static function($event)use(&$audits){$audits[]=$event;};
$model=static function($messages)use(&$models){$models[]=$messages;return 'order.shipping';};
$registry=CustomerRead::register(OrderQueries::definitions($config,$lookup),1500,$audit,$model);
$context=null;
$ask=static function($text,$uid='owner')use(&$registry,&$context) {
    $previous=$context;
    $context=null;
    return $registry['customerRead'](['content'=>$text,'customerID'=>$uid,
        'previousExchange'=>static fn()=>['readContext'=>$previous],
        'rememberRead'=>static function($value)use(&$context){$context=$value;}]);
};
expectBusiness($ask('我的订单发货了吗？')['kind']==='clarify','shipping clarify');
expectBusiness($ask('订单号 A101')['kind']==='answer','shipping');
expectBusiness($ask('那退款呢？')['kind']==='clarify' && count($reads)===1,'refund switch');
expectBusiness($ask('订单号 B202')['text']==='这笔订单的退款正在处理中。','refund follow');
$row['refund_status']=2;
expectBusiness(strpos($ask('再查一下')['text'],'已退款')!==false,'refresh');
expectBusiness($ask('那物流呢？')['kind']==='clarify','delivery switch');
expectBusiness(strpos($ask('C303')['text'],'实时物流轨迹')!==false,'delivery');
expectBusiness($reads===[['owner','A101',1500],['owner','B202',1500],['owner','B202',1500],['owner','C303',1500]],'read targets');
expectBusiness(array_column($audits,'capability')===['order.shipping','order.refund','order.refund','order.delivery'],'audit targets');
expectBusiness($ask('订单号 A101 发货了吗？退款进度呢？')['kind']==='clarify'&&!$models,'mixed');
expectBusiness($ask('订单号 A101 的退款办到哪一步了？')['kind']==='unavailable'&&count($reads)===4,'wrong model id');
expectBusiness(strpos($models[0][0]['content'],'order.shipping')===false,'filtered catalog');
expectBusiness($ask('订单号 A101 退款进度','other')['text']==='没有找到你可查看的订单记录。','foreign');
$row['refund_status']=99;
expectBusiness($ask('订单号 A101 退款进度')['kind']==='unavailable','unknown refund');
$row['delivery_type']='fictitious';
expectBusiness($ask('订单号 A101 物流状态')['kind']==='unavailable','non courier');
$config['order_refund_lookup']=false;
$registry=CustomerRead::register(OrderQueries::definitions($config,$lookup),1500,$audit,$model);
expectBusiness($ask('订单号 A101 退款进度')['kind']==='pass'&&count($models)===1&&count($reads)===7,'disabled topic');
expectBusiness(!array_filter(array_column(OrderQueries::definitions([]),'enabled')),'default disabled');
