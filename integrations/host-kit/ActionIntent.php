<?php
declare(strict_types=1);
namespace OmniChat;

require_once __DIR__.'/CustomerAction.php';

final class ActionIntent
{
    public static function create(CustomerAction $registry,array $aliases=[],?callable $complete=null,int $timeoutMs=5000): callable
    {
        if ($timeoutMs<1 || $timeoutMs>10000) throw new \InvalidArgumentException('invalid intent options');
        $rules=json_decode(file_get_contents(__DIR__.'/action-intent.json'),true,16,JSON_THROW_ON_ERROR);
        $pattern=static fn($key)=>'~'.$rules[$key].'~uD';
        $compact=static fn($s)=>preg_replace(['~\s+~u',$pattern('qualifier')],'',$s);
        $catalog=[];
        foreach ($registry->list() as $entry) {
            $catalog[$entry['id']]=['entry'=>$entry,'words'=>[$compact($entry['title'])]];
        }
        foreach ($aliases as $id=>$words) {
            if (!isset($catalog[$id]) || !is_array($words) || count($words)>32 || array_values($words)!==$words) {
                throw new \InvalidArgumentException('invalid action aliases');
            }
            foreach ($words as $word) {
                if (!is_string($word) || strlen($word)>128 || !is_string($compact($word)) || $compact($word)==='') {
                    throw new \InvalidArgumentException('invalid action alias');
                }
                $catalog[$id]['words'][]=$compact($word);
            }
        }
        return static function(string $content) use ($catalog,$rules,$pattern,$compact,$complete,$timeoutMs): array {
            if (strlen($content)>4000 || preg_match('~\S~u',$content)!==1) throw new \InvalidArgumentException('invalid action text');
            $clarify=['kind'=>'clarify'];
            $text=preg_replace(['~[。！？!?]+\s*$~u','~[^\S\r\n]+~u'],'',trim($content));
            $normalized=$compact($text);
            $hits=[];
            foreach ($catalog as $item) {
                foreach ($item['words'] as $word) {
                    if ($word!=='' && strpos($normalized,$word)!==false) {
                        $hits[]=$item;
                        break;
                    }
                }
            }
            if (count($hits)>1) return $clarify;
            if ($hits && !$hits[0]['entry']['enabled']) return ['kind'=>'pass'];
            if (preg_match($pattern('stop'),$text)) return ($hits || preg_match($pattern('request'),$text))?$clarify:['kind'=>'pass'];
            if (preg_match($pattern('query'),$text)) return ['kind'=>'query'];
            if (preg_match($pattern('consult'),$text)) return ['kind'=>'consult'];
            if (!$hits) return ['kind'=>'pass'];
            $entry=$hits[0]['entry'];
            if (!preg_match($pattern('request'),$text) || preg_match('~[?？]\s*$~u',$content)) return $clarify;
            $body=$compact(preg_replace([$pattern('request'),$pattern('ending')],'',$text));
            $action=['kind'=>'action','action'=>$entry['id']];
            if (in_array($body,$hits[0]['words'],true)) return $action;
            if (!$complete) return $clarify;
            $candidate=array_intersect_key($entry,array_flip(['id','title','description']));
            $messages=[
                ['role'=>'system','content'=>$rules['prompt'].json_encode($candidate,JSON_UNESCAPED_UNICODE|JSON_THROW_ON_ERROR)],
                ['role'=>'user','content'=>$content]
            ];
            $start=hrtime(true);
            try {
                $raw=$complete($messages,$timeoutMs);
                if (hrtime(true)-$start >= $timeoutMs*1000000 || !is_string($raw)) return $clarify;
                $choice=trim($raw," \t\r\n");
                if ($choice===$entry['id']) return preg_match($pattern('veto'),$text)?$clarify:$action;
                if (in_array($choice,['PASS','QUERY','CONSULT'],true)) return ['kind'=>strtolower($choice)];
            } catch (\Throwable $ignored) {}
            return $clarify;
        };
    }
}
