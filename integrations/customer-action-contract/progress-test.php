<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require_once __DIR__.'/../host-kit/ActionProgress.php';
use OmniChat\ActionProgress;
use OmniChat\CustomerAction;

$file=$argv[1]??'';
if (!preg_match('~/omni-progress-[\w-]+/lab\.sqlite$~D',$file) || !is_file($file)) exit(1);
$data=json_decode(stream_get_contents(STDIN),true,16,JSON_THROW_ON_ERROR);
$db=new PDO('sqlite:'.$file);
$db->exec('PRAGMA query_only=ON');
$registry=CustomerAction::register($data['definitions']);
$ask=ActionProgress::create($registry,$db,$data['aliases']);
$replies=$messages=[];
foreach ($data['cases'] as $case) {
    $replies[]=$ask(array_key_exists(2,$case)?$case[2]:$data['actor'],$case[0]);
}
foreach ($data['feedback'] as $result) {
    $messages[]=ActionProgress::feedback($registry,$result['action']??$data['action'],$result);
}
echo json_encode([$replies,$messages],JSON_THROW_ON_ERROR);
