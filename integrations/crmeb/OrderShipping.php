<?php
declare(strict_types=1);
namespace OmniChat;

/** One opt-in host capability. No prompt, credentials, free SQL or raw DB text. */
final class OrderShipping
{
    const ASK = '要查最近一笔订单，还是按订单号查？你可以回复“最近那笔”或“订单号：…”。';

    // Classify before reading either the order DB or the conversation history.
    public static function intent(string $text): array
    {
        // Never turn two separate identifiers into a new order number.
        if (preg_match('/[A-Za-z0-9_-]\s+[A-Za-z0-9_-]/u',$text)) return ['other',null];
        $q = preg_replace('/\s+/u', '', trim($text));
        $q = preg_replace('/(?<=\p{Han})[，,](?=\p{Han})/u', '', $q);
        $q = preg_replace('/[呀啊嘛呢吧？?。！!]+$/u', '', $q);
        $q = preg_replace('/^(?:麻烦|请问|请|想问下|想问一下|帮我|给我|查一下|查下|查查|看看|看一下|看下)+/u', '', $q);
        $selector = '(?:最近|最新|最后|刚刚|刚)(?:一次)?(?:买|下单|下)?(?:的)?(?:那|这|一)?(?:笔|个|张|单)?(?:的)?';
        $ship = '(?:现在)?(?:已经|有没有|是否已?)?(?:发货|发出|寄出|寄走|寄|发)(?:来|去)?(?:了)?(?:吗|了没|没有|没|状态)?';
        $id = '([A-Za-z0-9_-]{1,32})';
        if (preg_match('~^(?:我的)?订单(?:号)?[:：#]?'.$id.$ship.'$~uD', $q, $m)) return ['number',$m[1]];
        if (preg_match('~^(?:我的?)?'.$selector.'(?:订单|单)?'.$ship.'$~uD', $q)) return ['latest',null];
        if (preg_match('~^(?:我的?|这笔|那笔)?(?:订单|单子)'.$ship.'$~uD', $q)) return ['clarify',null];
        if (preg_match('~^(?:就查|查)?(?:最近|最新|最后)(?:的)?(?:那|这|一)?(?:笔|单|个)(?:订单|单)?(?:呢)?$~uD', $q)) return ['follow_latest',null];
        if (preg_match('~^订单号[:：#]?'.$id.'$~uD', $q, $m)) return ['follow_number',$m[1]];
        if (preg_match('~^(?=[A-Za-z0-9_-]*[0-9])'.$id.'$~D', $q, $m)) return ['follow_number',$m[1]];
        return ['other',null];
    }

    public static function capability(bool $enabled, ?callable $lookup = null): array
    {
        return [
            'id'=>'order.shipping','enabled'=>$enabled,'latest'=>true,
            'topic'=>['发货','寄出','寄走','发出','出库'],
            'pairAliases'=>['交给承运方'],
            'intent'=>[
                'description'=>'查询本人订单是否已经发货或寄出，不查快递轨迹。',
                'prompt'=>'请说明要查哪一笔，例如“最近一笔订单发货了吗？”或“订单号 A123 发货了吗？”',
                'extract'=>static function(string $content): array {
                    preg_match_all('/[A-Za-z0-9_-]+/',$content,$m);
                    if (!$m[0] && preg_match('/最近|最新|最后一|刚下单/u',$content)) return ['selector'=>'latest'];
                    if (count($m[0])===1 && strlen($m[0][0])<=32 && preg_match('/[0-9]/',$m[0][0])
                        && preg_match('/(?:订单号?|单号|编号)\s*[:：#]?\s*[A-Za-z0-9_-]/u',$content)) {
                        return ['selector'=>'reference','reference'=>$m[0][0]];
                    }
                    return ['selector'=>'clarify'];
                },
            ],
            'labels'=>[
                'clarify'=>self::ASK,'not_found'=>'没有找到你可查看的订单记录。',
                'unavailable'=>'暂时查不到订单发货状态，请稍后再试。',
                'cancelled'=>'这笔订单已取消。','after_sale'=>'这笔订单涉及售后，暂不能确认发货状态。',
                'non_delivery'=>'这不是快递配送订单，不能按快递发货状态查询。',
                'unpaid'=>'这笔订单未支付，暂不能确认发货状态。','pending'=>'这笔订单尚未发货。',
                'shipped'=>'这笔订单已发货，当前待收货。','received'=>'这笔订单已收货。',
                'completed'=>'这笔订单已完成。','partial'=>'这笔订单已部分发货。',
            ],
            'followUp'=>static function(string $content) {
                [$kind,$number]=self::intent($content);
                if ($kind==='follow_latest') return ['selector'=>'latest'];
                if ($kind==='follow_number') return ['selector'=>'reference','reference'=>$number];
                $q=preg_replace('/[？?。！!]+$/u','',trim($content));
                if (preg_match('/^(?:那|再查下|帮我看看)?另(?:外)?一(?:笔|单|个)(?:订单)?(?:呢)?$/uD',$q)) return ['selector'=>'clarify'];
                if (preg_match('/^(?:再查一下|再查一次|刷新一下|现在呢|刚才那(?:笔|单)呢)$/uD',$q)) return 'repeat';
                if (preg_match('/^(?:那|换成|是|查一下)?(?:订单号[:：#]?)?\s*((?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{1,32})\s*(?:呢|吧)?$/uD',$q,$m)) {
                    return ['selector'=>'reference','reference'=>$m[1]];
                }
                return null;
            },
            'plan'=>static function(array $input): ?array {
                [$kind,$number]=self::intent($input['content']);
                if ($kind==='other') return null;
                if ($kind==='clarify') return ['selector'=>'clarify'];
                if (strpos($kind,'follow_')===0) {
                    $prev=$input['previousExchange']();
                    if (is_array($prev) && array_key_exists('readContext',$prev)) return null;
                    if (($prev['answer']??null)!==self::ASK || self::intent($prev['question'])[0]!=='clarify') return null;
                }
                return $number===null ? ['selector'=>'latest'] : ['selector'=>'reference','reference'=>$number];
            },
            'execute'=>static function(array $input,int $timeoutMs=2000) use ($lookup): array {
                $p=$input['params'];
                $number=$p['reference']??null;
                if ($p['selector']!=='latest' && (!is_string($number)||!preg_match('/^[A-Za-z0-9_-]{1,32}$/D',$number))) {
                    return ['outcome'=>'unavailable'];
                }
                $row=($lookup??[self::class,'lookup'])($input['customerID'],$number,$timeoutMs);
                if ($row===null || $row===[]) return ['outcome'=>'not_found'];
                foreach (['is_cancel','refund_status','shipping_type','paid','status'] as $field) {
                    if (!isset($row[$field]) || !(is_int($row[$field]) || (is_string($row[$field]) && ctype_digit($row[$field])))) {
                        return ['outcome'=>'unavailable'];
                    }
                }
                if ((int)$row['is_cancel']) $state='cancelled';
                elseif ((int)$row['refund_status']!==0) $state='after_sale';
                elseif ((int)$row['shipping_type']!==1) $state='non_delivery';
                elseif (!(int)$row['paid']) $state='unpaid';
                else $state=['pending','shipped','received','completed','partial'][(int)$row['status']]??null;
                return $state===null ? ['outcome'=>'unavailable'] : ['outcome'=>'found','state'=>$state];
            },
        ];
    }

    // Existing direct callers still receive a v1 decision.
    public static function read(array $request, ?callable $lookup = null): array
    {
        require_once __DIR__.'/CustomerRead.php';
        return CustomerRead::register([self::capability(true,$lookup)])['customerRead']($request);
    }
    private static function lookup(string $uid, ?string $number,int $timeoutMs)
    {
        $query=\think\facade\Db::name('store_order')->where(['uid'=>$uid,'is_del'=>0,'is_system_del'=>0]);
        if ($number!==null) $query=$query->where('order_id',$number);
        return $query->fieldRaw('/*+ MAX_EXECUTION_TIME('.$timeoutMs.') */ paid,is_cancel,refund_status,shipping_type,status')->order('add_time desc,id desc')->find();
    }
}
