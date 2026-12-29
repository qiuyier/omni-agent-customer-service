<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require_once __DIR__.'/UnpaidCancellationReader.php';

use OmniChat\UnpaidCancellationReader as Reader;
use OmniChat\UnpaidCancellationReview as Review;

function requireCheck(bool $ok): void
{
    if (!$ok) throw new RuntimeException('check failed');
}

function schemaCheck(PDO $db,string $table): array
{
    $stmt=$db->prepare('SELECT COLUMN_NAME,COLUMN_TYPE FROM information_schema.columns
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?');
    $stmt->execute([$table]);
    $types=$stmt->fetchAll(PDO::FETCH_KEY_PAIR);
    foreach (Reader::INTEGERS as $name) {
        requireCheck(preg_match('/^(tinyint|int)(\(\d+\))?( unsigned)?$/D',$types[$name]??'')===1);
    }
    foreach (Reader::AMOUNTS as $name) {
        requireCheck(in_array($types[$name]??'',['decimal(12,2)','decimal(12,2) unsigned'],true));
    }
    foreach (Reader::TEXT as $name=>$width) requireCheck(($types[$name]??'')==="varchar($width)");
    $stmt=$db->prepare("SELECT INDEX_NAME,GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX)
        FROM information_schema.statistics WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?
        AND NON_UNIQUE=0 GROUP BY INDEX_NAME HAVING MAX(SUB_PART) IS NULL");
    $stmt->execute([$table]);
    requireCheck(in_array('order_id,uid',$stmt->fetchAll(PDO::FETCH_COLUMN,1),true));
    return ['matched_fields'=>count(Reader::fields()),'unique_order_customer'=>true];
}

function realChecks(PDO $db,string $prefix): array
{
    $table=Reader::table($prefix);
    $counts=$db->query("SELECT /*+ MAX_EXECUTION_TIME(2000) */ COUNT(*) orders_total,
        COUNT(DISTINCT uid) owners,COUNT(IF(paid=1,1,NULL)) paid,COUNT(IF(paid=0,1,NULL)) unpaid,
        COUNT(IF(is_cancel=1,1,NULL)) cancelled,COUNT(IF(is_del<>0 OR is_system_del<>0,1,NULL)) hidden,
        COUNT(IF(paid=1 AND is_cancel=1,1,NULL)) paid_and_cancelled FROM $table")->fetch(PDO::FETCH_ASSOC);
    $users=$db->query("SELECT /*+ MAX_EXECUTION_TIME(2000) */ uid FROM ".$prefix."user WHERE uid>0 ORDER BY uid LIMIT 2")
        ->fetchAll(PDO::FETCH_COLUMN);
    $sample=$db->query("SELECT /*+ MAX_EXECUTION_TIME(2000) */ uid,order_id FROM $table ORDER BY id DESC LIMIT 100")
        ->fetchAll(PDO::FETCH_ASSOC);
    $statuses=[];
    $cross=0;
    $empty=0;
    if (!$sample) {
        foreach ($users as $uid) {
            requireCheck(Reader::read($db,$prefix,(string)$uid,'cp1001')==='not_visible');
            ++$empty;
        }
    }
    $other=$db->prepare("SELECT /*+ MAX_EXECUTION_TIME(2000) */ 1 FROM $table WHERE uid=? AND order_id=? LIMIT 1");
    foreach ($sample as $row) {
        $uid=(string)$row['uid'];
        $ref=$row['order_id'];
        $status=Reader::read($db,$prefix,$uid,$ref);
        requireCheck($status!=='unavailable');
        $statuses[$status]=($statuses[$status]??0)+1;
        if (!Review::validReference($ref)) continue;
        foreach ($users as $alt) {
            if ((string)$alt===$uid) continue;
            $other->execute([$alt,$ref]);
            if ($other->fetchColumn()!==false) continue;
            requireCheck(Reader::read($db,$prefix,(string)$alt,$ref)==='not_visible');
            ++$cross;
            break;
        }
    }
    return array_map('intval',$counts)+['sampled'=>count($sample),'results'=>(object)$statuses,
        'real_cross_checks'=>$cross,'empty_lookups'=>$empty];
}

// WHERE 1=0 imports column types, not real records. The CTE exists for one SELECT only.
function fixtureChecks(PDO $db,string $table): array
{
    $fields=Reader::fields();
    $base=array_fill_keys(Reader::INTEGERS,0)+array_fill_keys(Reader::AMOUNTS,'0.00');
    $base=['uid'=>21,'pay_uid'=>21,'shipping_type'=>1,'order_id'=>'cp1001','trade_no'=>'',
        'pay_type'=>'weixin','pay_price'=>'10.20']+$base;
    // Match each CRMEB column, not the connection's default MySQL 8 collation.
    $meta=$db->prepare('SELECT COLUMN_NAME,COLLATION_NAME FROM information_schema.columns
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLLATION_NAME IS NOT NULL');
    $meta->execute([$table]);
    $collations=$meta->fetchAll(PDO::FETCH_KEY_PAIR);
    $casts=[];
    foreach ($fields as $field) {
        if (isset(Reader::TEXT[$field])) {
            $collation=$collations[$field]??'';
            requireCheck(preg_match('/^utf8mb4_[a-z0-9_]+$/D',$collation)===1);
            $casts[]='CAST(? AS CHAR CHARACTER SET utf8mb4) COLLATE '.$collation;
        } else {
            $casts[]=in_array($field,Reader::AMOUNTS,true)?'CAST(? AS DECIMAL(12,2))':'CAST(? AS SIGNED)';
        }
    }
    $sql="WITH fixture_store_order AS (SELECT ".implode(',',$fields)." FROM $table WHERE 1=0 UNION ALL SELECT ".
        implode(',',$casts).") ".Reader::lookupSQL('fixture_');
    $stmt=$db->prepare($sql);
    $cases=[
        'ordinary'=>[[],'candidate'],'other_owner'=>[['uid'=>22],'not_visible'],
        'wrong_number'=>[['order_id'=>'cp1002'],'not_visible'],'customer_deleted'=>[['is_del'=>1],'not_visible'],
        'admin_deleted'=>[['is_system_del'=>1],'not_visible'],'paid'=>[['paid'=>1],'blocked'],
        'already_cancelled'=>[['is_cancel'=>1],'blocked'],'payment_trace'=>[['trade_no'=>'mock'],'blocked'],
        'payment_time'=>[['pay_time'=>1],'blocked'],'offline'=>[['pay_type'=>'offline'],'blocked'],
        'different_payer'=>[['pay_uid'=>22],'blocked'],'refund'=>[['refund_status'=>1],'blocked'],
        'activity'=>[['seckill_id'=>1],'blocked'],'coupon'=>[['coupon_id'=>3],'blocked'],
        'points'=>[['use_integral'=>'1.00'],'blocked'],'split'=>[['pid'=>2],'blocked'],
        'zero_amount'=>[['pay_price'=>'0.00'],'blocked'],'unknown_channel'=>[['pay_type'=>''],'blocked']
    ];
    $out=[];
    foreach ($cases as $name=>[$patch,$expected]) {
        $row=$patch+$base;
        $args=array_map(static fn($key)=>$row[$key],$fields);
        $stmt->execute(array_merge($args,['21','cp1001']));
        $rows=$stmt->fetchAll(PDO::FETCH_ASSOC);
        if (count($rows)!==($expected==='not_visible'?0:1)) {
            fwrite(STDERR,$name.' count '.count($rows));
            throw new RuntimeException('fixture visibility');
        }
        $out[$name]=Review::assess('21','cp1001',$rows[0]??null);
        if ($out[$name]!==$expected) {
            fwrite(STDERR,$name.' '.$out[$name].PHP_EOL);
            throw new RuntimeException('fixture mismatch');
        }
    }
    return $out;
}

if ($argc!==3 || $argv[1]!=='--local-read-only') {
    fwrite(STDERR,"Usage: php unpaid_cancellation_read_lab.php --local-read-only /path/to/CRMEB/.env\n");
    exit(2);
}
$stage='config';
$db=null;
try {
    $cfg=@parse_ini_file($argv[2],true,INI_SCANNER_RAW)['DATABASE']??[];
    requireCheck(($cfg['TYPE']??null)==='mysql' && ($cfg['HOSTPORT']??null)==='3306' &&
        in_array($cfg['HOSTNAME']??null,['mysql','127.0.0.1','localhost'],true) &&
        preg_match('/^[a-zA-Z0-9_]+$/D',$cfg['DATABASE']??'')===1 &&
        isset($cfg['PREFIX'],$cfg['USERNAME'],$cfg['PASSWORD']));
    $table=Reader::table($cfg['PREFIX']);
    $stage='connect';
    $db=new PDO('mysql:host=127.0.0.1;port=3306;dbname='.$cfg['DATABASE'].';charset=utf8mb4',
        $cfg['USERNAME'],$cfg['PASSWORD'],[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_TIMEOUT=>3,PDO::ATTR_EMULATE_PREPARES=>false,(PHP_VERSION_ID>=80400?\Pdo\Mysql::ATTR_MULTI_STATEMENTS:PDO::MYSQL_ATTR_MULTI_STATEMENTS)=>false]);
    unset($cfg['PASSWORD']);
    $stage='read_only';
    $db->exec('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    $db->exec('SET SESSION TRANSACTION READ ONLY');
    $db->exec('SET SESSION MAX_EXECUTION_TIME=2000');
    $db->beginTransaction();
    requireCheck((int)$db->query('SELECT @@session.transaction_read_only')->fetchColumn()===1);
    $stage='schema';
    $schema=schemaCheck($db,$table);
    $stage='live';
    $real=realChecks($db,$cfg['PREFIX']);
    $stage='fixtures';
    $fixtures=fixtureChecks($db,$table);
    $stage='rollback';
    $db->rollBack();
    echo json_encode(['read_only'=>true,'schema'=>$schema,'real'=>$real,'synthetic'=>$fixtures,
        'coverage'=>$real['sampled']?'review_sample_counts':'no_real_orders'],JSON_THROW_ON_ERROR|JSON_PRETTY_PRINT).PHP_EOL;
} catch (Throwable $error) {
    if ($db && $db->inTransaction()) $db->rollBack();
    fwrite(STDERR,"Read-only check failed at ".$stage." (".(int)$error->getCode().")\n");
    exit(1);
}
