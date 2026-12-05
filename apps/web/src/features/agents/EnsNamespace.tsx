import { useState } from 'react';
import { api } from '../../api/client.ts';
import { useWallet } from '../../wallet/WalletProvider.tsx';
import { TextField } from '../../ui/Field.tsx';
import { Button } from '../../ui/Button.tsx';
import { createPublicClient, createWalletClient, custom, http, type Address, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { injectedProvider } from '../../wallet/chain.ts';
import type { PlannedTransaction } from '../../../../../packages/ens/src/standards.ts';
import { useApiQuery } from '../../api/query.ts';
export function EnsNamespace(){
  const wallet=useWallet();const config=useApiQuery<{rpcUrl:string;parent:string|null;issuer:Address|null}>('/api/ens/config');
  const [parent,setParent]=useState(''),[issuer,setIssuer]=useState('');
  const [plan,setPlan]=useState<{registry:Address;plans:PlannedTransaction[]}|null>(null);const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const [hashes,setHashes]=useState<Record<number,Hex>>({});
  const run=async(fn:()=>Promise<void>)=>{setBusy(true);setMessage('');try{await fn();}catch(e){setMessage(e instanceof Error?e.message:'Namespace setup failed');}finally{setBusy(false);}};
  return <details><summary>Namespace owner setup</summary><div className="stack stack-3"><p>First register or select a parent you control using the <a href="https://sepolia.app.ens.domains" target="_blank" rel="noreferrer">Sepolia ENS app</a>. These transactions link a new subregistry; an existing different subregistry will not be replaced.</p>
    <TextField label="Owned parent ENS name" value={parent} onChange={setParent}/><TextField label="Dedicated issuance address (defaults to connected owner)" value={issuer} onChange={setIssuer}/>
    <Button disabled={busy||!wallet.account} onClick={()=>void run(async()=>{setPlan(await api.post('/api/ens/namespace/prepare',{parent:parent||config.data?.parent,owner:wallet.account,issuer:issuer||config.data?.issuer||wallet.account}));setHashes({});})}>Verify ownership and prepare namespace</Button>
    {plan?<><p>After confirming every transaction, configure ENS_NAMESPACE_REGISTRY={plan.registry} and restart the API.</p>{plan.plans.map((tx,index)=><div key={index}><Button disabled={busy||!!hashes[index]} onClick={()=>void run(async()=>{
      const provider=injectedProvider();if(!provider||!wallet.account)throw new Error('Connect namespace owner wallet.');
      await provider.request({method:'wallet_switchEthereumChain',params:[{chainId:'0xaa36a7'}]});
      const client=createPublicClient({chain:sepolia,transport:http(config.data!.rpcUrl)});const signer=createWalletClient({chain:sepolia,account:wallet.account,transport:custom(provider as never)});
      if(await client.getChainId()!==11155111||await signer.getChainId()!==11155111)throw new Error('Sepolia is required.');
      const gas=await client.estimateGas({account:wallet.account,to:tx.to,data:tx.data});const hash=await signer.sendTransaction({to:tx.to,data:tx.data,gas});setMessage(`Submitted ${hash}. Re-prepare to recover setup state after a timeout.`);
      const receipt=await client.waitForTransactionReceipt({hash,confirmations:2,timeout:60_000});if(receipt.status!=='success')throw new Error('Namespace transaction reverted.');setHashes(old=>({...old,[index]:hash}));
    })}>{hashes[index]?'Confirmed · ':''}{tx.label}</Button>{hashes[index]?<a href={`https://sepolia.etherscan.io/tx/${hashes[index]}`} target="_blank" rel="noreferrer">Sepolia receipt</a>:null}</div>)}</>:null}
    <p role="status" style={{overflowWrap:'anywhere'}}>{message}</p></div></details>;
}
