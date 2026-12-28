<?php
declare(strict_types=1);

namespace OmniChat;

/** Host-local action declarations. No handlers, credentials or dispatch. */
final class CustomerAction
{
    private array $entries=[];

    private function __construct() {}

    public static function register(array $definitions): self
    {
        $registry=new self();
        foreach ($definitions as $index=>$definition) {
            if ($index!==count($registry->entries) || !is_array($definition) ||
                array_diff(array_keys($definition),['id','title','description','enabled','parameters'])) {
                throw new \InvalidArgumentException('invalid action definition');
            }
            $id=$definition['id']??null;
            $title=$definition['title']??null;
            $description=$definition['description']??null;
            $enabled=array_key_exists('enabled',$definition)?$definition['enabled']:false;
            if (!is_string($id) || !preg_match('/^[a-z][a-z0-9_.-]{0,63}$/D',$id) ||
                isset($registry->entries[$id]) || !is_bool($enabled) ||
                !self::validText($title,128) || !self::validText($description,512)) {
                throw new \InvalidArgumentException('invalid or duplicate action capability');
            }
            $registry->entries[$id]=['kind'=>'action','id'=>$id,'title'=>$title,
                'description'=>$description,'enabled'=>$enabled];
            if (array_key_exists('parameters',$definition)) {
                $registry->entries[$id]['parameters']=self::schema($definition['parameters']);
            }
        }
        return $registry;
    }

    private static function validText($value,int $limit): bool
    {
        return is_string($value) && strlen($value)<=$limit &&
            preg_match('/\p{Cc}/u',$value)===0 &&
            preg_match('/[^\p{Z}\x{feff}]/u',$value)===1;
    }

    private static function schema($parameters): array
    {
        if (!is_array($parameters) || count($parameters)>32) throw new \InvalidArgumentException('invalid action parameters');
        $fields=[];
        $names=array_flip(['constructor','prototype','customer_id','user_id','uid','actor_id','confirmed']);
        foreach ($parameters as $i=>$p) {
            if ($i!==count($fields) || !is_array($p) || array_diff(array_keys($p),['name','type','required','choices'])) {
                throw new \InvalidArgumentException('invalid action parameter');
            }
            $name=$p['name']??null;
            $type=$p['type']??null;
            $required=array_key_exists('required',$p)?$p['required']:true;
            if (!is_string($name) || !preg_match('/^[a-z][a-z0-9_]{0,63}$/D',$name) || isset($names[$name]) ||
                !in_array($type,['string','integer','boolean','enum'],true) || !is_bool($required) ||
                ($type==='enum')!==array_key_exists('choices',$p)) {
                throw new \InvalidArgumentException('invalid action parameter');
            }
            $names[$name]=true;
            $field=compact('name','type','required');
            if ($type==='enum') {
                $values=$p['choices'];
                if (!is_array($values) || !$values || count($values)>32) throw new \InvalidArgumentException('invalid action choices');
                $field['choices']=[];
                foreach ($values as $index=>$value) {
                    if ($index!==count($field['choices']) || !self::validText($value,128) || in_array($value,$field['choices'],true)) {
                        throw new \InvalidArgumentException('invalid action choices');
                    }
                    $field['choices'][]=$value;
                }
            }
            $fields[]=$field;
        }
        return $fields;
    }

    private static function validValue(array $field,$value): bool
    {
        switch ($field['type']) {
            case 'string': return self::validText($value,512);
            case 'integer': return is_int($value) && abs($value)<=9007199254740991;
            case 'boolean': return is_bool($value);
            case 'enum': return in_array($value,$field['choices'],true);
        }
        return false;
    }

    public function prepare(string $id,array $input): array
    {
        $entry=$this->findEnabled($id);
        if (!$entry) throw new \InvalidArgumentException('action unavailable');
        $params=$missing=[];
        foreach ($entry['parameters']??[] as $field) {
            $key=$field['name'];
            if (!array_key_exists($key,$input)) {
                if ($field['required']) $missing[]=$key;
            } else {
                if (!self::validValue($field,$input[$key])) throw new \InvalidArgumentException('invalid action value');
                $params[$key]=$input[$key];
            }
        }
        if (count($params)!==count($input)) throw new \InvalidArgumentException('invalid action fields');
        return ['action'=>$id,'status'=>$missing?'missing_parameters':'ready','params'=>(object)$params,'missing'=>$missing];
    }

    public function validateResult(string $id,array $result): array
    {
        if (!$this->findEnabled($id)) throw new \InvalidArgumentException('action unavailable');
        $fields=['awaiting_confirmation'=>null,'pending'=>'reference','succeeded'=>'reference','failed'=>'code','unknown'=>null];
        $status=$result['status']??null;
        if (($result['action']??null)!==$id || !is_string($status) || !array_key_exists($status,$fields)) {
            throw new \InvalidArgumentException('invalid action result');
        }
        $field=$fields[$status];
        if (count($result)!==($field?3:2) || ($field && (!is_string($result[$field]??null) ||
            !preg_match('/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/D',$result[$field])))) {
            throw new \InvalidArgumentException('invalid action result');
        }
        $out=['action'=>$id,'status'=>$status];
        if ($field) $out[$field]=$result[$field];
        return $out;
    }

    public function list(): array
    {
        return array_values($this->entries);
    }

    public function findEnabled($id): ?array
    {
        if (!is_string($id)) return null;
        $entry=$this->entries[$id]??null;
        return ($entry['enabled']??false)?$entry:null;
    }
}
