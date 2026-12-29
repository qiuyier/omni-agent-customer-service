<?php
declare(strict_types=1);
namespace OmniChat;

/**
 * Design probe only. A candidate still needs proof of payment exclusion.
 * No credentials, storage, confirmation, dispatch or CRMEB runtime dependency.
 */
final class UnpaidCancellationReview
{
    public static function definition(): array
    {
        return [
            'id'=>'order.cancel_unpaid',
            'title'=>'取消未支付订单',
            'description'=>'仅核对本人指定的未支付普通订单，不办理退款。',
            'enabled'=>false,
            'parameters'=>[['name'=>'reference','type'=>'string','required'=>true]],
        ];
    }

    public static function validReference(string $reference): bool
    {
        return preg_match('/^cp[0-9]{1,30}$/D',$reference)===1;
    }

    /** The authenticated customer is supplied by the host, never the message. */
    public static function assess(string $customerID,string $reference,?array $row): string
    {
        if (!preg_match('/^[1-9][0-9]{0,9}$/D',$customerID)) return 'inactive';
        if (!self::validReference($reference)) return 'invalid_reference';
        if ($row===null) return 'not_visible';
        $matches=static fn($value)=>$value===$customerID || (is_int($value) && (string)$value===$customerID);
        if (!$matches($row['uid']??null) || ($row['order_id']??null)!==$reference) return 'not_visible';
        foreach (['is_del','is_system_del'] as $field) {
            if (!in_array($row[$field]??null,[0,'0'],true)) return 'not_visible';
        }
        // Reject unexpected shapes instead of PHP's loose "unpaid" coercions.
        foreach (['paid','is_cancel','status','refund_status','refund_type','pid','pay_time','virtual_type',
            'is_gift','store_id','combination_id','pink_id','seckill_id','bargain_id','advance_id','coupon_id'] as $field) {
            $value=$row[$field]??null;
            if (!is_int($value) && (!is_string($value) || !preg_match('/^-?[0-9]+$/D',$value))) return 'unavailable';
            if ($value!==0 && $value!=='0') return 'blocked';
        }
        if (!$matches($row['pay_uid']??null) || !in_array($row['shipping_type']??null,[1,'1'],true) ||
            !in_array($row['pay_type']??null,['weixin','alipay'],true) || ($row['trade_no']??null)!=='') return 'blocked';
        foreach (['use_integral','coupon_price','deduction_price','gift_price'] as $field) {
            if (($row[$field]??null)!=='0.00') return 'blocked';
        }
        $price=$row['pay_price']??null;
        if (!is_string($price) || !preg_match('/^(0|[1-9][0-9]{0,9})\.[0-9]{2}$/D',$price)) return 'unavailable';
        return $price==='0.00'?'blocked':'candidate';
    }
}
