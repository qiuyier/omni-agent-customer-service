<?php
declare(strict_types=1);
namespace OmniChat;
require_once __DIR__.'/CustomerAction.php';

final class ActionProgress
{
    private static function rules(): array
    {
        static $rules;
        return $rules??($rules=json_decode(file_get_contents(__DIR__.'/action-progress.json'),true,16,JSON_THROW_ON_ERROR));
    }

    private static function reply(string $status,string $title='',?string $message=null): array
    {
        return ['kind'=>'progress','status'=>$status,
            'prompt'=>($title!==''?$title.'：':'').self::rules()['messages'][$message??$status]];
    }

    public static function feedback(CustomerAction $registry,string $action,?array $result): array
    {
        $entry=$registry->findEnabled($action);
        if (!$entry) return self::reply('not_found');
        $title=$entry['title'];
        $status=$result['status']??null;
        if ($result && count($result)===1) {
            if (in_array($status,['forbidden','not_visible','blocked','inactive','expired'],true)) {
                return self::reply('failed',$title,$status==='expired'?'expired':'failed');
            }
            if ($status==='in_progress') return self::reply('pending',$title);
        }
        try {
            $valid=$registry->validateResult($action,$result);
            if ($valid['status']!=='awaiting_confirmation') return self::reply($valid['status'],$title);
        } catch (\Throwable $ignored) {}
        return self::reply('unknown',$title);
    }

    public static function create(CustomerAction $registry,\PDO $db,array $aliases=[],?callable $now=null): callable
    {
        $rules=self::rules();
        $pattern=static fn($key)=>'~'.$rules[$key].'~u';
        $now=$now??static fn()=>(int)(microtime(true)*1000);
        $catalog=[];
        foreach ($registry->list() as $entry) {
            $id=$entry['id'];
            foreach (array_merge([$entry['title']],$aliases[$id]??[]) as $word) {
                $name=preg_replace('/\s+/u','',$word);
                if ($name!=='') $catalog[$id][]=$name;
            }
        }
        return static function(?array $actor,string $content) use ($catalog,$pattern,$registry,$db,$rules,$now): array {
            if (strlen($content)>4000 || !preg_match('//u',$content)) return self::reply('clarify');
            $text=preg_replace(['/\s+/u','/[。！？!?]+$/uD'],'',$content);
            $hits=[];
            foreach ($catalog as $id=>$names) {
                foreach ($names as $name) {
                    if (strpos($text,$name)!==false && strlen($name)>strlen($hits[$id]??'')) $hits[$id]=$name;
                }
            }
            preg_match($pattern('number'),$text,$number);
            $latest=preg_match($pattern('latest'),$text);
            if (!preg_match($pattern('question'),$text) &&
                !(($hits || $number || $latest || preg_match('/办理|申请|处理/u',$text)) && preg_match($pattern('suffix'),$text))) {
                return ['kind'=>'pass'];
            }
            if (count($hits)>1 || preg_match($pattern('stop'),$text)) return self::reply('clarify');
            $action=array_key_first($hits);
            if ($action!==null) $text=preg_replace('~'.preg_quote($hits[$action],'~').'~u','',$text,1);
            $text=preg_replace([$pattern('number'),$pattern('latest')],'',$text,1);
            if (preg_replace($pattern('words'),'',$text)!=='') {
                if ($action===null && !$number && !preg_match($pattern('specific'),$text)) return ['kind'=>'pass'];
                return self::reply('clarify');
            }
            $customer=$actor['customerID']??null;
            $binding=$actor['binding']??null;
            if (!is_string($customer) || trim($customer)==='' || !is_string($binding) || trim($binding)==='') return self::reply('inactive');
            try {
                $ref=$number[1]??null;
                $stmt=$db->prepare($rules['sql']);
                if (!$stmt->execute([$customer,$binding,$action,$action,$ref,$ref])) return self::reply('unknown');
                $rows=$stmt->fetchAll(\PDO::FETCH_ASSOC);
                if (!$rows || !($entry=$registry->findEnabled($rows[0]['action']))) return self::reply('not_found');
                if (count($rows)>1 && !$latest) return self::reply('clarify');
                $row=$rows[0];
                if ($row['result']===null) {
                    if ($now()>=(int)$row['expires']) return self::feedback($registry,$row['action'],['status'=>'expired']);
                    return self::reply('pending',$entry['title'],'waiting');
                }
                return self::feedback($registry,$row['action'],json_decode($row['result'],true,16,JSON_THROW_ON_ERROR));
            } catch (\Throwable $ignored) { return self::reply('unknown'); }
        };
    }
}
