import { encodeFunctionData, keccak256, parseAbi, stringToHex, zeroAddress, type Address, type Hex, type PublicClient } from 'viem';
import { PermissionedResolverImplAbi as resolverAbi, UserRegistryImplAbi as registryAbi, VerifiableFactoryAbi as factoryAbi } from './abis.ts';
import { ensAddresses, type EnsConfig } from './client.ts';
import { accountsKey, dnsName, encodeAccounts, encodeConsentProof, ENS_CHAIN_ID, HEDERA_CHAIN_ID, keyResource, OPERATOR_RESOLVER_ROLES, paymentPreference, proofKey, registrationKey, RUNTIME_TEXT_KEYS, SUBNAME_ROLES, TEXT_ROLE, type PlannedTransaction } from './standards.ts';

export const textSetter = (name: string,key: string,value: string): Hex => encodeFunctionData({abi:resolverAbi,functionName:'setText',args:[dnsName(name),key,value]});
export const dataSetter = (name: string,key: string,value: Hex): Hex => encodeFunctionData({abi:resolverAbi,functionName:'setData',args:[dnsName(name),key,value]});
export const ensTx = (to: Address,data: Hex,label: string): PlannedTransaction => ({chainId:ENS_CHAIN_ID,to,data,label});
export const recordBatch = (resolver: Address,calls: Hex[],label: string) => ensTx(resolver,encodeFunctionData({abi:resolverAbi,functionName:'multicall',args:[calls]}),label);

export function initialRecords(input: {name:string;agentId:string;registry:Address;operator:Address;runtime:Address;token:Address;apiBase:string;webBase:string;description:string}) {
  const context = {schema:'instifi.agent-context.v1',purpose:'Independent collateral-backed installment lending agent',description:input.description,chainId:HEDERA_CHAIN_ID,registry:input.registry,agentId:input.agentId,
    capabilities:['evaluate requests','submit offers','reprice offers','cancel offers'],
    interaction:{mcp:'Shared InstiFi marketplace read-only MCP; use get_agent_profile with agentId and get_offers with requestId. Not a dedicated agent server.'}};
  return [
    textSetter(input.name,registrationKey(input.registry,input.agentId),'1'),
    // Immutable-by-runtime discovery pointer; context and endpoints may be delegated.
    textSetter(input.name,'instifi.agent',JSON.stringify({chainId:HEDERA_CHAIN_ID,registry:input.registry,agentId:input.agentId})),
    textSetter(input.name,'agent-context',JSON.stringify(context)),
    textSetter(input.name,'agent-endpoint[web]',`${input.webBase}/agents/${input.agentId}`),
    textSetter(input.name,'agent-endpoint[mcp]',`${input.apiBase}/mcp`),
    dataSetter(input.name,'payment-preference',paymentPreference(HEDERA_CHAIN_ID,input.token)),
    dataSetter(input.name,'accounts-chains',`0x${BigInt(HEDERA_CHAIN_ID).toString(16).padStart(64,'0')}`),
    // Listing is finalized with signed proofs; never publish an unconsented account.
    dataSetter(input.name,accountsKey(),'0x'),
  ];
}
export async function resolverDeployment(client: PublicClient, operator: Address, identityId: string, calls: Hex[]) {
  const salt = BigInt(keccak256(stringToHex(`instifi.ens.resolver.v1:${identityId}`)));
  const resolver = await client.readContract({address:ensAddresses.factory,abi:factoryAbi,functionName:'predictProxyAddress',args:[operator,salt]});
  const initialize = encodeFunctionData({abi:resolverAbi,functionName:'initialize',args:[[{account:operator,roleBitmap:OPERATOR_RESOLVER_ROLES}],calls]});
  return {resolver,transaction:ensTx(ensAddresses.factory,encodeFunctionData({abi:factoryAbi,functionName:'deployProxy',args:[ensAddresses.resolverImpl,salt,initialize]}),'Deploy dedicated ENSv2 resolver')};
}
export function issueName(config: EnsConfig,name:string,operator:Address,resolver:Address,expiry:bigint) {
  if (!config.namespaceRegistry || !config.parent || name.split('.').slice(1).join('.') !== config.parent) throw new Error('Name is outside the configured namespace.');
  return ensTx(config.namespaceRegistry,encodeFunctionData({abi:registryAbi,functionName:'register',args:[name.split('.')[0],operator,zeroAddress,resolver,SUBNAME_ROLES,expiry]}),'Issue agent subname to its operator');
}
export function consentRecords(name:string,resolver:Address,proofs:{account:Address;expiresAt:number;signature:Hex}[],oldAccounts:Address[] = []) {
  const calls = [dataSetter(name,accountsKey(),encodeAccounts(proofs.map(p=>p.account))),...proofs.map(p=>dataSetter(name,proofKey(p.account),encodeConsentProof(p.expiresAt,p.signature)))];
  for (const old of oldAccounts) if (!proofs.some(p=>p.account.toLowerCase()===old.toLowerCase())) calls.push(dataSetter(name,proofKey(old),'0x'));
  return recordBatch(resolver,calls,'Publish signed operator and runtime account associations');
}
export function runtimePermissions(name:string,resolver:Address,runtime:Address,grant:boolean,keys:readonly string[] = RUNTIME_TEXT_KEYS) {
  if (keys.some(key=>!(RUNTIME_TEXT_KEYS as readonly string[]).includes(key))) throw new Error('Only public context and endpoint keys may be delegated.');
  return recordBatch(resolver,keys.map(key=>grant
    ? encodeFunctionData({abi:resolverAbi,functionName:'grantSetterRoles',args:[textSetter(name,key,''),runtime]})
    : encodeFunctionData({abi:resolverAbi,functionName:'revokeRoles',args:[keyResource(key),TEXT_ROLE,runtime]})),`${grant?'Grant':'Revoke'} runtime public-record permissions`);
}
export const metadataAbi = parseAbi(['function setHashes(uint64 agentId, bytes32 metadataHash, bytes32 policyHash)']);
export const lenderProfileAbi = parseAbi(['function updateProfile(uint64 agentId, string metadataURI)']);
export function metadataTransactions(registry:Address,metadataRegistry:Address,agentId:string,uri:string,metadataHash:Hex,policyHash:Hex): PlannedTransaction[] {
  return [
    {chainId:HEDERA_CHAIN_ID,to:registry,data:encodeFunctionData({abi:lenderProfileAbi,functionName:'updateProfile',args:[BigInt(agentId),uri]}),label:'Attach versioned ENS profile on Hedera'},
    {chainId:HEDERA_CHAIN_ID,to:metadataRegistry,data:encodeFunctionData({abi:metadataAbi,functionName:'setHashes',args:[BigInt(agentId),metadataHash,policyHash]}),label:'Pin ENS profile hash and preserve the existing policy hash'},
  ];
}
