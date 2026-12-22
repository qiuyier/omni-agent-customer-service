<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require __DIR__.'/../crmeb/CustomerRead.php';
require __DIR__.'/../crmeb/OrderShipping.php';
use OmniChat\CustomerRead;
use OmniChat\OrderShipping;
function verify($ok) { if (!$ok) throw new RuntimeException('registration contract failed'); }
$calls=[];
$entry=static function($id) use (&$calls) {
    return ['id'=>$id,'enabled'=>true,'match'=>static function($r) use ($id) {
        verify(!isset($r['customerID']));
        return strpos($r['content'],$id)!==false;
    },'read'=>static function($r) use ($id,&$calls) {
        $calls[]=[$id,$r['customerID']];
        return ['kind'=>'answer','text'=>$id];
    }];
};
$a=$entry('alpha'); $b=$entry('beta'); $off=$entry('off');
unset($off['enabled']);
$off['match']=static function(){throw new RuntimeException('disabled matcher invoked');};
$registry=CustomerRead::register([$a,$b,$off]);
$a['enabled']=false;
verify($registry['list']===[['id'=>'alpha','enabled'=>true],['id'=>'beta','enabled'=>true],['id'=>'off','enabled'=>false]]);
$ask=static fn($content)=>$registry['customerRead'](['customerID'=>'owner','content'=>$content,'previousExchange'=>static function(){throw new RuntimeException('unexpected history');}]);
verify($ask('off')['kind']==='pass' && $ask('alpha beta')['kind']==='clarify' && !$calls);
verify($ask('beta')['text']==='beta' && $ask('alpha')['text']==='alpha');
verify($calls===[['beta','owner'],['alpha','owner']]);
foreach ([[$a,$a],[['id'=>'bad id']+$a],[['enabled'=>'false']+$a],[['read'=>null]+$a]] as $defs) {
    try {CustomerRead::register($defs);throw new RuntimeException('invalid registration accepted');}
    catch (InvalidArgumentException $expected) {}
}
$histories=0;
$order=OrderShipping::capability(true,static function($uid,$number){
    verify($uid==='owner' && $number==='A123');
    return ['paid'=>1,'is_cancel'=>0,'refund_status'=>0,'shipping_type'=>1,'status'=>1];
});
$read=CustomerRead::register([$order,$b])['customerRead'];
$result=$read(['customerID'=>'owner','content'=>'订单号：A123','previousExchange'=>static function()use(&$histories){
    $histories++;
    return ['question'=>'我的订单发货了吗？','answer'=>OrderShipping::ASK];
}]);
verify($histories===1 && $result['kind']==='answer');
