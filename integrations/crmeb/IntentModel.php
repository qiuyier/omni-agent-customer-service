<?php
declare(strict_types=1);
namespace OmniChat;

final class IntentModel
{
    public static function payload(string $model,array $messages,?string $thinking=null): array
    {
        $body=['model'=>$model,'messages'=>$messages,'stream'=>false];
        if ($thinking!==null && $thinking!=='') {
            if (!in_array($thinking,['enabled','disabled'],true)) throw new \InvalidArgumentException('invalid intent thinking mode');
            $body['thinking']=['type'=>$thinking];
        }
        return $body;
    }

    public static function complete(array $messages,int $timeoutMs): string
    {
        $url=getenv('OMNI_INTENT_ENDPOINT');
        $model=getenv('OMNI_INTENT_MODEL');
        $key=getenv('OMNI_INTENT_API_KEY');
        if (!$url || !$model || !$key || preg_match('/[\r\n]/',$key) ||
            !filter_var($url,FILTER_VALIDATE_URL) || parse_url($url,PHP_URL_SCHEME)!=='https' ||
            parse_url($url,PHP_URL_USER)!==null) throw new \RuntimeException('invalid intent model configuration');
        $thinking=getenv('OMNI_INTENT_THINKING');
        $payload=self::payload($model,$messages,$thinking===false?null:$thinking);
        $ch=curl_init($url);
        $body='';
        try {
            curl_setopt_array($ch,[
                CURLOPT_POST=>true,CURLOPT_TIMEOUT_MS=>$timeoutMs,CURLOPT_FOLLOWLOCATION=>false,
                CURLOPT_HTTPHEADER=>['Authorization: Bearer '.$key,'Content-Type: application/json'],
                CURLOPT_POSTFIELDS=>json_encode($payload,JSON_THROW_ON_ERROR),
                CURLOPT_WRITEFUNCTION=>static function($handle,$chunk) use (&$body) {
                    if (strlen($body)+strlen($chunk)>65536) return 0;
                    $body.=$chunk;
                    return strlen($chunk);
                },
            ]);
            if (!curl_exec($ch) || curl_getinfo($ch,CURLINFO_HTTP_CODE)!==200) throw new \RuntimeException('intent model unavailable');
            return self::decode($body);
        } finally {
            curl_close($ch);
        }
    }

    public static function decode(string $body): string
    {
        $choices=json_decode($body,true,32,JSON_THROW_ON_ERROR)['choices']??null;
        if (!is_array($choices) || count($choices)!==1 || ($choices[0]['finish_reason']??null)!=='stop' ||
            !empty($choices[0]['message']['tool_calls']) || !is_string($choices[0]['message']['content']??null)) {
            throw new \RuntimeException('invalid intent response');
        }
        return $choices[0]['message']['content'];
    }
}
