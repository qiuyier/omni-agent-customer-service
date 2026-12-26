<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require_once __DIR__.'/../crmeb/CustomerRead.php';
require_once __DIR__.'/../crmeb/OrderQueries.php';
use OmniChat\CustomerRead;
use OmniChat\OrderQueries;

$config=json_decode(file_get_contents(__DIR__.'/semantics.example.json'),true,16,JSON_THROW_ON_ERROR);
unset($config['repair.progress']);
$reads=$models=[];
$defs=OrderQueries::definitions(['order_refund_lookup'=>true,'order_shipping_lookup'=>true,'order_delivery_lookup'=>true],
    static function($owner,$ref)use(&$reads){
        $reads[]=[$owner,$ref];
        return ['paid'=>1,'is_cancel'=>0,'shipping_type'=>1,'status'=>0,'refund_status'=>1];
    });
$complete=static function($messages)use(&$models){$models[]=$messages;return 'PASS';};
$register=static fn($s)=>CustomerRead::register($defs,2000,static function(){},$complete,5000,true,false,$s);
$read=$register($config)['customerRead'];
$ask=static fn($text)=>$read(['customerID'=>'fixture','content'=>$text,'previousExchange'=>static fn()=>null,'checkSession'=>static function(){}]);
if ($ask('我的钱退回来了吗？')['kind']!=='clarify' || $reads || $models) throw new RuntimeException('missing reference');
$single=CustomerRead::register($defs,2000,static function(){},$complete,5000,false,false,$config)['customerRead'];
if ($single(['customerID'=>'fixture','content'=>'订单号 A101 B202 退回的款项到哪一步了','previousExchange'=>static fn()=>null])['kind']!=='clarify'
    || $reads || $models) throw new RuntimeException('multiple references');
$result=$ask('订单号 LAB404 退回的款项到哪一步了？订单号 LAB101 物流状态');
if ($result['kind']!=='answer' || $reads!==[['fixture','LAB404'],['fixture','LAB101']] || $models) throw new RuntimeException('local pair');
$reads=[];
if ($ask('订单号 A101 退回的款项还要多久？')['kind']!=='pass' || count($models)!==1 || $reads) throw new RuntimeException('fallback');
foreach ([
    ['unknown'=>['aliases'=>['x']]],
    ['order.refund'=>['aliases'=>['物流']]],
    ['order.refund'=>['questions'=>['退款 {uid}']]],
    ['order.refund'=>['questions'=>['退款和物流']]],
    ['order.refund'=>['questions'=>['退款 {ref} {ref}']]],
] as $invalid) {
    try {
        $register($invalid);
        throw new RuntimeException('accepted invalid semantics');
    } catch (InvalidArgumentException $expected) {}
}
