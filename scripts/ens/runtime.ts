import 'dotenv/config';
import fs from 'node:fs';
import { createWalletClient, http, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { ensClient, ensConfig, readRecord } from '../../packages/ens/src/client.ts';
import { ensName, type IdentityEvidence, type PlannedTransaction } from '../../packages/ens/src/standards.ts';
const [command,input,key,value]=process.argv.slice(2);
const name=ensName(input||'');
const base=(process.env.INSTIFI_API_URL||process.env.PUBLIC_API_BASE_URL||'http://127.0.0.1:4000').replace(/\/$/,'').replace(/\/api$/,'');
async function request<T>(path:string,body?:unknown):Promise<T>{const response=await fetch(`${base}${path}`,{method:body?'POST':'GET',headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(60_000)});const json=await response.json();if(!response.ok)throw new Error(json.error?.message||'API request failed');return json as T;}
const identity=await request<IdentityEvidence>(`/api/ens/resolve?name=${encodeURIComponent(name)}`);
if(identity.status!=='VERIFIED')throw new Error(`Registry association is ${identity.status}: ${identity.reason}`);
if(command==='discover'){
  console.log(JSON.stringify(identity,null,2));
  // Only call the operator-selected API, never an arbitrary ENS endpoint.
  if(identity.records['agent-endpoint[mcp]']!==`${base}/mcp`)throw new Error('Advertised endpoint differs from configured API. Review it before connecting.');
  const result=await request('/mcp',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_agent_profile',arguments:{agentId:identity.agentId}}});
  console.log(JSON.stringify(result,null,2));
  console.log(JSON.stringify(await request(`/api/agents/${identity.agentId}/offers`),null,2));
}else if(command==='update'){
  if(!key||!value)throw new Error('Usage: ens:runtime update <name> <public-record-key> <value>');
  const file=process.env.RUNTIME_KEY_FILE;if(!file)throw new Error('Set RUNTIME_KEY_FILE locally.');
  let account;try{account=privateKeyToAccount(fs.readFileSync(file,'utf8').trim() as Hex);}catch{throw new Error('Cannot load runtime key.');}
  if(account.address.toLowerCase()!==identity.runtime?.toLowerCase())throw new Error('Local key is not the current registered runtime.');
  const input={agentId:identity.agentId,name,action:'text',key,value};
  const plan=await request<{transaction:PlannedTransaction}>('/api/ens/manage',input);
  const config=ensConfig(process.env);const client=ensClient(config.rpcUrl);
  if(await client.getChainId()!==11155111)throw new Error('ENS RPC must use Sepolia.');
  const gas=await client.estimateGas({account:account.address,to:plan.transaction.to,data:plan.transaction.data});
  const wallet=createWalletClient({account,chain:sepolia,transport:http(config.rpcUrl)});
  const hash=await wallet.sendTransaction({to:plan.transaction.to,data:plan.transaction.data,gas});console.log(`Submitted ${hash}`);
  await client.waitForTransactionReceipt({hash,confirmations:2});
  await request('/api/ens/manage/confirm',{input,hash});
  const resolved=await readRecord(client,name,'text',key);if(resolved.value!==value)throw new Error('Record readback mismatch.');
  console.log(JSON.stringify({hash,key,value:resolved.value},null,2));
}else throw new Error('Use discover or update.');
