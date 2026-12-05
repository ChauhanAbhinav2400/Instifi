import { createPublicClient, decodeFunctionResult, encodeFunctionData, getAddress, http, keccak256, namehash, parseAbi, zeroAddress, type Address, type Hex, type PublicClient } from 'viem';
import { sepolia } from 'viem/chains';
import deployment from '../../../deployments/ens-sepolia.json' with { type: 'json' };
import { RootRegistryAbi, UniversalResolverV2Abi, UserRegistryImplAbi, VerifiableFactoryAbi, PermissionedResolverImplAbi } from './abis.ts';
import { dnsName, ENS_CHAIN_ID, ensName, sameAddress, type PlannedTransaction } from './standards.ts';

export { deployment as ensDeployment };
export const ensAddresses = {
  factory:getAddress(deployment.contracts.VerifiableFactory.address),
  registryImpl:getAddress(deployment.contracts.UserRegistryImpl.address),
  resolverImpl:getAddress(deployment.contracts.PermissionedResolverImpl.address),
  root:getAddress(deployment.contracts.RootRegistry.address),
  ethRegistry:getAddress(deployment.contracts.ETHRegistry.address),
  universal:getAddress(deployment.universalResolver),
};
export interface EnsConfig {
  enabled: boolean; rpcUrl: string; parent: string | null; namespaceRegistry: Address | null;
  ttlSeconds: number; consentSeconds: number; publicRpcUrl: string;
}
export function ensConfig(env: Record<string,string|undefined>): EnsConfig {
  const rpcUrl = env.ENS_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
  const ttl = Number(env.ENS_CACHE_TTL_SECONDS || 60);
  const consent = Number(env.ENS_CONSENT_SECONDS || 604800);
  return {enabled:['1','true'].includes(env.ENS_ENABLED || ''),rpcUrl,
    publicRpcUrl:env.PUBLIC_ENS_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com',
    parent:env.ENS_PARENT_NAME ? ensName(env.ENS_PARENT_NAME) : null,
    namespaceRegistry:env.ENS_NAMESPACE_REGISTRY ? getAddress(env.ENS_NAMESPACE_REGISTRY) : null,
    ttlSeconds:Number.isFinite(ttl) ? Math.max(10,Math.min(300,ttl)) : 60,
    consentSeconds:Number.isFinite(consent) ? Math.max(300,Math.min(30*86400,consent)) : 604800};
}
export function ensClient(rpcUrl: string): PublicClient {
  // Arbitrary offchain resolver URLs must never cause server-side fetches.
  return createPublicClient({chain:sepolia,transport:http(rpcUrl,{timeout:12_000,retryCount:1}),ccipRead:false}) as PublicClient;
}
export const profileAbi = parseAbi(['function text(bytes32 node,string key) view returns (string)','function data(bytes32 node,string key) view returns (bytes)']);
export async function readRecord(client: PublicClient, name: string, kind: 'text'|'data', key: string, blockNumber?: bigint): Promise<{value: string; resolver: Address}> {
  const query = encodeFunctionData({abi:profileAbi,functionName:kind,args:[namehash(ensName(name)),key]});
  const [result,resolver] = await client.readContract({address:ensAddresses.universal,abi:UniversalResolverV2Abi,functionName:'resolve',args:[dnsName(name),query],blockNumber});
  return {value:decodeFunctionResult({abi:profileAbi,functionName:kind,data:result}),resolver};
}
/** Walk actual ENSv2 registries; never infer ownership from a resolver's ETH address. */
export async function nameLocation(client: PublicClient, name: string, blockNumber?: bigint) {
  const labels = ensName(name).split('.').reverse();
  let registry: Address = ensAddresses.root;
  for (let i=0; i<labels.length-1; i++) {
    registry = await client.readContract({address:registry,abi:RootRegistryAbi,functionName:'getSubregistry',args:[labels[i]],blockNumber});
    if (sameAddress(registry,zeroAddress)) throw new Error('No ENSv2 subregistry for this name.');
  }
  const label = labels.at(-1)!;
  const [owner,resolver,tokenId,expiry] = await Promise.all([
    client.readContract({address:registry,abi:UserRegistryImplAbi,functionName:'findOwner',args:[label],blockNumber}),
    client.readContract({address:registry,abi:UserRegistryImplAbi,functionName:'getResolver',args:[label],blockNumber}),
    client.readContract({address:registry,abi:UserRegistryImplAbi,functionName:'findTokenId',args:[label],blockNumber}),
    client.readContract({address:registry,abi:UserRegistryImplAbi,functionName:'findExpiry',args:[label],blockNumber}),
  ]);
  return {registry,label,owner,resolver,tokenId,expiry};
}
export async function assertEnsNetwork(client: PublicClient) {
  if (await client.getChainId() !== ENS_CHAIN_ID) throw new Error('ENS RPC must be Ethereum Sepolia (11155111).');
}
export async function deploymentDiagnostic(client: PublicClient) {
  await assertEnsNetwork(client);
  const contracts = await Promise.all(Object.entries(deployment.contracts).map(async ([name,item]) => {
    const code = await client.getCode({address:getAddress(item.address)});
    let masked=code?.slice(2) ?? '';
    for(const range of item.immutableRanges)masked=masked.slice(0,range.start*2)+'0'.repeat(range.length*2)+masked.slice((range.start+range.length)*2);
    const matches=!!code && (code.length-2)/2===item.codeLength && keccak256(`0x${masked}`)===item.normalizedCodeHash;
    return {name,address:item.address,present:!!code && code !== '0x',bytecodeMatches:matches,codeHash:code && code !== '0x' ? keccak256(code):null,artifactCodeHash:item.codeHash};
  }));
  const universalCode = await client.getCode({address:ensAddresses.universal});
  const eth = await client.readContract({address:ensAddresses.root,abi:RootRegistryAbi,functionName:'getSubregistry',args:['eth']});
  const ok = contracts.every(c=>c.bytecodeMatches) && !!universalCode && universalCode !== '0x' && sameAddress(eth,ensAddresses.ethRegistry);
  return {ok,checks:{artifactBytecodeMatches:contracts.every(c=>c.bytecodeMatches)},bytecodeNote:'Compared full bytecode and length after masking only compiler-declared immutable ranges. Constructor values are not established by this check.',chainId:ENS_CHAIN_ID,revision:deployment.revision,contracts,universalResolver:ensAddresses.universal,ethRegistry:eth,checkedAt:new Date().toISOString()};
}
export async function assertDedicatedResolver(client: PublicClient, resolver: Address, operator: Address) {
  const implementation = await client.readContract({address:ensAddresses.factory,abi:VerifiableFactoryAbi,functionName:'verifyContract',args:[resolver]});
  if (!sameAddress(implementation,ensAddresses.resolverImpl)) throw new Error('Resolver is not the pinned ENSv2 PermissionedResolver deployment.');
  const allowed = await client.readContract({address:resolver,abi:PermissionedResolverImplAbi,functionName:'hasRoles',args:[0n,(1n<<132n)|(1n<<152n),operator]});
  if (!allowed) throw new Error('Current operator lacks resolver administration rights.');
  const count=await client.readContract({address:resolver,abi:[{type:'function',name:'getRecordCount',stateMutability:'view',inputs:[],outputs:[{type:'uint256'}]}],functionName:'getRecordCount'});
  if(count!==1n)throw new Error('Delegation requires a dedicated single-record resolver.');
}
export async function confirmTransaction(client: PublicClient, hash: Hex, plan: PlannedTransaction, sender: Address) {
  if (await client.getChainId() !== plan.chainId) throw new Error('Receipt network mismatch.');
  const [receipt,transaction] = await Promise.all([client.getTransactionReceipt({hash}),client.getTransaction({hash})]);
  if (receipt.status !== 'success' || !sameAddress(transaction.to,plan.to) || !sameAddress(transaction.from,sender) || transaction.input.toLowerCase() !== plan.data.toLowerCase() || transaction.value !== BigInt(plan.value || 0)) throw new Error('Transaction does not match the prepared ENS operation.');
  const head = await client.getBlockNumber();
  if (head < receipt.blockNumber+1n) throw new Error('Waiting for a second block confirmation. Retry confirmation.');
  return {hash,blockNumber:receipt.blockNumber.toString(),blockHash:receipt.blockHash};
}
