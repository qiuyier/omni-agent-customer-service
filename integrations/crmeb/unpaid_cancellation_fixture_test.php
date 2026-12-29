<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require_once __DIR__.'/UnpaidCancellationReader.php';
use OmniChat\UnpaidCancellationReader as Reader;

// Fixtures contain only literal test data. No connection is opened in seed mode.
$cases=[
    [21,'cp101',[],'candidate'],
    [22,'cp102',['pay_type'=>'alipay'],'candidate'],
    [21,'cp103',['paid'=>1,'pay_time'=>123],'blocked'],
    [22,'cp104',['is_cancel'=>1],'blocked'],
    [21,'cp105',['trade_no'=>'fixture'],'blocked'],
    [22,'cp106',['pay_type'=>'offline'],'blocked'],
    [21,'cp107',['pay_uid'=>22],'blocked'],
    [22,'cp108',['seckill_id'=>1],'blocked'],
    [21,'cp109',['coupon_id'=>1],'blocked'],
    [22,'cp110',['use_integral'=>'1.00'],'blocked'],
    [21,'cp111',['refund_status'=>1],'blocked'],
    [22,'cp112',['is_del'=>1],'not_visible'],
    [21,'cp113',['is_system_del'=>1],'not_visible'],
    [22,'cp114',['pay_type'=>''],'blocked'],
    [21,'cp115',['pid'=>1],'blocked'],
    [22,'cp116',['pay_price'=>'0.00'],'blocked'],
    [21,'cp117',[],'candidate'],
    [22,'cp117',['paid'=>1],'blocked']
];
if (($argv[1]??'')==='--seed-sql') {
    foreach ($cases as $index=>[$uid,$number,$patch]) {
        $row=$patch+['uid'=>$uid,'order_id'=>$number,'unique'=>'fixture'.$index,
            'pay_uid'=>$uid,'pay_price'=>'10.00','pay_type'=>'weixin','shipping_type'=>1];
        $values=array_map(static fn($value)=>"'".$value."'",$row);
        echo 'INSERT INTO eb_store_order (`'.implode('`,`',array_keys($row)).'`) VALUES ('.implode(',',$values).");\n";
    }
    exit;
}
if (($argv[1]??'')!=='--check' || !getenv('OMNI_LAB_READER_PASSWORD')) exit(2);
function checkLab(bool $ok,string $label): void
{
    if (!$ok) throw new RuntimeException($label);
}
$db=new PDO('mysql:host=127.0.0.1;dbname=omni_read_lab;charset=utf8mb4','lab_reader',
    getenv('OMNI_LAB_READER_PASSWORD'),[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false]);
$db->exec('SET SESSION TRANSACTION READ ONLY');
checkLab(Reader::read($db,'eb_','21','cp101')==='unavailable','transaction required');
$snapshot=static function() use ($db){
    return $db->query('SELECT * FROM eb_store_order ORDER BY id')->fetchAll(PDO::FETCH_ASSOC);
};
$before=$snapshot();
$db->beginTransaction();
checkLab(count($before)===count($cases) && (int)$db->query('SELECT COUNT(*) FROM eb_user')->fetchColumn()===2,'seed');
$counts=[];
$cross=0;
foreach ($cases as $index=>[$uid,$number,$patch,$expected]) {
    $status=Reader::read($db,'eb_',(string)$uid,$number);
    checkLab($status===$expected,'case '.$index.' got '.$status);
    $counts[$status]=($counts[$status]??0)+1;
    if ($number!=='cp117') {
        checkLab(Reader::read($db,'eb_',(string)(43-$uid),$number)==='not_visible','cross account');
        ++$cross;
    }
}
checkLab(Reader::read($db,'eb_','21','cp999')==='not_visible','not found');
checkLab(Reader::read($db,'eb_','21','最新一单')==='invalid_reference','implicit order');
checkLab(Reader::read($db,'eb_','','cp101')==='inactive','missing identity');
$db->rollBack();
checkLab($before===$snapshot(),'changed orders');
echo json_encode(['php'=>PHP_VERSION,'mysql'=>$db->getAttribute(PDO::ATTR_SERVER_VERSION),
    'rows'=>count($cases),'owner'=>$counts,'cross'=>$cross,'unchanged'=>true],JSON_THROW_ON_ERROR).PHP_EOL;
