import { useState } from 'react';
import { api } from '../../api/client.ts';
import { useApiQuery } from '../../api/query.ts';
import { Button } from '../../ui/Button.tsx';
import { Panel } from '../../ui/Panel.tsx';
import type { IdentityEvidence } from '../../../../../packages/ens/src/standards.ts';

export function EnsEvidence({agentId}:{agentId:string}) {
  const result=useApiQuery<IdentityEvidence>(`/api/ens/agents/${agentId}`);
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const evidence=result.data;
  return <Panel title="ENSv2 identity"><div className="stack stack-3">
    <p>{evidence?.status ?? 'Loading identity'} — {evidence?.reason ?? ''}</p>
    {evidence?.ensName?<a href={`https://sepolia.explorer.ens.domains/${encodeURIComponent(evidence.ensName)}`} target="_blank" rel="noreferrer">{evidence.ensName} · Sepolia</a>:null}
    <p>Identity association, signed account consent and delegated permissions are checked separately. Hedera controls lending and vault funds.</p>
    <Button disabled={busy} onClick={()=>{setBusy(true);void api.post('/api/ens/refresh',{agentId}).then(()=>{result.refetch();setMessage('Verification refreshed.');}).catch(()=>setMessage('Verification could not be refreshed.')).finally(()=>setBusy(false));}}>Refresh ENS evidence</Button>
    {evidence?<details><summary>Records, account proofs and permissions</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(evidence,null,2)}</pre></details>:null}
    <p role="status">{message}</p>
  </div></Panel>;
}
