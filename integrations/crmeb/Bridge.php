<?php
declare(strict_types=1);

namespace OmniChat;

/** Host-side adapter only. Never put CRMEB credentials into the chat gateway. */
final class Bridge
{
    private array $config;
    private $authenticate;
    private $get;
    private $set;
    private $transport;
    private $customerRead;

    public function __construct(array $config, callable $authenticate, callable $get, callable $set, ?callable $transport = null, ?callable $customerRead = null)
    {
        $this->config = $config;
        $this->authenticate = $authenticate;
        $this->get = $get;
        $this->set = $set;
        $this->transport = $transport;
        $this->customerRead = $customerRead;
    }

    /** Returns [HTTP status, JSON object]. No upstream diagnostic or credential errors escape. */
    public function handle(string $method, string $action, array $headers, string $body, string $query = ''): array
    {
        $leaveSend=null;
        try {
            if (($this->config['enabled'] ?? false) !== true) return $this->error(404);
            $origin = $this->config['origin'] ?? '';
            $url = parse_url($origin);
            $secret = $this->config['secret'] ?? '';
            if (!$url || !isset($url['host'], $url['scheme']) || isset($url['user']) || isset($url['pass']) ||
                isset($url['path']) || isset($url['query']) || isset($url['fragment']) ||
                !in_array($url['scheme'], ['https', 'http'], true) ||
                ($url['scheme'] === 'http' && ($this->config['allow_local_http'] ?? false) !== true) ||
                !preg_match('/\A[A-Za-z0-9_-]{32,128}\z/D', $secret) || strpos($secret, 'chat_') === 0 ||
                !preg_match('/\Ahttp:\/\/127\.0\.0\.1:([0-9]{1,5})\z/D', $this->config['upstream'] ?? '', $match) ||
                (int)$match[1] < 1 || (int)$match[1] > 65535) return $this->error(503);
            $h = array_change_key_case($headers, CASE_LOWER);
            $host = $url['host'] . (isset($url['port']) ? ':' . $url['port'] : '');
            if (($h['host'] ?? '') !== $host || ($h['sec-fetch-site'] ?? '') === 'cross-site' ||
                (isset($h['origin']) && $h['origin'] !== $origin) ||
                ($method === 'POST' && ($h['origin'] ?? '') !== $origin)) return $this->error(403);
            if ($query !== '' || !in_array($action, ['session', 'messages', 'message-receipt', 'handoff', 'consultations'], true)) return $this->error(400);
            if (($action !== 'messages' && $method !== 'POST') || !in_array($method, ['GET', 'POST'], true)) return $this->error(405);
            if (strlen($body) > 32768) return $this->error(413);
            if ($method === 'POST' && strtolower(trim(explode(';', $h['content-type'] ?? '')[0])) !== 'application/json') return $this->error(415);
            $input = $method === 'POST' ? json_decode($body, false, 16, JSON_THROW_ON_ERROR) : new \stdClass();
            if (!$input instanceof \stdClass || ($method === 'GET' && $body !== '')) return $this->error(400);
            $input = (array)$input;
            $allowed = in_array($action, ['messages', 'message-receipt'], true) ? ['event_id', 'content'] : [];
            if (in_array($action, ['handoff', 'consultations'], true) && ($this->config['human_enabled'] ?? false) !== true) return $this->error(404);
            if (array_diff(array_keys($input), $allowed)) return $this->error(400);
            if (in_array($action, ['messages', 'message-receipt'], true) && $method === 'POST' &&
                (count($input) !== 2 || !is_string($input['event_id'] ?? null) || !is_string($input['content'] ?? null) ||
                 !preg_match('/\A[A-Za-z0-9_-]{1,128}\z/D', $input['event_id']) || trim($input['content']) === '' || strlen($input['content']) > 4000)) return $this->error(400);
            // CRMEB's actual H5 header, kept separate from the chat capability.
            if (isset($h['authorization']) || !preg_match('/\ABearer ([A-Za-z0-9_.-]{20,4096})\z/D', $h['authori-zation'] ?? '', $m)) return $this->error(401);
            $login = $m[1];
            $uid = $this->user($login);
            if ($uid === null) return $this->error(401);
            $key = 'omni-chat:v1:' . hash_hmac('sha256', $login, $secret);
            if ($action === 'session') return $this->session($login, $uid, $key, $secret);
            $token = $h['x-omni-chat-token'] ?? '';
            $binding = ($this->get)($key);
            if (!$this->bound($binding, $uid, $token)) return $this->error(401);
            $pendingRead=null;
            if ($action === 'messages' && $method === 'POST' && $this->customerRead !== null) {
                $leaveSend=$this->enterSend($binding['session']['conversation_id']);
                if ($leaveSend===null) return $this->error(429);
                if ($this->user($login)!==$uid || !$this->bound(($this->get)($key),$uid,$token)) return $this->error(401);
                [$status,$receipt]=$this->send('POST','/chat/v1/message-receipt',$token,$input);
                if ($this->user($login)!==$uid || !$this->bound(($this->get)($key),$uid,$token)) return $this->error(401);
                if ($status!==200) {
                    if ($status===401 && !(($this->set)($key,[],1))) return $this->error(503);
                    return $this->error(in_array($status,[400,401,403,409,429],true)?$status:503);
                }
                if (($receipt['conversation_id']??null)!==$binding['session']['conversation_id'] ||
                    ($receipt['event_id']??null)!==$input['event_id'] || !is_bool($receipt['read_allowed']??null) ||
                    !is_bool($receipt['accepted']??null) ||
                    ($receipt['read_allowed'] && $receipt['accepted'] && ($receipt['retry_allowed']??null)!==true)) return $this->error(503);
                if ($receipt['read_allowed']) {
                    require_once __DIR__ . '/CustomerRead.php';
                    $readKey=$key.':read:'.hash('sha256',$token);
                    $request = ['customerID'=>$uid,'content'=>$input['content'],'previousExchange'=>function () use ($token,$binding,$key,$uid,$login,$readKey) {
                        [$code,$history] = $this->send('GET','/chat/v1/messages',$token,null);
                        if ($this->user($login)!==$uid || !$this->bound(($this->get)($key),$uid,$token)) throw new \RuntimeException('session changed');
                        if ($code!==200) throw new \RuntimeException('history unavailable');
                        $previous=CustomerRead::previous($history,$binding['session']['conversation_id']);
                        if ($previous===null) return null;
                        [$q,$a]=array_slice($history['messages'],-2);
                        $last=($this->get)($readKey);
                        $valid=is_array($last) && ($last['until']??0)>time() && ($last['question']??null)===$q['id']
                            && isset($a['id']) && ($last['reply']??null)===$a['id']
                            && ($last['answer']??null)===hash('sha256',$a['content']);
                        return $previous+['readContext'=>$valid?$last['context']:null];
                    }];
                    $request['rememberRead']=static function(array $context) use (&$pendingRead) { $pendingRead=$context; };
                    $request['checkSession']=function() use ($login,$uid,$key,$token) {
                        if ($this->user($login)!==$uid || !$this->bound(($this->get)($key),$uid,$token)) throw new \RuntimeException('session changed');
                    };
                    $answer = CustomerRead::text(($this->customerRead)($request));
                    if ($this->user($login)!==$uid || !$this->bound(($this->get)($key),$uid,$token)) return $this->error(401);
                    if ($answer !== null) $input['host_reply'] = $answer;
                }
            }
            [$code, $data] = $this->send($method, '/chat/v1/' . $action, $token, $method === 'POST' ? $input : null);
            // Logout during upstream execution must not return history/replies.
            if ($this->user($login) !== $uid || !$this->bound(($this->get)($key), $uid, $token)) return $this->error(401);
            if ($code === 401) {
                // Gateway restart invalidates its in-memory capability. Do not
                // return that same cached token on the browser's next exchange.
                if (!(($this->set)($key, [], 1))) return $this->error(503);
                return $this->error(401);
            }
            if (!in_array($code, [200, 201], true)) return $this->error(in_array($code, [400, 401, 403, 409, 413, 429, 503], true) ? $code : 502);
            if ($pendingRead!==null && isset($input['host_reply']) && ($data['outcome']??null)==='replied'
                && ($data['conversation_id']??null)===$binding['session']['conversation_id']
                && !empty($data['message_id']) && !empty($data['reply_message_id'])) {
                $ttl=min(300,$binding['expiry']-time());
                try {
                    if ($ttl>0) ($this->set)($readKey,['until'=>time()+$ttl,'question'=>$data['message_id'],
                        'reply'=>$data['reply_message_id'],'answer'=>hash('sha256',$input['host_reply']),'context'=>$pendingRead],$ttl);
                } catch (\Throwable $ignored) { /* A saved reply must not be retried for a cache miss. */ }
            }
            if ($action === 'consultations' && $code === 200) {
                // Drop only this login's old binding; a lost response cannot advance a newer round.
                if (!(($this->set)($key, [], 1))) return $this->error(503);
            }
            return [$code, $data];
        } catch (\JsonException $e) {
            return $this->error(400);
        } catch (\Throwable $e) {
            return $this->error(503);
        } finally {
            if ($leaveSend!==null) $leaveSend();
        }
    }

    // PHP workers share a private local lock directory. Under a short admission
    // lock, claim a ticket and snapshot ALL older tickets for this conversation.
    // Waiting on all predecessors also handles a queued worker exiting early.
    private function enterSend(string $conversation): ?callable
    {
        $dir=$this->config['lock_dir']??'';
        if ($dir==='' || (!is_dir($dir) && !mkdir($dir,0700,true) && !is_dir($dir))) {
            throw new \RuntimeException('missing send lock directory');
        }
        $guard=fopen($dir.'/send.lock','c');
        if (!$guard || !flock($guard,LOCK_EX)) throw new \RuntimeException('send admission failed');
        $prefix=$dir.'/send-'.hash('sha256',$conversation).'-';
        $prior=[];
        $free=null;
        try {
            clearstatcache();
            for ($i=0;$i<8;$i++) {
                $path=$prefix.$i.'.lock';
                if (!is_file($path)) {
                    $free=$free??$path;
                    continue;
                }
                $file=fopen($path,'r');
                if (!$file) throw new \RuntimeException('ticket unavailable');
                if (flock($file,LOCK_SH|LOCK_NB,$busy)) {
                    // No owner: a previous worker exited without cleanup.
                    fclose($file);
                    $free=$free??$path;
                } elseif ($busy) {
                    $prior[]=$file;
                } else {
                    throw new \RuntimeException('ticket check failed');
                }
            }
            if ($free===null) return null;
            $ticket=fopen($free,'c');
            if (!$ticket || !flock($ticket,LOCK_EX|LOCK_NB)) throw new \RuntimeException('ticket unavailable');
        } finally {
            flock($guard,LOCK_UN);
        }
        $leave=static function() use ($ticket,$free,$guard) {
            if (flock($guard,LOCK_EX)) {
                unlink($free);
                flock($guard,LOCK_UN);
            }
            fclose($ticket);
            fclose($guard);
        };
        $until=hrtime(true)+15000000000;
        foreach ($prior as $file) {
            while (!flock($file,LOCK_SH|LOCK_NB,$busy)) {
                if (!$busy || hrtime(true)>=$until) {
                    $leave();
                    return null;
                }
                usleep(10000);
            }
            fclose($file);
        }
        return $leave;
    }

    private function user(string $token): ?string
    {
        try {
            $uid = ($this->authenticate)($token);
            return is_string($uid) && preg_match('/\A[1-9][0-9]{0,19}\z/D', $uid) ? $uid : null;
        } catch (\Throwable $e) { return null; }
    }

    private function bound($binding, string $uid, string $token): bool
    {
        return is_array($binding) && ($binding['uid'] ?? null) === $uid &&
            is_int($binding['expiry'] ?? null) && $binding['expiry'] > time() &&
            preg_match('/\Achat_[A-Za-z0-9_-]{43}\z/D', $token) === 1 &&
            is_string($binding['session']['access_token'] ?? null) && hash_equals($binding['session']['access_token'], $token);
    }

    private function session(string $login, string $uid, string $key, string $secret): array
    {
        // Fixed-size lock stripes prevent unbounded files and concurrent mint storms.
        $dir = $this->config['lock_dir'] ?? '';
        if ($dir === '' || (!is_dir($dir) && !mkdir($dir, 0700, true) && !is_dir($dir))) return $this->error(503);
        $lock = fopen($dir . '/' . (hexdec(substr(hash('sha256', $key), 0, 2)) % 64) . '.lock', 'c');
        if (!$lock) return $this->error(503);
        try {
            if (!flock($lock, LOCK_EX | LOCK_NB)) return $this->error(429);
            $b = ($this->get)($key);
            if ($this->bound($b, $uid, $b['session']['access_token'] ?? '') && $b['expiry'] > time() + 30) {
                if ($this->user($login) !== $uid) return $this->error(401);
                return [200, $b['session']];
            }
            [$code, $data] = $this->send('POST', '/internal/chat/sessions', $secret, ['customer_id' => $uid]);
            // Go emits RFC3339Nano; PHP 7.4 strtotime rejects 7..9 fractional digits.
            // Drop only a validated fraction, rounding expiry DOWN, never extending it.
            $expiry = false;
            if (is_string($data['expires_at'] ?? null) && preg_match('/\A([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})(?:\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})\z/D', $data['expires_at'], $timeParts)) {
                $expiry = strtotime($timeParts[1] . $timeParts[2]);
            }
            if ($code !== 201 || array_diff(array_keys($data), ['access_token', 'expires_at', 'conversation_id']) ||
                !is_string($data['access_token'] ?? null) || !preg_match('/\Achat_[A-Za-z0-9_-]{43}\z/D', $data['access_token']) ||
                !is_string($data['conversation_id'] ?? null) || !preg_match('/\Awbc_[a-f0-9]{64}\z/D', $data['conversation_id']) ||
                $expiry === false || $expiry <= time() || $expiry > time() + 900) return $this->error(502);
            if ($this->user($login) !== $uid) return $this->error(401);
            $ttl = $expiry - time();
            if ($ttl <= 0) return $this->error(502);
            if (!(($this->set)($key, ['uid' => $uid, 'expiry' => $expiry, 'session' => $data], $ttl))) return $this->error(503);
            return [200, $data];
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    private function send(string $method, string $path, string $token, ?array $body): array
    {
        require_once __DIR__ . '/Transport.php';
        return Transport::send($this->config, $method, $path, $token, $body, $this->transport);
    }

    private function error(int $status): array
    {
        return [$status, ['error' => $status === 401 ? 'authentication_required' : 'request_rejected']];
    }
}
