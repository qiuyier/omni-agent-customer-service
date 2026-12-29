<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require_once __DIR__.'/UnpaidCancellationReview.php';
require_once __DIR__.'/../host-kit/ActionIntent.php';
require_once __DIR__.'/../host-kit/ActionDraft.php';

use OmniChat\{UnpaidCancellationReview as Review,ActionIntent,ActionDraft,CustomerAction};

$checks=0;
function expectReview(bool $ok,string $reason): void
{
    global $checks;
    if (!$ok) throw new RuntimeException($reason);
    ++$checks;
}

$definition=Review::definition();
$registry=CustomerAction::register([$definition]);
expectReview($registry->findEnabled($definition['id'])===null,'disabled');
$modelCalls=0;
$recognize=ActionIntent::create($registry,[],static function() use (&$modelCalls){++$modelCalls;});
foreach (['帮我取消未支付订单','帮我取消未支付订单 cp1001','不要取消未支付订单','取消未支付订单成功了吗'] as $text) {
    expectReview($recognize($text)['kind']!=='action','no nomination');
}
expectReview($modelCalls===0,'no model');
try {
    new ActionDraft($registry,$definition['id'],'fictional-session');
    throw new RuntimeException('unexpected draft');
} catch (InvalidArgumentException $expected) { ++$checks; }

$base=[
    'uid'=>12,'order_id'=>'cp1001','pay_uid'=>'12','is_del'=>0,'is_system_del'=>'0',
    'paid'=>'0','is_cancel'=>0,'status'=>0,'refund_status'=>0,'refund_type'=>0,'pid'=>0,
    'pay_type'=>'weixin','trade_no'=>'','pay_time'=>0,'shipping_type'=>'1','pay_price'=>'10.20',
    'virtual_type'=>0,'is_gift'=>0,'store_id'=>0,'combination_id'=>0,'pink_id'=>0,
    'seckill_id'=>0,'bargain_id'=>0,'advance_id'=>0,'coupon_id'=>0,
    'coupon_price'=>'0.00','use_integral'=>'0.00','deduction_price'=>'0.00','gift_price'=>'0.00'
];
$review=static fn($row)=>Review::assess('12','cp1001',$row);
expectReview($review($base)==='candidate','ordinary');
expectReview($review(['pay_type'=>'alipay']+$base)==='candidate','alternative payment');
expectReview(Review::assess('','cp1001',$base)==='inactive','identity');
foreach (['','最新一单','1001','CP1001','cp1001 ','cp1,cp2','cp'.str_repeat('1',31)] as $reference) {
    expectReview(Review::assess('12',$reference,$base)==='invalid_reference','bad reference');
}
expectReview($review(null)==='not_visible','missing');
foreach (['uid'=>13,'order_id'=>'cp1002','is_del'=>1,'is_system_del'=>'1'] as $name=>$value) {
    expectReview($review([$name=>$value]+$base)==='not_visible',$name);
}
foreach (['paid'=>1,'is_cancel'=>'1','pay_uid'=>13,'status'=>1,'refund_status'=>1,'refund_type'=>1,
    'pid'=>-1,'pay_type'=>'offline','trade_no'=>'mock','pay_time'=>1,'shipping_type'=>2,'pay_price'=>'0.00',
    'virtual_type'=>1,'is_gift'=>1,'store_id'=>1,'combination_id'=>1,'pink_id'=>1,'seckill_id'=>1,
    'bargain_id'=>1,'advance_id'=>1,'coupon_id'=>1,'coupon_price'=>'1.00','use_integral'=>'1.00',
    'deduction_price'=>'1.00','gift_price'=>'1.00'] as $name=>$value) {
    expectReview($review([$name=>$value]+$base)==='blocked',$name);
}
foreach ([false,'',null,'unknown',0.0] as $value) {
    expectReview($review(['paid'=>$value]+$base)==='unavailable','invalid paid flag');
}
foreach (array_keys($base) as $field) {
    $incomplete=$base;
    unset($incomplete[$field]);
    expectReview($review($incomplete)!=='candidate','missing '.$field);
}
echo $checks." offline cancellation boundary checks passed\n";
