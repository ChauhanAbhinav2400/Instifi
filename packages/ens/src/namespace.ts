import { encodeFunctionData, keccak256, stringToHex, zeroAddress, type Address, type PublicClient } from 'viem';
import { ensAddresses, assertEnsNetwork, nameLocation } from './client.ts';
import { UserRegistryImplAbi as registryAbi, VerifiableFactoryAbi as factoryAbi } from './abis.ts';
import { ensName, sameAddress, withAdmin, type PlannedTransaction } from './standards.ts';
import { ensTx } from './plans.ts';

/** A registrar-only root cannot overwrite existing children. Parent can still replace this registry. */
export async function namespacePlan(client:PublicClient,parentInput:string,owner:Address,issuer:Address) {
  await assertEnsNetwork(client);
  const parent=ensName(parentInput);
  const location=await nameLocation(client,parent);
  const allowed=await client.readContract({address:location.registry,abi:registryAbi,functionName:'hasRoles',args:[location.tokenId,1n<<20n,owner]});
  if(!sameAddress(location.owner,owner)||!allowed)throw new Error('Namespace owner must own the parent and have SET_SUBREGISTRY permission. Register/select a parent in the Sepolia ENS app first.');
  const salt=BigInt(keccak256(stringToHex(`instifi.namespace.v1:${parent}`)));
  const registry=await client.readContract({address:ensAddresses.factory,abi:factoryAbi,functionName:'predictProxyAddress',args:[owner,salt]});
  const linked=await client.readContract({address:location.registry,abi:registryAbi,functionName:'getSubregistry',args:[location.label]});
  if(!sameAddress(linked,zeroAddress)&&!sameAddress(linked,registry))throw new Error('Parent already has another subregistry. Refusing to replace it. Select another parent.');
  const plans:PlannedTransaction[]=[];
  const code=await client.getCode({address:registry});
  if(!code||code==='0x') {
    const grants=[{account:owner,roleBitmap:withAdmin(1n|(1n<<8n))}];
    if(!sameAddress(owner,issuer))grants.push({account:issuer,roleBitmap:1n});
    const init=encodeFunctionData({abi:registryAbi,functionName:'initialize',args:[grants]});
    plans.push(ensTx(ensAddresses.factory,encodeFunctionData({abi:factoryAbi,functionName:'deployProxy',args:[ensAddresses.registryImpl,salt,init]}),'Deploy ENSv2 agent namespace registry'));
  } else {
    const implementation=await client.readContract({address:ensAddresses.factory,abi:factoryAbi,functionName:'verifyContract',args:[registry]});
    if(!sameAddress(implementation,ensAddresses.registryImpl))throw new Error('Predicted namespace contains another implementation.');
    const canIssue=await client.readContract({address:registry,abi:registryAbi,functionName:'hasRoles',args:[0n,1n,issuer]});
    if(!canIssue)plans.push(ensTx(registry,encodeFunctionData({abi:registryAbi,functionName:'grantRootRoles',args:[1n,issuer]}),'Grant registrar-only issuance permission'));
  }
  plans.push(ensTx(registry,encodeFunctionData({abi:registryAbi,functionName:'setParent',args:[location.registry,location.label]}),'Set namespace parent reference'));
  if(!sameAddress(linked,registry))plans.push(ensTx(location.registry,encodeFunctionData({abi:registryAbi,functionName:'setSubregistry',args:[location.tokenId,registry]}),'Link parent name to namespace registry'));
  return {parent,owner,issuer,registry,plans};
}
