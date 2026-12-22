<?php
// CLI only: expose the real PHP rules to the combined, in-memory host lab.
if (PHP_SAPI!=='cli') exit(1);
require __DIR__.'/../crmeb/OrderShipping.php';
$cap=\OmniChat\OrderShipping::capability(true,static function($uid,$number) {
    if ($uid!=='fixture') throw new RuntimeException('wrong owner');
    return ['paid'=>1,'is_cancel'=>0,'refund_status'=>0,'shipping_type'=>1,'status'=>1];
});
$input=json_decode(stream_get_contents(STDIN),true,16,JSON_THROW_ON_ERROR);
if (isset($input['params'])) {
    $out=$cap['execute']($input);
} else {
    $input['previousExchange']=static fn()=>null;
    $out=['id'=>$cap['id'],'labels'=>$cap['labels'],'latest'=>$cap['latest'],
        'description'=>$cap['intent']['description'],'prompt'=>$cap['intent']['prompt'],
        'plan'=>$cap['plan']($input),'params'=>$cap['intent']['extract']($input['content'])];
}
echo json_encode($out,JSON_THROW_ON_ERROR);
