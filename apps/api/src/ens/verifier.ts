import { getAddress, isAddress, zeroAddress, type Address, type Hex, type PublicClient } from 'viem';
import { ensAddresses, nameLocation, readRecord, assertEnsNetwork, type EnsConfig } from '../../../../packages/ens/src/client.ts';
import { PermissionedResolverImplAbi } from '../../../../packages/ens/src/abis.ts';
import { accountsKey, decodeAccounts, decodeConsentProof, ensName, ENS_CHAIN_ID, HEDERA_CHAIN_ID, keyResource, parsePaymentPreferences, proofKey, registrationKey, RUNTIME_TEXT_KEYS, sameAddress, TEXT_ROLE, verifyAccountConsent, type IdentityEvidence } from '../../../../packages/ens/src/standards.ts';
import type { ServiceContext } from '../service.ts';
import { registrationDocument } from '../service.ts';
import { hashCanonicalJson } from '../hashing.ts';
import { Profile } from '../schemas.ts';
import type { EnsRepository } from './repository.ts';

/** No URL from a chain or ENS record is fetched. Only exact documents in this deployment are read. */
export async function trustedMetadata(ctx:ServiceContext,repo:EnsRepository,uri:string):Promise<Record<string,unknown>|null> {
  const base = `${ctx.config.apiBase}/api/`;
  if (!uri.startsWith(base)) return null;
  const path = uri.slice(base.length);
  const version = /^ens\/metadata\/([0-9a-f]{64})\.json$/.exec(path);
  if (version) return (await repo.document(version[1]))?.document ?? null;
  const original = /^agents\/onboard\/([A-Za-z0-9_-]+)\/registration\.json$/.exec(path);
  if (original) { const record = await ctx.store.getOnboarding(original[1]); return record ? registrationDocument(ctx,record) : null; }
  return null;
}
export function committedProfile(document:Record<string,unknown>|null,hash:Hex) {
  const info = document?.instifi as Record<string,unknown>|undefined;
  const parsed = Profile.safeParse(info?.metadataHashInput);
  if (!parsed.success || hashCanonicalJson(parsed.data).toLowerCase() !== hash.toLowerCase()) return null;
  return parsed.data;
}
export class IdentityVerifier {
  private cache = new Map<string,{key:string;value:IdentityEvidence}>();
  private pending = new Map<string,Promise<IdentityEvidence>>();
  constructor(private ctx:ServiceContext,private config:EnsConfig,private ens:PublicClient,private hedera:PublicClient,private repo:EnsRepository) {}
  clear(agentId:string) { this.cache.delete(agentId); }
  async verify(agentId:string,requestedName?:string,force=false):Promise<IdentityEvidence> {
    const pendingKey = `${agentId}:${requestedName ?? ''}:${force}`;
    const running = this.pending.get(pendingKey);
    if (running) return running;
    const work = this.run(agentId,requestedName,force).finally(()=>this.pending.delete(pendingKey));
    this.pending.set(pendingKey,work);
    return work;
  }
  private async run(agentId:string,requestedName?:string,force=false):Promise<IdentityEvidence> {
    const {ctx,config,ens,hedera,repo} = this;
    const now=ctx.now();
    const evidence:IdentityEvidence = {configured:config.enabled,status:config.enabled?'UNVERIFIED':'NOT_CONFIGURED',ensName:null,reason:config.enabled?'No committed ENS identity.':'ENS is disabled.',agentId,registry:ctx.config.contracts.LenderAgentRegistry,executionChainId:ctx.config.chainId,ensChainId:ENS_CHAIN_ID,checkedAt:now,expiresAt:now+config.ttlSeconds,checks:{},records:{},accounts:[],paymentPreferences:[],permissions:[]};
    if (!config.enabled) return evidence;
    let cacheKey = '';
    try {
      if (ctx.config.chainId !== HEDERA_CHAIN_ID || await ctx.chain.chainId() !== HEDERA_CHAIN_ID) throw new Error('Identity verification requires the configured Hedera Testnet registry.');
      const [agent,hashes,hederaBlock] = await Promise.all([ctx.chain.getAgent(agentId),ctx.chain.metadataHashes(agentId),ctx.chain.blockNumber()]);
      if (!agent || !isAddress(String(agent.operator)) || sameAddress(agent.operator,zeroAddress) || Number(agent.status)===0) { evidence.status='MISMATCH'; evidence.reason='Agent does not exist in the configured registry.'; return evidence; }
      evidence.hederaBlock=hederaBlock;
      evidence.operator=getAddress(String(agent.operator)); evidence.runtime=getAddress(String(agent.runtime));
      evidence.checks.registry=true; evidence.checks.active=Number(agent.status)===1;
      if (!hashes) throw new Error('Metadata commitments are unavailable.');
      const document = await trustedMetadata(ctx,repo,String(agent.metadataURI));
      const profile = committedProfile(document,hashes.metadataHash);
      if (!profile) {evidence.reason='The current registry URI must identify a hash-verified InstiFi profile. Attach a signed versioned profile first.';return evidence;}
      const name = requestedName ? ensName(requestedName) : profile.ensName ? ensName(profile.ensName) : null;
      evidence.ensName=name;
      if (Number(agent.status)===3) {evidence.status='REVOKED';evidence.reason='The Hedera agent is retired. Revoke ENS records and permissions using the operator wallet.'; return await this.save(evidence);}
      if (!name) return evidence;
      evidence.checks.metadataHash=true;
      evidence.checks.metadataName=profile.ensName===name;
      if (!evidence.checks.metadataName) {evidence.status='MISMATCH';evidence.reason='Committed metadata declares a different ENS name.';return await this.save(evidence);}
      const info = document?.instifi as Record<string,unknown>|undefined;
      evidence.checks.documentBinding=info?.chainId===HEDERA_CHAIN_ID && sameAddress(info.registry,evidence.registry) && String(info.agentId)===agentId && sameAddress(info.operator,agent.operator);
      evidence.checks.runtimeCurrent=sameAddress(info?.runtime,agent.runtime);
      evidence.checks.policyUnchanged=String(info?.policyHash).toLowerCase()===hashes.policyHash.toLowerCase();
      if (!evidence.checks.runtimeCurrent || !evidence.checks.policyUnchanged) {evidence.status='STALE';evidence.reason='Runtime or policy changed. Revoke old runtime permissions and refresh the signed identity.';return await this.save(evidence);}
      if (!evidence.checks.documentBinding) {evidence.status='MISMATCH';evidence.reason='Registration metadata is bound to a different registry entry.';return await this.save(evidence);}
      cacheKey=JSON.stringify([name,agent.operator,agent.runtime,agent.status,agent.metadataURI,hashes]);
      const cached=this.cache.get(agentId);
      if (!force && cached?.key===cacheKey && cached.value.expiresAt>now) return cached.value;
      await assertEnsNetwork(ens);
      const block=await ens.getBlockNumber(); evidence.ensBlock=block.toString();
      const location=await nameLocation(ens,name,block);
      evidence.owner=location.owner; evidence.resolver=location.resolver;
      evidence.checks.nameOwned=sameAddress(location.owner,agent.operator) && Number(location.expiry)>now;
      const attestation=await readRecord(ens,name,'text',registrationKey(evidence.registry as Address,agentId),block);
      evidence.records[registrationKey(evidence.registry as Address,agentId)]=attestation.value;
      evidence.checks.resolver=sameAddress(attestation.resolver,location.resolver) && !sameAddress(location.resolver,zeroAddress);
      evidence.checks.registryAttestation=attestation.value.length>0;
      const texts=await Promise.all(['instifi.agent',...RUNTIME_TEXT_KEYS].map(async key=>[key,(await readRecord(ens,name,'text',key,block)).value] as const));
      for (const [key,value] of texts) {if (value.length>16384) throw new Error('ENS text record exceeds supported size.');evidence.records[key]=value;}
      let pointer:Record<string,unknown>={};
      try { pointer=JSON.parse(evidence.records['instifi.agent']); } catch { /* check below fails */ }
      evidence.checks.discoveryBinding=pointer.chainId===HEDERA_CHAIN_ID && sameAddress(pointer.registry,evidence.registry) && pointer.agentId===agentId;
      evidence.checks.sharedMcp=evidence.records['agent-endpoint[mcp]']===`${ctx.config.apiBase}/mcp`;
      const accountList=decodeAccounts((await readRecord(ens,name,'data',accountsKey(),block)).value as Hex);
      for (const [role,account] of [['operator',evidence.operator],['runtime',evidence.runtime]] as const) {
        const proof=(await readRecord(ens,name,'data',proofKey(account),block)).value as Hex;
        const listed=accountList.some(x=>sameAddress(x,account));
        const valid=listed && proof!=='0x' && await verifyAccountConsent(hedera,name,account,proof,now);
        let expiresAt:number|undefined; try {expiresAt=decodeConsentProof(proof).expiresAt;}catch{/* missing proof */}
        evidence.accounts.push({account,role,valid,expiresAt});
        evidence.checks[`${role}Consent`]=valid;
        if(valid&&expiresAt)evidence.expiresAt=Math.min(evidence.expiresAt,expiresAt);
      }
      const payment=(await readRecord(ens,name,'data','payment-preference',block)).value as Hex;
      evidence.records['payment-preference']=payment;
      try {evidence.paymentPreferences=parsePaymentPreferences(payment);evidence.checks.paymentPreferenceValid=true;}catch{evidence.checks.paymentPreferenceValid=false;}
      for (const key of RUNTIME_TEXT_KEYS) {
        const granted=await ens.readContract({address:location.resolver,abi:PermissionedResolverImplAbi,functionName:'hasRoles',args:[keyResource(key),TEXT_ROLE,evidence.runtime],blockNumber:block}).catch(()=>false);
        evidence.permissions.push({runtime:evidence.runtime,key,granted});
      }
      evidence.checks.oldRuntimePermissionsRevoked=true;
      for(const previous of await repo.knownRuntimes(agentId))if(!sameAddress(previous,evidence.runtime))for(const key of RUNTIME_TEXT_KEYS){
        const granted=await ens.readContract({address:location.resolver,abi:PermissionedResolverImplAbi,functionName:'hasRoles',args:[keyResource(key),TEXT_ROLE,previous],blockNumber:block});
        evidence.permissions.push({runtime:previous,key,granted});if(granted)evidence.checks.oldRuntimePermissionsRevoked=false;
      }
      const rootRoles=await ens.readContract({address:location.resolver,abi:PermissionedResolverImplAbi,functionName:'roles',args:[0n,evidence.runtime],blockNumber:block}).catch(()=>null);
      evidence.checks.runtimeHasNoRootAuthority=rootRoles===0n;
      // Detect a concurrent Hedera rotation/retirement during slow Sepolia reads.
      const [latest,latestHashes]=await Promise.all([ctx.chain.getAgent(agentId),ctx.chain.metadataHashes(agentId)]);
      if (!latest || !sameAddress(latest.runtime,agent.runtime) || !sameAddress(latest.operator,agent.operator) || latest.metadataURI!==agent.metadataURI || Number(latest.status)!==Number(agent.status)) {evidence.status='STALE';evidence.reason='Registry state changed during verification. Refresh.';}
      else if(!latestHashes||latestHashes.metadataHash!==hashes.metadataHash||latestHashes.policyHash!==hashes.policyHash||!evidence.checks.oldRuntimePermissionsRevoked){evidence.status='STALE';evidence.reason='Commitments changed or a previous runtime still has ENS write permissions.';}
      else if (!evidence.checks.nameOwned || !evidence.checks.resolver || !evidence.checks.discoveryBinding || !evidence.checks.runtimeHasNoRootAuthority) {evidence.status='MISMATCH';evidence.reason='ENS ownership, resolver, discovery pointer or runtime authority does not match this agent.';}
      else if (!evidence.checks.registryAttestation) {evidence.status='REVOKED';evidence.reason='The ENSIP-25 attestation is absent or has been revoked.';}
      else {evidence.status='VERIFIED';evidence.reason='Registry metadata and the ENSIP-25 record agree. Account consent and endpoint checks are shown separately.';}
    } catch {evidence.status='RESOLUTION_ERROR';evidence.reason='Could not complete both-chain verification. Check RPC connectivity, namespace and resolver support; no cached verification is asserted.';evidence.expiresAt=now+10;}
    if (cacheKey) { if(this.cache.size>=500)this.cache.delete(this.cache.keys().next().value!);this.cache.set(agentId,{key:cacheKey,value:evidence}); }
    return await this.save(evidence);
  }
  private async save(value:IdentityEvidence) {await this.repo.saveEvidence(value);return value;}
  async discover(input:string) {
    const name=ensName(input);
    if (!this.config.enabled) throw new Error('ENS is disabled.');
    await assertEnsNetwork(this.ens);
    const pointer=(await readRecord(this.ens,name,'text','instifi.agent')).value;
    if (pointer.length>2048) throw new Error('Invalid discovery pointer.');
    const entry=JSON.parse(pointer) as Record<string,unknown>;
    if (entry.chainId!==HEDERA_CHAIN_ID || !sameAddress(entry.registry,this.ctx.config.contracts.LenderAgentRegistry) || !/^[1-9][0-9]*$/.test(String(entry.agentId))) throw new Error('This name does not point to the configured InstiFi registry.');
    return this.verify(String(entry.agentId),name);
  }
}
