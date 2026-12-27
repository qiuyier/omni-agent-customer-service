<?php
declare(strict_types=1);
// CLI only: exercise Bridge across independent workers sharing a private directory.
if (PHP_SAPI!=='cli') exit(1);
require __DIR__.'/Bridge.php';
require_once __DIR__.'/CustomerRead.php';
require_once __DIR__.'/OrderShipping.php';
if (!function_exists('pcntl_fork')) throw new RuntimeException('requires pcntl');
$dir=sys_get_temp_dir().'/omni-order-'.bin2hex(random_bytes(8));
mkdir($dir,0700);
$children=[];
function waitFor(callable $ready,string $label): void {
    $until=hrtime(true)+5000000000;
    while (!$ready()) {
        if (hrtime(true)>$until) throw new RuntimeException('timeout: '.$label);
        usleep(5000);
        clearstatcache();
    }
}
function submit(string $id,string $uid='1'): void {
    global $dir,$children;
    $pid=pcntl_fork();
    if ($pid<0) throw new RuntimeException('fork failed');
    if ($pid>0) { $children[]=$pid; return; }

    $config=['enabled'=>true,'origin'=>'http://demo.crmeb.com','allow_local_http'=>true,
        'upstream'=>'http://127.0.0.1:18093','secret'=>str_repeat('s',40),'lock_dir'=>$dir];
    $token='chat_'.str_repeat($uid,43);
    $conv='wbc_'.hash('sha256',$uid);
    $binding=['uid'=>$uid,'expiry'=>time()+60,'session'=>['access_token'=>$token,'conversation_id'=>$conv]];
    $transport=static function($method,$path,$token,$body) use ($conv,$dir,$id) {
        $base=['conversation_id'=>$conv];
        if ($path==='/chat/v1/message-receipt') {
            file_put_contents($dir.'/receipt',$id,FILE_APPEND|LOCK_EX);
            return [200,$base+['event_id'=>$id,'read_allowed'=>true,'accepted'=>false]];
        }
        return [200,$base+['message_id'=>$id,'reply_message_id'=>'r'.$id,'outcome'=>'replied']];
    };
    $read=static function($request) use ($dir,$id) {
        if ($id==='A') {
            touch($dir.'/started');
            waitFor(static fn()=>is_file($dir.'/release'),'release');
        }
        if (in_array($id,['T','E','K'],true)) {
            touch($dir.'/started-'.$id);
            waitFor(static fn()=>is_file($dir.'/release-'.$id),'release '.$id);
            if ($id==='K') exit(23); // worker exits without running Bridge's finally
            $lookup=static function() use ($id) {
                if ($id==='E') throw new PDOException('synthetic database failure');
                usleep(50000);
                return ['paid'=>1,'is_cancel'=>0,'refund_status'=>0,'shipping_type'=>1,'status'=>0];
            };
            $audit=static function($event) use ($dir,$id) {
                file_put_contents($dir.'/outcome-'.$id,$event['outcome']);
            };
            $registry=\OmniChat\CustomerRead::register([\OmniChat\OrderShipping::capability(true,$lookup)],
                $id==='T'?20:2000,$audit);
            return $registry['customerRead']($request);
        }
        $request['rememberRead'](['capability'=>'test.read','reference'=>$id]);
        return ['kind'=>'answer','text'=>'reply'];
    };
    $auth=static fn()=>($id==='X' && is_file($dir.'/logout'))?null:$uid;
    $set=static function($key,$value,$ttl) use ($dir,$id) {
        file_put_contents($dir.'/remember',$id,FILE_APPEND|LOCK_EX);
        return true;
    };
    $bridge=new \OmniChat\Bridge($config,$auth,static fn()=>$binding,$set,$transport,$read);
    $headers=['Host'=>'demo.crmeb.com','Origin'=>$config['origin'],'Content-Type'=>'application/json',
        'Authori-zation'=>'Bearer '.str_repeat($uid,30),'X-Omni-Chat-Token'=>$token];
    [$status]=$bridge->handle('POST','messages',$headers,json_encode(['event_id'=>$id,'content'=>'订单号 A101 发货了吗？']));
    file_put_contents($dir.'/status-'.$id,(string)$status);
    exit(0);
}
try {
    submit('A');
    waitFor(static fn()=>is_file($dir.'/started'),'first lookup');
    foreach (['B','X','C'] as $index=>$id) {
        submit($id);
        waitFor(static fn()=>count(glob($dir.'/send-*.lock'))===$index+2,'queued '.$id);
    }
    touch($dir.'/logout');
    submit('D','2');
    waitFor(static fn()=>is_file($dir.'/status-D'),'independent customer');
    if (file_get_contents($dir.'/receipt')!=='AD') throw new RuntimeException('early preflight');
    touch($dir.'/release');
    foreach (['A','B','C','D','X'] as $id) {
        waitFor(static fn()=>is_file($dir.'/status-'.$id) && filesize($dir.'/status-'.$id)>0,'status '.$id);
        if (file_get_contents($dir.'/status-'.$id)!==($id==='X'?'401':'200')) throw new RuntimeException('status '.$id);
    }
    if (file_get_contents($dir.'/receipt')!=='ADBC' || file_get_contents($dir.'/remember')!=='DABC'
        || glob($dir.'/send-*.lock')) throw new RuntimeException('ordering or cleanup');
    echo "PHP send order, parallel customer, queued logout and cleanup passed\n";
    foreach (['T'=>'timeout','E'=>'error','K'=>'worker exit'] as $id=>$expected) {
        // Status files must be distinct even on case-insensitive filesystems.
        $next='next-'.$id;
        $before=file_get_contents($dir.'/remember');
        submit($id);
        $worker=end($children);
        waitFor(static fn()=>is_file($dir.'/started-'.$id),'blocked '.$id);
        submit($next);
        waitFor(static fn()=>count(glob($dir.'/send-*.lock'))===2,'queued '.$next);
        touch($dir.'/release-'.$id);
        waitFor(static fn()=>is_file($dir.'/status-'.$next) && filesize($dir.'/status-'.$next)>0,'resume '.$next);
        if (pcntl_waitpid($worker,$result)!==$worker) throw new RuntimeException('wait '.$id);
        unset($children[array_search($worker,$children,true)]);
        if (!pcntl_wifexited($result) || pcntl_wexitstatus($result)!==($id==='K'?23:0)
            || file_get_contents($dir.'/status-'.$next)!=='200'
            || file_get_contents($dir.'/remember')!==$before.$next) throw new RuntimeException('recovery '.$id);
        if ($id!=='K' && (file_get_contents($dir.'/status-'.$id)!=='200'
            || file_get_contents($dir.'/outcome-'.$id)!==$expected)) throw new RuntimeException('fault '.$id);
        echo "PHP recovery: ".$expected." passed\n";
    }
    // The next admission must reclaim the dead worker's unlocked ticket.
    submit('R');
    waitFor(static fn()=>is_file($dir.'/status-R') && filesize($dir.'/status-R')>0,'restart');
    if (file_get_contents($dir.'/status-R')!=='200' || glob($dir.'/send-*.lock')) throw new RuntimeException('stale ticket');
} finally {
    touch($dir.'/release');
    foreach ($children as $pid) pcntl_waitpid($pid,$status);
    foreach (glob($dir.'/*') as $path) unlink($path);
    rmdir($dir);
}
