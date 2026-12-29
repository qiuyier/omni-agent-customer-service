<?php
declare(strict_types=1);
namespace OmniChat;

require_once __DIR__.'/UnpaidCancellationReview.php';

/** CRMEB shadow reads only. No action registration, confirmation or dispatch. */
final class UnpaidCancellationReader
{
    public const INTEGERS=['uid','pay_uid','is_del','is_system_del','paid','is_cancel','status','refund_status',
        'refund_type','pid','pay_time','virtual_type','is_gift','store_id','combination_id','pink_id','seckill_id',
        'bargain_id','advance_id','coupon_id','shipping_type'];
    public const AMOUNTS=['use_integral','coupon_price','deduction_price','gift_price','pay_price'];
    public const TEXT=['order_id'=>32,'trade_no'=>100,'pay_type'=>32];

    public static function table(string $prefix): string
    {
        if (!preg_match('/^[A-Za-z0-9_]{0,52}$/D',$prefix)) throw new \InvalidArgumentException('invalid prefix');
        return $prefix.'store_order';
    }

    public static function fields(): array
    {
        return array_merge(self::INTEGERS,self::AMOUNTS,array_keys(self::TEXT));
    }

    // Shared by the real lookup and a statement-local fixture built by the CLI.
    public static function lookupSQL(string $prefix): string
    {
        $fields=implode(',',array_diff(self::fields(),['trade_no']));
        return "SELECT /*+ MAX_EXECUTION_TIME(2000) */ $fields,
            CASE WHEN OCTET_LENGTH(trade_no)=0 THEN '' ELSE 'present' END AS trade_no
            FROM ".self::table($prefix)." WHERE uid=? AND order_id=? AND is_del=0 AND is_system_del=0 LIMIT 2";
    }

    public static function read(\PDO $db,string $prefix,string $customerID,string $reference): string
    {
        if (!preg_match('/^[1-9][0-9]{0,9}$/D',$customerID)) return 'inactive';
        if (!UnpaidCancellationReview::validReference($reference)) return 'invalid_reference';
        try {
            if (!$db->inTransaction() || (int)$db->query('SELECT @@session.transaction_read_only')->fetchColumn()!==1) {
                return 'unavailable';
            }
            $stmt=$db->prepare(self::lookupSQL($prefix));
            $stmt->execute([$customerID,$reference]);
            $rows=$stmt->fetchAll(\PDO::FETCH_ASSOC);
            if (count($rows)>1) return 'unavailable';
            return UnpaidCancellationReview::assess($customerID,$reference,$rows[0]??null);
        } catch (\Throwable $ignored) {
            return 'unavailable';
        }
    }
}
