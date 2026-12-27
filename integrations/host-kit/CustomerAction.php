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
                array_diff(array_keys($definition),['id','title','description','enabled'])) {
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
        }
        return $registry;
    }

    private static function validText($value,int $limit): bool
    {
        return is_string($value) && strlen($value)<=$limit &&
            preg_match('/\p{Cc}/u',$value)===0 &&
            preg_match('/[^\p{Z}\x{feff}]/u',$value)===1;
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
