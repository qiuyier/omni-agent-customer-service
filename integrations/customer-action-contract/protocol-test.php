<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require_once __DIR__.'/../host-kit/CustomerAction.php';
use OmniChat\CustomerAction;

$fixture=json_decode(stream_get_contents(STDIN),true,16,JSON_THROW_ON_ERROR);
$definition=$fixture['definition'];
foreach ($fixture['badSchemas'] as $parameters) {
    try { CustomerAction::register([array_merge($definition,['parameters'=>$parameters])]); }
    catch (InvalidArgumentException $e) { continue; }
    throw new RuntimeException('bad schema accepted');
}
$registry=CustomerAction::register([$definition]);
$id=$definition['id'];
$out=[];
foreach ($fixture['cases'] as [$method,$input]) {
    try {
        $out[]=$method==='prepare'?$registry->prepare($id,$input):$registry->validateResult($id,$input);
    } catch (InvalidArgumentException $e) {
        $out[]=null;
    }
}
echo json_encode($out,JSON_THROW_ON_ERROR);
