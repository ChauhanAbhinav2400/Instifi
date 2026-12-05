import 'dotenv/config';
import fs from 'node:fs';
import { createWalletClient, getAddress, http, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { ensClient, ensConfig, deploymentDiagnostic } from '../../packages/ens/src/client.ts';
import { namespacePlan } from '../../packages/ens/src/namespace.ts';
const config=ensConfig(process.env);
const owner=getAddress(process.env.ENS_NAMESPACE_OWNER || '');
const issuer=getAddress(process.env.ENS_NAMESPACE_ISSUER || owner);
const client=ensClient(config.rpcUrl);
if(!(await deploymentDiagnostic(client)).ok)throw new Error('Pinned Sepolia deployment verification failed.');
const plan=await namespacePlan(client,config.parent || '',owner,issuer);
console.log(JSON.stringify(plan,null,2));
if(process.argv.includes('--execute')) {
  const file=process.env.ENS_NAMESPACE_OWNER_KEY_FILE;
  if(!file)throw new Error('For CLI execution set ENS_NAMESPACE_OWNER_KEY_FILE locally, or submit the displayed plans using the owner wallet.');
  let account;try{account=privateKeyToAccount(fs.readFileSync(file,'utf8').trim() as Hex);}catch{throw new Error('Cannot load namespace owner key.');}
  if(account.address.toLowerCase()!==owner.toLowerCase())throw new Error('Local key does not match namespace owner.');
  const wallet=createWalletClient({account,chain:sepolia,transport:http(config.rpcUrl)});
  for(const tx of plan.plans){const gas=await client.estimateGas({account:owner,to:tx.to,data:tx.data});const hash=await wallet.sendTransaction({to:tx.to,data:tx.data,gas});console.log(`${tx.label}: ${hash}`);const receipt=await client.waitForTransactionReceipt({hash,confirmations:2});if(receipt.status!=='success')throw new Error('Namespace transaction reverted.');}
  console.log(`ENS_NAMESPACE_REGISTRY=${plan.registry}`);
}
