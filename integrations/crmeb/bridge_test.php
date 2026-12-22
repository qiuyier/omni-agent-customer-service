<?php
declare(strict_types=1);
require __DIR__ . '/Bridge.php';

$cache = []; $calls = 0; $revoked = []; $hook = null;
$a = str_repeat('a', 30); $b = str_repeat('b', 30); $sameUser = str_repeat('c', 30);
$config = ['enabled' => true, 'origin' => 'http://demo.crmeb.com', 'allow_local_http' => true,
    'upstream' => 'http://127.0.0.1:18093', 'secret' => str_repeat('s', 40),
    'lock_dir' => sys_get_temp_dir() . '/omni-bridge-unit-' . getmypid()];
$auth = static function ($t) use (&$revoked, $a, $b, $sameUser) { return isset($revoked[$t]) ? null : ([$a => '3', $b => '4', $sameUser => '3'][$t] ?? null); };
$get = static function ($k) use (&$cache) { return $cache[$k] ?? null; };
$set = static function ($k, $v, $ttl) use (&$cache) { $cache[$k] = $v; return true; };
$transport = static function ($method, $path, $token, $body) use (&$calls, &$hook) {
    ++$calls;
    if ($hook) return $hook($method, $path, $token, $body);
    if ($path === '/internal/chat/sessions') return [201, [
        'access_token' => 'chat_' . str_pad((string)$calls, 43, 'a'),
        'expires_at' => gmdate('Y-m-d\TH:i:s', time() + 300) . '.123456789Z',
        'conversation_id' => 'wbc_' . hash('sha256', $body['customer_id'])]];
    return [200, ['messages' => []]];
};
$bridge = new \OmniChat\Bridge($config, $auth, $get, $set, $transport);
$headers = static function ($login, $chat = '') { return ['Host' => 'demo.crmeb.com', 'Origin' => 'http://demo.crmeb.com',
    'Content-Type' => 'application/json', 'Authori-zation' => 'Bearer ' . $login, 'X-Omni-Chat-Token' => $chat]; };
$passed = 0;
function check($condition, $name) { global $passed; if (!$condition) throw new RuntimeException($name); ++$passed; }
try {
    [$code, $s1] = $bridge->handle('POST', 'session', $headers($a), '{}'); check($code === 200, 'first session');
    $before = $calls;
    [$code, $again] = $bridge->handle('POST', 'session', $headers($a), '{}'); check($code === 200 && $again === $s1 && $calls === $before, 'refresh reuse');
    [$code, $s2] = $bridge->handle('POST', 'session', $headers($b), '{}'); check($code === 200 && $s1['conversation_id'] !== $s2['conversation_id'], 'user isolation');
    check($bridge->handle('GET', 'messages', $headers($b, $s1['access_token']), '')[0] === 401, 'foreign capability');
    check($bridge->handle('GET', 'messages', $headers($sameUser, $s1['access_token']), '')[0] === 401, 'same uid different login');
    check($bridge->handle('GET', 'messages', $headers($a, $s1['access_token']), '')[0] === 200, 'owner access');
    $key = 'omni-chat:v1:' . hash_hmac('sha256', $a, $config['secret']);
    $receiptBody = '{"event_id":"receipt-1","content":"test"}';
    $reads=0;
    $guarded=new \OmniChat\Bridge($config,$auth,$get,$set,$transport,static function() use (&$reads) {
        ++$reads;
        return ['kind'=>'answer','text'=>'safe'];
    });
    foreach ([false,true,null] as $allowed) {
        $sent=null;
        $hook=static function($method,$path,$token,$body) use ($allowed,$s1,&$sent) {
            if ($path==='/chat/v1/message-receipt') return [200,['event_id'=>'receipt-1',
                'conversation_id'=>$s1['conversation_id'],'read_allowed'=>$allowed,'accepted'=>false]];
            $sent=$body;
            return [200,[]];
        };
        $code=$guarded->handle('POST','messages',$headers($a,$s1['access_token']),$receiptBody)[0];
        check($code===($allowed===null?503:200) && ($sent['host_reply']??null)===($allowed?'safe':null),'read gate');
        check(($sent===null)===($allowed===null),'forward only on valid preflight');
    }
    check($reads===1,'read only when permitted');
    require_once __DIR__.'/OrderShipping.php';
    $orders=[]; $classifications=0; $messages=[];
    $lookup=static function($uid,$number) use (&$orders) {
        $orders[]=[$uid,$number];
        return ['paid'=>1,'is_cancel'=>0,'refund_status'=>0,'shipping_type'=>1,'status'=>0];
    };
    $registry=\OmniChat\CustomerRead::register([\OmniChat\OrderShipping::capability(true,$lookup)],2000,
        static function(){},static function()use(&$classifications){++$classifications;return 'order.shipping';});
    $hook=static function($method,$path,$token,$body)use(&$messages,$s1) {
        $base=['conversation_id'=>$s1['conversation_id']];
        if ($path==='/chat/v1/message-receipt') return [200,$base+['event_id'=>$body['event_id'],'read_allowed'=>true,'accepted'=>false]];
        if ($method==='GET') return [200,$base+['status'=>'bot_active','messages'=>$messages]];
        $id=$body['event_id'];
        $messages=[['role'=>'customer','id'=>$id,'content'=>$body['content']],
            ['role'=>'bot','id'=>'r'.$id,'content'=>$body['host_reply']??'ordinary','reply_to_message_id'=>$id]];
        return [200,$base+['message_id'=>$id,'reply_message_id'=>'r'.$id,'outcome'=>'replied']];
    };
    $multi=new \OmniChat\Bridge($config,$auth,$get,$set,$transport,$registry['customerRead']);
    $turn=static function($text)use($multi,$headers,$a,$s1,&$messages){
        static $n=0;
        $body=json_encode(['event_id'=>'turn'.(++$n),'content'=>$text]);
        check($multi->handle('POST','messages',$headers($a,$s1['access_token']),$body)[0]===200,'turn '.$n);
        return $messages[1]['content'];
    };
    check($turn('我买的东西仓库安排寄走了吗？')!=='ordinary','model clarification');
    check($turn('最近那笔')==='这笔订单尚未发货。','follow latest');
    check($turn('那另一笔呢？')===\OmniChat\OrderShipping::ASK && count($orders)===1,'no inferred second order');
    $turn('是 A123');
    $turn('再查一下');
    $turn('那 B456 呢？');
    check($orders===[['3',null],['3','A123'],['3','A123'],['3','B456']],'refresh and switch');
    $messages[1]['id']='different';
    check($turn('再查一下')==='ordinary','mismatched reply');
    $turn('订单号 C789 发货了吗？');
    $cache[$key.':read:'.hash('sha256',$s1['access_token'])]['until']=time()-1;
    check($turn('现在呢')==='ordinary' && count($orders)===5 && $classifications===1,'expired context cannot trigger model or read');
    $turn('我的订单发货了吗？');
    check($turn('A123 B456')!=='这笔订单尚未发货。' && count($orders)===5,'never concatenate order numbers');
    $hook = static function ($method, $path, $token, $body) {
        check($method === 'POST' && $path === '/chat/v1/message-receipt' && $body === ['event_id'=>'receipt-1','content'=>'test'], 'receipt exact upstream');
        return [200, ['accepted'=>true,'message_id'=>'m1']];
    };
    check($bridge->handle('POST', 'message-receipt', $headers($a, $s1['access_token']), $receiptBody)[1]['accepted'] === true, 'receipt accepted');
    $before = $calls;
    check($bridge->handle('POST', 'message-receipt', $headers($b, $s1['access_token']), $receiptBody)[0] === 401, 'receipt foreign login');
    check($bridge->handle('POST', 'message-receipt', $headers($sameUser, $s1['access_token']), $receiptBody)[0] === 401, 'receipt different login same uid');
    check($bridge->handle('GET', 'message-receipt', $headers($a, $s1['access_token']), '')[0] === 405, 'receipt post only');
    check($bridge->handle('POST', 'message-receipt', $headers($a, $s1['access_token']), '{"event_id":"x","content":"test","conversation_id":"other"}')[0] === 400, 'receipt forged conversation');
    check($bridge->handle('POST', 'message-receipt', $headers($a, $s1['access_token']), '{}')[0] === 400, 'receipt required fields');
    check($calls === $before, 'receipt invalid requests never reach upstream');
    $hook = static function () { return [409, ['error'=>'conflict']]; };
    check($bridge->handle('POST', 'message-receipt', $headers($a, $s1['access_token']), $receiptBody)[0] === 409, 'receipt conflict');
    $hook = static function () use (&$revoked, $a) { $revoked[$a] = true; return [200, ['accepted'=>true,'message_id'=>'private']]; };
    check($bridge->handle('POST', 'message-receipt', $headers($a, $s1['access_token']), $receiptBody)[0] === 401, 'receipt logout while querying');
    unset($revoked[$a]); $hook = null;
    $saved = $cache[$key]; $cache[$key]['expiry'] = time() - 1;
    check($bridge->handle('GET', 'messages', $headers($a, $s1['access_token']), '')[0] === 401, 'expired binding');
    $cache[$key] = $saved;
    $lock = fopen($config['lock_dir'] . '/' . (hexdec(substr(hash('sha256', $key), 0, 2)) % 64) . '.lock', 'c');
    flock($lock, LOCK_EX | LOCK_NB);
    check($bridge->handle('POST', 'session', $headers($a), '{}')[0] === 429, 'concurrent mint busy');
    flock($lock, LOCK_UN); fclose($lock);
    foreach (['{"customer_id":"4"}', '{"conversation_id":"fake"}', '[]', 'null', '{'] as $body) check($bridge->handle('POST', 'session', $headers($a), $body)[0] === 400, 'untrusted identity/body');
    $h = $headers($a); $h['Origin'] = 'http://evil.test'; check($bridge->handle('POST', 'session', $h, '{}')[0] === 403, 'origin');
    $h = $headers($a); unset($h['Origin']); check($bridge->handle('POST', 'session', $h, '{}')[0] === 403, 'missing origin');
    $h = $headers($a); $h['Host'] = 'evil.test'; check($bridge->handle('POST', 'session', $h, '{}')[0] === 403, 'host');
    $h = $headers($a); $h['Authorization'] = 'Bearer other'; check($bridge->handle('POST', 'session', $h, '{}')[0] === 401, 'ambiguous credential');
    check($bridge->handle('POST', 'session', $headers('invalid'), '{}')[0] === 401, 'invalid token');
    check($bridge->handle('GET', 'messages', $headers($a, $s1['access_token']), '', 'uid=4')[0] === 400, 'query identity');
    check($bridge->handle('POST', 'messages', $headers($a, $s1['access_token']), '{"event_id":"x","content":"test","role":"human_agent"}')[0] === 400, 'role injection');
    $hook = static function () use (&$revoked, $a) { $revoked[$a] = true; return [200, ['messages' => ['private']]]; };
    check($bridge->handle('GET', 'messages', $headers($a, $s1['access_token']), '')[0] === 401, 'logout during request');
    $before = $calls;
    check($bridge->handle('GET', 'messages', $headers($a, $s1['access_token']), '')[0] === 401 && $before === $calls, 'logout before request');
    $hook = static function () { return [302, ['secret' => 'do not disclose']]; };
    $error = $bridge->handle('GET', 'messages', $headers($b, $s2['access_token']), '');
    check($error[0] === 502 && strpos(json_encode($error), 'disclose') === false, 'sanitized upstream redirect');
    $off = new \OmniChat\Bridge([], $auth, $get, $set, $transport);
    check($off->handle('POST', 'session', $headers($b), '{}')[0] === 404, 'disabled');
    $bad = $config; $bad['upstream'] = 'http://example.com';
    check((new \OmniChat\Bridge($bad, $auth, $get, $set, $transport))->handle('POST', 'session', $headers($b), '{}')[0] === 503, 'upstream boundary');
    $cache = []; $hook = null;
    [$code, $beforeRestart] = $bridge->handle('POST', 'session', $headers($b), '{}');
    check($code === 200, 'pre restart session');
    $hook = static function () { return [401, ['error' => 'unauthorized']]; };
    check($bridge->handle('GET', 'messages', $headers($b, $beforeRestart['access_token']), '')[0] === 401, 'restart invalid capability');
    $hook = null;
    [$code, $afterRestart] = $bridge->handle('POST', 'session', $headers($b), '{}');
    check($code === 200 && $afterRestart['access_token'] !== $beforeRestart['access_token'] && $afterRestart['conversation_id'] === $beforeRestart['conversation_id'], 'restart remints stable conversation');
    $cache = [];
    $noCache = new \OmniChat\Bridge($config, $auth, $get, static function () { return false; }, $transport);
    check($noCache->handle('POST', 'session', $headers($b), '{}')[0] === 503, 'cache failure closed');
    $hook = static function () use (&$revoked, $b, $s2) { $revoked[$b] = true; return [201, $s2]; };
    check($bridge->handle('POST', 'session', $headers($b), '{}')[0] === 401, 'logout during mint');
    echo json_encode(['passed' => $passed]) . PHP_EOL;
} finally {
    // Only our per-process temporary lock files; no recursive directory deletion.
    foreach (glob($config['lock_dir'] . '/*.lock') ?: [] as $file) unlink($file);
    if (is_dir($config['lock_dir'])) rmdir($config['lock_dir']);
}
