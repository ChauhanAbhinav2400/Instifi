import { useState } from 'react';
import { api } from '../../api/client.ts';
import { Button } from '../../ui/Button.tsx';
import { TextField } from '../../ui/Field.tsx';
import { Link } from '../../router.tsx';
import type { IdentityEvidence } from '../../../../../packages/ens/src/standards.ts';
export function EnsSearch(){
  const [name,setName]=useState('');const [result,setResult]=useState<IdentityEvidence|null>(null);const [error,setError]=useState('');const [busy,setBusy]=useState(false);
  return <div className="stack stack-3"><TextField label="Resolve an ENS name on Sepolia" value={name} onChange={setName} placeholder="agent.your-parent.eth"/>
    <Button disabled={busy||!name} onClick={()=>{setBusy(true);setResult(null);setError('');void api.get<IdentityEvidence>(`/api/ens/resolve?name=${encodeURIComponent(name)}`).then(setResult).catch(e=>setError(e.message)).finally(()=>setBusy(false));}}>Resolve and verify</Button>
    {result?<p>{result.status} · {result.reason} {result.status==='VERIFIED'?<Link to={`/agents/${result.agentId}`}>Inspect agent #{result.agentId}</Link>:null}</p>:null}<p role="status">{error}</p>
  </div>;
}
