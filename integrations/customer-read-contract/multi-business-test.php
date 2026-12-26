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

$cases=json_decode(file_get_contents(__DIR__.'/correction-cases.json'),true,16,JSON_THROW_ON_ERROR);
foreach ($cases as $case) {
    [$text,$kind,$id,$reference]=$case;
    $config['order_refund_lookup']=$case[4]??true;
    $row=['refund_status'=>0,'paid'=>1,'is_cancel'=>0,'shipping_type'=>1,'status'=>1,'delivery_type'=>'express'];
    $registry=CustomerRead::register(OrderQueries::definitions($config,$lookup),1500,$audit,$model);
    $reads=$models=$audits=[];
    $context=['capability'=>'order.delivery','reference'=>'OLD999'];
    expectBusiness($ask($text)['kind']===$kind,$text);
    expectBusiness($context===($id===null?null:['capability'=>$id,'reference'=>$reference]),'context: '.$text);
    expectBusiness(!$models && $reads===($reference===null?[]:[['owner',$reference,1500]]),'reads: '.$text);
    expectBusiness(array_column($audits,'capability')===($reference===null?[]:[$id]),'audit: '.$text);
}

$config['order_refund_lookup']=true;
$reads=$models=$audits=[];
$pairLookup=static function($uid,$no,$ms)use(&$reads,$row){
    $reads[]=[$uid,$no,$ms];
    if ($no==='C303') throw new RuntimeException('private error');
    return $row;
};
$pair=CustomerRead::register(OrderQueries::definitions($config,$pairLookup),1500,$audit,$model,5000,true)['customerRead'];
$request=['customerID'=>'owner','previousExchange'=>static function(){throw new RuntimeException('history');},
    'rememberRead'=>static function(){throw new RuntimeException('context');},'checkSession'=>static function(){}];
foreach (['订单号 A101 物流状态，退款进度呢？','订单号 A101 物流状态，申请订单号 B202 退款',
    '订单号 A101 物流状态和订单号 B202 退款进度，订单号 C303 发货了吗？'] as $content) {
    expectBusiness($pair(['content'=>$content]+$request)['kind']==='clarify',$content);
}
expectBusiness(!$reads && !$audits && !$models,'no partial preflight');
$content='订单号 C303 物流状态？另外订单号 B202 退款进度？';
$result=$pair(['content'=>$content]+$request);
expectBusiness($result===['kind'=>'answer','text'=>"物流：暂时无法确认配送状态，请稍后再试。\n退款：订单未显示正在退款或已退款。"],'partial answer');
expectBusiness($reads===[['owner','C303',1500],['owner','B202',1500]] && !$models,'bound reads');
expectBusiness(array_column($audits,'outcome')===['error','found'],'separate audits');
$checks=0;
$request['checkSession']=static function()use(&$checks){if (++$checks===2) throw new RuntimeException('logout');};
try {
    $pair(['content'=>$content]+$request);
    throw new RuntimeException('expected rejection');
} catch (RuntimeException $e) {
    expectBusiness($e->getMessage()==='logout' && count($reads)===3,'session guard');
}

$request['checkSession']=static function(){};
$content='订单号 A101 发货安排如何？订单号 B202 的钱退回来了没？';
foreach (['order.shipping|order.refund'=>'answer','order.refund|order.shipping'=>'clarify',
    'order.shipping|order.shipping'=>'unavailable','order.shipping|order.unknown'=>'unavailable',
    'order.shipping|order.refund B303'=>'unavailable','PASS'=>'clarify','CLARIFY'=>'clarify'] as $choice=>$kind) {
    $reads=$audits=$models=[];
    $classify=static function($messages,$ms)use(&$models,$choice){$models[]=[$messages,$ms];return $choice;};
    $registry=CustomerRead::register(OrderQueries::definitions($config,$lookup),2000,$audit,$classify,5000,true);
    $decision=$registry['customerRead'](['content'=>$content]+$request);
    expectBusiness($decision['kind']===$kind && count($models)===1 && $models[0][1]===5000,$choice);
    expectBusiness(json_decode($models[0][0][1]['content'],true)===['订单号 A101 发货安排如何','订单号 B202 的钱退回来了没'],'original clauses');
    expectBusiness($reads===($kind==='answer'?[['owner','A101',2000],['owner','B202',2000]]:[]),'model reads');
    expectBusiness(!preg_match('/owner|A101|B202|B303/',json_encode($audits)),'private audit');
}

$config['order_shipping_lookup']=false;
$content='订单号 C303 东西到派送环节了吗？订单号 B202 钱退回来了没？';
foreach (['2,1'=>'answer','1,2'=>'clarify','2,2'=>'unavailable','0,1'=>'unavailable','02,1'=>'unavailable',
    '2, 1'=>'unavailable','2,3'=>'unavailable','2,1,3'=>'unavailable','order.delivery|order.refund'=>'unavailable'] as $choice=>$kind) {
    $reads=$models=[];
    $classify=static function($messages)use(&$models,$choice){$models[]=$messages;return $choice;};
    $registry=CustomerRead::register(OrderQueries::definitions($config,$lookup),2000,$audit,$classify,5000,true,true);
    $decision=$registry['customerRead'](['content'=>$content]+$request);
    expectBusiness($decision['kind']===$kind && count($models)===1,'numeric '.$choice);
    $catalog=json_decode(explode('候选：',$models[0][0]['content'])[1],true);
    expectBusiness(array_column($catalog,'id')===[1,2],'enabled IDs only');
    expectBusiness($reads===($kind==='answer'?[['owner','C303',2000],['owner','B202',2000]]:[]),'independent evidence');
}

$config['order_shipping_lookup']=true;
foreach (['order.refund'=>'answer','order.shipping'=>'unavailable','PASS'=>'clarify','CLARIFY'=>'clarify'] as $choice=>$kind) {
    foreach ([false,true] as $reverse) {
        $reads=$models=[];
        $classify=static function($messages)use(&$models,$choice){$models[]=$messages;return $choice;};
        $registry=CustomerRead::register(OrderQueries::definitions($config,$lookup),2000,$audit,$classify,5000,true);
        $parts=['订单号 A101 发货了吗','订单号 B202 的钱退回来了没'];
        $content=implode('？',$reverse?array_reverse($parts):$parts);
        $decision=$registry['customerRead'](['content'=>$content]+$request);
        expectBusiness($decision['kind']===$kind && count($models)===1,'fallback '.$choice);
        expectBusiness($models[0][1]['content']===$parts[1] && !preg_match('/A101|order\.shipping|owner/',json_encode($models)),'local stays private');
        $expected=$reverse?['B202','A101']:['A101','B202'];
        expectBusiness(array_column($reads,1)===($kind==='answer'?$expected:[]),'fallback order');
    }
}

$config['order_shipping_lookup']=true;
foreach (['order.refund|order.shipping','order.shipping|order.delivery','order.delivery|order.refund'] as $wrong) {
    $reads=$audits=[];
    $pair=CustomerRead::register(OrderQueries::definitions($config,$lookup),2000,$audit,static fn()=>$wrong,5000,true);
    $decision=$pair['customerRead'](['content'=>'订单号 A101 仓库把货交给承运方了吗？订单号 B202 钱退回来了没？']+$request);
    expectBusiness($decision['kind']==='clarify' && !$reads && count($audits)===1,'reject business mismatch');
}
foreach (['private.id'=>'unknown_id','"order.refund"'=>'extra_text','order.refund|other'=>'multiple_values'] as $wrong=>$reason) {
    $reads=$audits=[];
    $pair=CustomerRead::register(OrderQueries::definitions($config,$lookup),2000,$audit,static fn()=>$wrong,5000,true);
    $decision=$pair['customerRead'](['content'=>'订单号 A101 发货了吗？订单号 B202 钱退回来了没？']+$request);
    expectBusiness(!$reads && $audits[0]['selection_failure']===$reason && $audits[0]['clause']===2,'fallback category');
    expectBusiness(!preg_match('/private|order.refund|A101|B202/',json_encode($audits)),'redacted reason');
}

$config['order_refund_lookup']=true;
$row=['refund_status'=>1,'paid'=>1,'is_cancel'=>0,'shipping_type'=>1,'status'=>1,'delivery_type'=>'express'];
$registry=CustomerRead::register(OrderQueries::definitions($config,$lookup),1500,$audit,$model);
$context=null;
foreach (json_decode(file_get_contents(__DIR__.'/continuation-cases.json'),true,16,JSON_THROW_ON_ERROR) as [$text,$kind,$id,$ref]) {
    $reads=$models=$audits=[];
    expectBusiness($ask($text)['kind']===$kind,'continuation: '.$text);
    expectBusiness($context===['capability'=>$id,'reference'=>$ref],'continuation context: '.$text);
    expectBusiness(!$models && $reads===($ref===null?[]:[['owner',$ref,1500]]),'continuation reads: '.$text);
}
