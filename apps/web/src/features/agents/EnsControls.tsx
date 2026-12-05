import { useEffect, useState } from 'react';
import { createPublicClient, createWalletClient, custom, http, type Address, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { accountConsent, sameAddress, type PlannedTransaction } from '../../../../../packages/ens/src/standards.ts';
import type { EnsOperation } from '../../../../api/src/ens/repository.ts';
import { api } from '../../api/client.ts';
import { useApiQuery, invalidate } from '../../api/query.ts';
import { useWallet } from '../../wallet/WalletProvider.tsx';
import { injectedProvider, chainFromConfig } from '../../wallet/chain.ts';
import { useAppConfig } from '../../app/ConfigProvider.tsx';
import { Button } from '../../ui/Button.tsx';
import { TextField } from '../../ui/Field.tsx';
import { Panel } from '../../ui/Panel.tsx';

type PublicEnsConfig={enabled:boolean;parent:string|null;rpcUrl:string;consentSeconds:number;issuance:string;apiBase:string};
type Props={agentId:string;operator:Address;runtime:Address;ensName?:string|null;retired?:boolean};
export function EnsControls({agentId,operator,runtime,ensName,retired}:Props) {
  const wallet=useWallet();const app=useAppConfig();
  const config=useApiQuery<PublicEnsConfig>('/api/ens/config');
  const [name,setName]=useState(ensName||'');const [mode,setMode]=useState<'create'|'attach'>(ensName?'attach':'create');
  const [op,setOp]=useState<EnsOperation|null>(null);const [resume,setResume]=useState('');
  const [signatureJson,setSignatureJson]=useState('');const [previous,setPrevious]=useState('');
  const [busy,setBusy]=useState(false);const [message,setMessage]=useState('');
  const [review,setReview]=useState<{message:string;operation:EnsOperation;input:unknown}|null>(null);
  const [confirmIndex,setConfirmIndex]=useState('0');const [confirmHash,setConfirmHash]=useState('');
  const [managePending,setManagePending]=useState<{input:unknown;hash:Hex}|null>(null);
  useEffect(()=>{const saved=localStorage.getItem(`instifi:ens:${app.chainId}:${app.contracts.LenderAgentRegistry}:${agentId}`);if(saved)setResume(saved);},[agentId,app.chainId,app.contracts.LenderAgentRegistry]);
  const run=async(fn:()=>Promise<void>)=>{setBusy(true);setMessage('');try{await fn();invalidate('/api/agents');invalidate('/api/ens');}catch(e){setMessage(e instanceof Error?e.message:'ENS operation failed.');}finally{setBusy(false);}};
  const saveOp=(value:EnsOperation)=>{setOp(value);setResume(value.id);localStorage.setItem(`instifi:ens:${app.chainId}:${app.contracts.LenderAgentRegistry}:${agentId}`,value.id);};
  const walletOn=async(chainId:number)=>{
    const provider=injectedProvider();if(!provider||!wallet.account)throw new Error('Connect a wallet first.');
    if(chainId===app.chainId)await wallet.switchNetwork();else if(chainId===11155111){
      try{await provider.request({method:'wallet_switchEthereumChain',params:[{chainId:'0xaa36a7'}]});}
      catch(error){if((error as {code?:number}).code!==4902)throw error;await provider.request({method:'wallet_addEthereumChain',params:[{chainId:'0xaa36a7',chainName:'Ethereum Sepolia',nativeCurrency:{name:'Sepolia ETH',symbol:'ETH',decimals:18},rpcUrls:[config.data!.rpcUrl],blockExplorerUrls:['https://sepolia.etherscan.io']}]});}
    }else throw new Error('Unsupported transaction network.');
    const chain=chainId===11155111?sepolia:chainFromConfig(app);
    const client=createWalletClient({account:wallet.account,chain,transport:custom(provider as never)});
    if(await client.getChainId()!==chainId)throw new Error('Wallet is on the wrong network.');
    const [active]=await client.getAddresses();if(!sameAddress(active,wallet.account))throw new Error('Wallet account changed. Refresh before signing.');return client;
  };
  const send=async(plan:PlannedTransaction,onSubmitted:(hash:Hex)=>void)=>{
    const client=await walletOn(plan.chainId);
    const reader=createPublicClient({transport:http(plan.chainId===11155111?config.data!.rpcUrl:app.rpcUrl)});
    if(await reader.getChainId()!==plan.chainId)throw new Error('RPC network mismatch.');
    const gas=await reader.estimateGas({account:wallet.account!,to:plan.to,data:plan.data,value:BigInt(plan.value||0)});
    const hash=await client.sendTransaction({to:plan.to,data:plan.data,value:BigInt(plan.value||0),gas});
    onSubmitted(hash);setMessage(`Submitted ${hash}. Confirmation can be retried without sending again.`);
    await reader.waitForTransactionReceipt({hash,confirmations:2,timeout:60_000});return hash;
  };
  const confirm=async(index:number,hash:Hex)=>{if(!op)throw new Error('Resume an activation first.');const result=await api.post<{operation:EnsOperation}>('/api/ens/confirm',{id:op.id,index,hash});saveOp(result.operation);setMessage('Receipt and identity state checked.');};
  const execute=async(index:number)=>{const plan=index===-1?op?.issuance:op?.plans[index];if(!plan)throw new Error('Transaction plan missing.');const hash=await send(plan,h=>{setConfirmHash(h);setConfirmIndex(String(index));localStorage.setItem(`instifi:ens:receipt:${op!.id}:${index}`,h);});await confirm(index,hash);};
  const manage=async(action:string,extra:Record<string,unknown>={})=>{
    const input={agentId,name:ensName||name,action,...extra};
    const plan=await api.post<{transaction:PlannedTransaction}>('/api/ens/manage',input);
    const hash=await send(plan.transaction,h=>{setManagePending({input,hash:h});localStorage.setItem(`instifi:ens:manage:${agentId}`,JSON.stringify({input,hash:h}));});
    await api.post('/api/ens/manage/confirm',{input,hash});setManagePending(null);localStorage.removeItem(`instifi:ens:manage:${agentId}`);setMessage('Confirmed ENS transaction and refreshed evidence.');
  };
  if(!config.data?.enabled)return null;
  const owned=sameAddress(wallet.account,operator);const selected=ensName||name;
  return <Panel title="Manage ENS identity"><div className="stack stack-4">
    <p>Operator owns the subname and its dedicated resolver. Sepolia ETH pays ENS gas. Hedera authorization and repayments remain separate.</p>
    {!owned?<p>Connect operator {operator} to activate or manage this identity. A namespace registrar may resume an operation to issue its name.</p>:null}
    {owned&&!retired?<>
      <TextField label={`Full ENS name${config.data.parent?` under ${config.data.parent}`:''}`} value={name} onChange={value=>{setName(value);setReview(null);}}/>
      <label>Action <select value={mode} onChange={e=>{setMode(e.target.value as typeof mode);setReview(null);}}><option value="create">Create subname</option><option value="attach">Attach / refresh owned name</option></select></label>
      <Button disabled={busy||!name} onClick={()=>void run(async()=>{setReview(await api.post('/api/ens/prepare',{agentId,name,mode,expiresAt:Math.floor(Date.now()/1000)+900}));})}>Check name and prepare activation</Button>
      {review?<div className="stack stack-3"><details open><summary>Review signed identity change</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{review.message}</pre>{review.operation.plans.map((p,i)=><p key={i}>{p.label} · chain {p.chainId}</p>)}</details>
        <Button disabled={busy} onClick={()=>void run(async()=>{const client=await walletOn(296);const signature=await client.signMessage({message:review.message});saveOp(await api.post('/api/ens/activate',{input:review.input,signature}));setReview(null);})}>Sign reviewed activation</Button></div>:null}
    </>:null}
    <TextField label="Saved activation ID (also shareable with namespace registrar)" value={resume} onChange={setResume}/>
    <Button disabled={busy||!resume} onClick={()=>void run(async()=>{saveOp(await api.get(`/api/ens/operations/${resume}`));})}>Resume activation</Button>
    {op?<div className="stack stack-3"><p>Activation: {op.state} · {op.name}</p>
      {op.plans.map((plan,index)=><div key={index}><Button disabled={busy||!owned||!!op.receipts[String(index)]} onClick={()=>void run(()=>execute(index))}>{op.receipts[String(index)]?'Confirmed · ':''}{plan.label} · {plan.chainId===11155111?'Sepolia':'Hedera'}</Button></div>)}
      {op.issuance?<Button disabled={busy||!op.receipts['0']||!!op.receipts['-1']} onClick={()=>void run(async()=>{if(config.data!.issuance==='configured-signer')saveOp(await api.post('/api/ens/issue',{id:op.id}));else await execute(-1);})}>Issue subname · namespace registrar</Button>:null}
      <TextField label="Transaction index (-1 for issuance)" value={confirmIndex} onChange={setConfirmIndex}/><TextField label="Submitted transaction hash" value={confirmHash} onChange={setConfirmHash}/>
      <Button disabled={busy} onClick={()=>void run(async()=>{const index=Number(confirmIndex);const hash=confirmHash||localStorage.getItem(`instifi:ens:receipt:${op.id}:${index}`);if(!hash)throw new Error('No saved transaction hash.');await confirm(index,hash as Hex);})}>Retry receipt confirmation</Button>
    </div>:null}
    {owned?<>
      <TextField label="Previous runtime to revoke (after rotation)" value={previous} onChange={setPrevious}/>
      <Button disabled={busy||!selected} onClick={()=>void run(()=>manage('revoke',{target:previous||runtime}))}>Revoke runtime public-record permissions</Button>
      {!retired?<><p>Associate operator {operator} and runtime {runtime} on Hedera with {selected||'the selected name'}. Consent grants no spending authority and expires after {Math.round(config.data.consentSeconds/86400)} days.</p>
        <details><summary>Copy prompt for the external runtime</summary><pre style={{whiteSpace:'pre-wrap'}}>After reviewing the identity at {config.data.apiBase}/api/ens/agents/{agentId}, sign ENSIP-28 account consent for {selected}, account chain 296, ENS chain 11155111 using your existing runtime key locally. Use `pnpm ens:consent {selected}` with RUNTIME_KEY_FILE configured locally. Return only JSON containing account, expiresAt and signature. Never share a private key. This signature is separate from onboarding EIP-191 consent.</pre></details>
        <TextField label="Runtime consent JSON" value={signatureJson} onChange={setSignatureJson}/>
        <Button disabled={busy||!signatureJson||!selected} onClick={()=>void run(async()=>{const proof=JSON.parse(signatureJson);if(!sameAddress(proof.account,runtime))throw new Error('Use the current runtime consent.');const expiresAt=Math.floor(Date.now()/1000)+config.data!.consentSeconds;const client=await walletOn(11155111);const signature=await client.signTypedData(accountConsent(selected,operator,expiresAt));await manage('consents',{proofs:[{account:operator,expiresAt,signature},proof],...(previous?{oldAccounts:[previous]}:{})});})}>Sign operator consent and publish both proofs</Button>
        <Button disabled={busy||!selected} onClick={()=>void run(()=>manage('grant'))}>Grant current runtime context and endpoint permissions</Button>
      </>:null}
      <Button disabled={busy||!selected} onClick={()=>void run(()=>manage('retire',previous?{oldAccounts:[previous]}:{}))}>Revoke ENS association and runtime permissions</Button>
      <Button disabled={busy} onClick={()=>void run(async()=>{const pending=managePending||JSON.parse(localStorage.getItem(`instifi:ens:manage:${agentId}`)||'null');if(!pending)throw new Error('No pending management transaction.');await api.post('/api/ens/manage/confirm',pending);setManagePending(null);localStorage.removeItem(`instifi:ens:manage:${agentId}`);setMessage('Management receipt confirmed.');})}>Recover pending management confirmation</Button>
    </>:null}
    <p role="status" style={{overflowWrap:'anywhere'}}>{message}</p>
  </div></Panel>;
}
