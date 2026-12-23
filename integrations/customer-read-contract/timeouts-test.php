<?php
declare(strict_types=1);
require __DIR__.'/../crmeb/CustomerRead.php';
require __DIR__.'/../crmeb/OrderShipping.php';
use OmniChat\CustomerRead;
use OmniChat\OrderShipping;

if (CustomerRead::DEFAULT_READ_TIMEOUT_MS!==2000 || CustomerRead::DEFAULT_INTENT_TIMEOUT_MS!==5000) {
    throw new RuntimeException('unexpected defaults');
}
foreach ([[2000,null,[5000,2000]],[800,null,[5000,800]],[2000,900,[900,2000]],[10,800,[800,10]]] as [$read,$intent,$expected]) {
    $budgets=$events=[];
    $lookup=static function($uid,$number,$limit) use (&$budgets){
        $budgets[]=$limit;
        if ($limit===10) usleep(20000);
        return null;
    };
    $complete=static function($messages,$limit) use (&$budgets){
        $budgets[]=$limit;
        usleep(20000);
        return 'order.shipping';
    };
    $audit=static function($event) use (&$events){$events[]=$event['outcome'];};
    $args=[[OrderShipping::capability(true,$lookup)],$read,$audit,$complete];
    if ($intent!==null) $args[]=$intent;
    $registry=CustomerRead::register(...$args);
    $answer=$registry['customerRead'](['content'=>'订单号 A101 仓库安排了吗？','customerID'=>'owner','previousExchange'=>static fn()=>null]);
    if ($budgets!==$expected || $events!==['selected',$read===10?'timeout':'not_found'] ||
        $answer['kind']!==($read===10?'unavailable':'answer')) throw new RuntimeException('read and intent limits coupled');
}
foreach ([0,10001] as $limit) {
    try { CustomerRead::register([],2000,null,null,$limit); throw new RuntimeException('accepted bad intent limit'); }
    catch (InvalidArgumentException $ok) {}
}
