<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require_once __DIR__.'/../host-kit/CustomerAction.php';

use OmniChat\CustomerAction;

function checkAction(bool $ok): void
{
    if (!$ok) throw new RuntimeException('action registry mismatch');
}

$entry=['id'=>'repair.book','title'=>'预约维修','description'=>'预约本人设备送修。','enabled'=>true];
$a=CustomerAction::register([$entry]);
$entry['enabled']=false;
$b=CustomerAction::register([$entry]);
$copy=$a->list();
$copy[0]['enabled']=false;
checkAction($a->findEnabled('repair.book')===$a->list()[0]);
checkAction($b->findEnabled('repair.book')===null);
checkAction($a->findEnabled([])===null && $a->findEnabled('unknown')===null);

$called=false;
$handler=static function() use (&$called) { $called=true; };
foreach ([[$entry+['execute'=>$handler]],['index'=>$entry],[array_merge($entry,['title'=>"\xff"])]] as $bad) {
    try { CustomerAction::register($bad); }
    catch (InvalidArgumentException $e) { continue; }
    throw new RuntimeException('unexpected action accepted');
}
checkAction(!$called);

if (($argv[1]??null)==='--shared') {
    $cases=json_decode(stream_get_contents(STDIN),true,16,JSON_THROW_ON_ERROR);
    foreach ($cases['invalid'] as $definitions) {
        try { CustomerAction::register($definitions); }
        catch (InvalidArgumentException $e) { continue; }
        throw new RuntimeException('invalid action accepted');
    }
    $result=[];
    foreach ($cases['good'] as $definitions) {
        $registry=CustomerAction::register($definitions);
        foreach ($registry->list() as $row) {
            checkAction($registry->findEnabled($row['id'])===($row['enabled']?$row:null));
        }
        $result[]=$registry->list();
    }
    echo json_encode($result,JSON_THROW_ON_ERROR);
}
