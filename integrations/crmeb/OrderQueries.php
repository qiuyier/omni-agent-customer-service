<?php
declare(strict_types=1);
namespace OmniChat;

require_once __DIR__.'/OrderShipping.php';

/** CRMEB-specific read-only projections. No courier API or payment actions. */
final class OrderQueries
{
    public static function definitions(array $config, ?callable $lookup=null): array
    {
        $shipping=OrderShipping::capability(($config['order_shipping_lookup']??false)===true,$lookup);
        return [
            $shipping,
            self::status('refund',($config['order_refund_lookup']??false)===true,$shipping,$lookup),
            self::status('delivery',($config['order_delivery_lookup']??false)===true,$shipping,$lookup),
        ];
    }

    private static function status(string $type,bool $enabled,array $shipping,?callable $lookup): array
    {
        $refund=$type==='refund';
        $title=$refund?'退款':'配送';
        $keywords=$refund?['退款','退钱','退费']:['物流','配送','快递','包裹'];
        $question=$refund?'退款(?:进度|状态|怎么样了?|成功了吗|完成了吗|退了吗|到哪了|了吗|呢)?':
            '(?:物流|配送|快递|包裹)(?:进度|状态|怎么样了?|到哪了|到哪里了|呢)?';
        $states=$refund?[
            'none'=>'订单未显示正在退款或已退款。','processing'=>'这笔订单的退款正在处理中。',
            'refunded'=>'订单显示已退款，实际到账时间请以支付渠道为准。',
            'partial'=>'订单显示部分退款。','split'=>'子订单均已申请退款，正在处理中。',
        ]:[
            'pickup'=>'这笔订单是到店自提。','pending'=>'这笔订单尚未发货。',
            'sent'=>'订单显示快递已发出，暂不提供实时物流轨迹。',
            'local'=>'订单显示已安排商家配送。','received'=>'订单显示已收货。',
            'partial'=>'订单显示部分发货，暂不提供分包轨迹。',
            'cancelled'=>'订单已取消。','unpaid'=>'订单尚未支付。',
        ];
        return [
            'id'=>'order.'.$type,'enabled'=>$enabled,
            'topic'=>$keywords,
            'pairAliases'=>$refund?['钱退回','退回的款项']:['派送'],
            'labels'=>$states+[
                'clarify'=>'请提供要查询'.$title.'进度的订单号。',
                'not_found'=>$shipping['labels']['not_found'],
                'unavailable'=>'暂时无法确认'.$title.'状态，请稍后再试。',
            ],
            'intent'=>[
                'description'=>$refund?'只查本人已有订单退款状态，不申请退款、不确认银行到账。':
                    '只查本人订单配送阶段，不查询实时位置、运单或联系方式。',
                'extract'=>static function(string $text) use ($shipping): array {
                    $params=$shipping['intent']['extract']($text);
                    return $params['selector']==='reference'?$params:['selector'=>'clarify'];
                },
            ],
            'plan'=>static function(array $input) use ($question): ?array {
                $text=trim($input['content']);
                if ($input['corrected']??false) $text=preg_replace('/退款$/uD','退款进度',$text);
                $prefix='(?:请问|帮我查一下|查一下|那|我的|这笔|这单)?';
                $number='(?:订单(?:号)?[:：#]?\s*([A-Za-z0-9_-]{1,32})?)?';
                if (!preg_match('~^'.$prefix.'\s*'.$number.'\s*的?(?:'.$question.')[?？。！!]*$~uD',$text,$m)) return null;
                // A bare request to refund is not a status inquiry.
                if (preg_match('/退款[?？。！!]*$/uD',$text)) return null;
                return isset($m[1])?['selector'=>'reference','reference'=>$m[1]]:['selector'=>'clarify'];
            },
            'followUp'=>static function(string $text) use ($shipping) {
                $params=$shipping['followUp']($text);
                return is_array($params) && $params['selector']==='latest'?['selector'=>'clarify']:$params;
            },
            'execute'=>static function(array $input,int $ms) use ($lookup,$refund): array {
                $number=$input['params']['reference']??null;
                if (!is_string($number)||!preg_match('/^[A-Za-z0-9_-]{1,32}$/D',$number)) return ['outcome'=>'unavailable'];
                $row=$lookup?$lookup($input['customerID'],$number,$ms):self::lookup($input['customerID'],$number,$ms,$refund);
                if ($row===null || $row===[]) return ['outcome'=>'not_found'];
                $state=$refund?self::refund($row):self::delivery($row);
                return $state===null?['outcome'=>'unavailable']:['outcome'=>'found','state'=>$state];
            },
        ];
    }

    private static function lookup(string $uid,string $number,int $ms,bool $refund)
    {
        $fields=$refund?'refund_status,refund_type':'paid,is_cancel,shipping_type,delivery_type,status';
        return \think\facade\Db::name('store_order')
            ->where(['uid'=>$uid,'order_id'=>$number,'is_del'=>0,'is_system_del'=>0])
            ->fieldRaw('/*+ MAX_EXECUTION_TIME('.$ms.') */ '.$fields)->find();
    }

    private static function refund(array $row): ?string
    {
        $status=$row['refund_status']??null;
        if (!is_int($status)&&!is_string($status)) return null;
        if (in_array($row['refund_type']??null,[6,'6'],true)) return 'refunded';
        return [0=>'none',1=>'processing',2=>'refunded',3=>'partial',4=>'split'][$status]??null;
    }

    private static function delivery(array $row): ?string
    {
        foreach (['is_cancel','shipping_type','paid','status'] as $key) {
            if (!isset($row[$key]) || !(is_int($row[$key]) || (is_string($row[$key])&&ctype_digit($row[$key])))) return null;
        }
        if ((int)$row['is_cancel']===1) return 'cancelled';
        if ((int)$row['paid']===0) return 'unpaid';
        if ((int)$row['shipping_type']===2) return 'pickup';
        if ((int)$row['shipping_type']!==1) return null;
        $status=(int)$row['status'];
        if ($status===0) return 'pending';
        if ($status===4) return 'partial';
        $type=$row['delivery_type']??null;
        if (!in_array($type,['express','send'],true)) return null;
        if ($status===2||$status===3) return 'received';
        if ($status!==1) return null;
        return $type==='express'?'sent':'local';
    }
}
