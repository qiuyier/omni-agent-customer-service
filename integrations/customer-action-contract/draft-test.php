<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require_once __DIR__.'/../host-kit/ActionDraft.php';
use OmniChat\ActionDraft;
use OmniChat\CustomerAction;

$data=json_decode(stream_get_contents(STDIN),true,16,JSON_THROW_ON_ERROR);
$registry=CustomerAction::register($data['definitions']);
$out=[];
foreach ($data['cases'] as $case) {
    $draft=new ActionDraft($registry,$case['id'],'session-a',$case['options']);
    $rows=[];
    foreach ($case['turns'] as [$text]) {
        $rows[]=$text===null?$draft->view('session-a'):$draft->reply('session-a',$text);
    }
    $out[]=$rows;
}
$now=0;
$draft=new ActionDraft($registry,'repair.book','A',['now'=>static function() use (&$now) {return $now;}]);
$copy=$draft->reply('A','空调');
$copy['params']->device='changed';
if ($draft->reply('B','取消')!==['status'=>'inactive'] || $draft->view('A')['params']->device!=='空调') {
    throw new RuntimeException('binding or snapshot');
}
$now=300000;
if ($draft->reply('A','明天')!==['status'=>'inactive']) throw new RuntimeException('expiry');
echo json_encode($out,JSON_THROW_ON_ERROR);
