<?php
declare(strict_types=1);
namespace OmniChat;

// In-memory test double. No transport, database or host write callback.
final class MockActionAdapter
{
    private array $receipts=[];
    private string $mode;
    private int $calls=0;

    public function __construct(string $mode='success')
    {
        if (!in_array($mode,['success','reject','lost_response','unresolved'],true)) {
            throw new \InvalidArgumentException('invalid simulation');
        }
        $this->mode=$mode;
    }

    public function submissions(): int { return $this->calls; }
    public function effects(): int
    {
        return count(array_filter($this->receipts,static fn($row)=>$row['result']['status']==='succeeded'));
    }

    public function lookup(array $request): array
    {
        $row=$this->receipts[$request['key']]??null;
        if (!$row || $row['input']!==$request) return ['action'=>$request['action'],'status'=>'unknown'];
        return $row['result'];
    }

    public function submit(array $request): array
    {
        ++$this->calls;
        if (isset($this->receipts[$request['key']])) return $this->lookup($request);
        $action=$request['action'];
        switch ($this->mode) {
            case 'reject':$result=['action'=>$action,'status'=>'failed','code'=>'mock_rejected'];break;
            case 'unresolved':$result=['action'=>$action,'status'=>'unknown'];break;
            default:$result=['action'=>$action,'status'=>'succeeded','reference'=>'mock-'.bin2hex(random_bytes(16))];
        }
        $this->receipts[$request['key']]=['input'=>$request,'result'=>$result];
        if ($this->mode==='lost_response') throw new \RuntimeException('simulated response loss');
        return $result;
    }
}
