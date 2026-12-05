import { createPublicClient, createWalletClient, encodeFunctionData, getAddress, http, isAddress, keccak256, stringToHex, zeroAddress, type Address, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { canonicalJson } from '../../../../packages/protocol/src/index.ts';
import { assertDedicatedResolver, assertEnsNetwork, confirmTransaction, ensAddresses, ensClient, ensConfig, nameLocation, readRecord, type EnsConfig } from '../../../../packages/ens/src/client.ts';
import { PermissionedResolverImplAbi, UserRegistryImplAbi } from '../../../../packages/ens/src/abis.ts';
import { accountConsent, accountsKey, encodeAccounts, encodeConsentProof, ensName, HEDERA_CHAIN_ID, OPERATOR_RESOLVER_ROLES, proofKey, registrationKey, RUNTIME_TEXT_KEYS, sameAddress, verifyAccountConsent, type PlannedTransaction } from '../../../../packages/ens/src/standards.ts';
import { consentRecords, dataSetter, initialRecords, issueName, metadataTransactions, recordBatch, resolverDeployment, runtimePermissions, textSetter } from '../../../../packages/ens/src/plans.ts';
import type { ServiceContext } from '../service.ts';
import { requireProductStore } from '../service.ts';
import { AppError } from '../errors.ts';
import { hashCanonicalJson } from '../hashing.ts';
import { Profile } from '../schemas.ts';
import { EnsRepository, type EnsOperation } from './repository.ts';
import { committedProfile, IdentityVerifier, trustedMetadata } from './verifier.ts';

export interface ActivationInput { agentId:string; name:string; mode:'create'|'attach'; expiresAt:number; profile?:Profile }
export interface ManagementInput {
  agentId:string;name:string;action:'consents'|'grant'|'revoke'|'retire'|'text';
  target?:Address; keys?:string[]; key?:string;value?:string;
  proofs?:{account:Address;expiresAt:number;signature:Hex}[];oldAccounts?:Address[];
}
export class EnsService {
  readonly config:EnsConfig;
  readonly client:PublicClient;
  readonly hedera:PublicClient;
  readonly repository:EnsRepository;
  readonly verifier:IdentityVerifier;
  private issuer:PrivateKeyAccount|null;
  private configurationError:string|null=null;
  private issuing=new Map<string,Promise<EnsOperation>>();
  constructor(private ctx:ServiceContext,env:Record<string,string|undefined>) {
    try{this.config=ensConfig(env);}catch{this.config=ensConfig({});this.configurationError='Invalid ENS name or namespace address. ENS is disabled; Hedera services remain available.';}
    this.client=ensClient(this.config.rpcUrl);
    this.hedera=createPublicClient({transport:http(ctx.config.rpcUrl || 'https://testnet.hashio.io/api',{timeout:12_000,retryCount:1}),ccipRead:false});
    this.repository=new EnsRepository(ctx.dataStore,ctx.config.chainId,ctx.config.contracts.LenderAgentRegistry,ctx.isTest);
    this.verifier=new IdentityVerifier(ctx,this.config,this.client,this.hedera,this.repository);
    this.issuer=null;
    try{if(this.config.enabled&&env.ENS_NAMESPACE_PRIVATE_KEY)this.issuer=privateKeyToAccount(env.ENS_NAMESPACE_PRIVATE_KEY as Hex);}catch{this.configurationError='Invalid namespace signer configuration. Use namespace wallet issuance or fix the local signer.';}
  }
  publicConfig() { return {enabled:this.config.enabled,configurationError:this.configurationError,chainId:11155111,executionChainId:this.ctx.config.chainId,parent:this.config.parent,namespaceRegistry:this.config.namespaceRegistry,
    rpcUrl:this.config.publicRpcUrl,addresses:ensAddresses,cacheTtlSeconds:this.config.ttlSeconds,consentSeconds:this.config.consentSeconds,
    issuance:this.issuer?'configured-signer':'namespace-owner-wallet',issuer:this.issuer?.address ?? null,
    protocols:{context:'agent-context',mcp:`${this.ctx.config.apiBase}/mcp`},apiBase:this.ctx.config.apiBase,registry:this.ctx.config.contracts.LenderAgentRegistry,loanAsset:this.ctx.config.loanAsset}; }
  private ready() {requireProductStore(this.ctx);if(!this.config.enabled)throw new AppError('not_configured','Enable ENS to use identity activation.');}
  private async current(agentId:string) {
    this.ready();
    if(this.ctx.config.chainId!==HEDERA_CHAIN_ID || await this.ctx.chain.chainId()!==HEDERA_CHAIN_ID) throw new AppError('wrong_chain','ENS identity is configured for Hedera Testnet agents.');
    const [agent,hashes]=await Promise.all([this.ctx.chain.getAgent(agentId),this.ctx.chain.metadataHashes(agentId)]);
    if(!agent || Number(agent.status)===0 || !isAddress(String(agent.operator)) || sameAddress(agent.operator,zeroAddress) || !hashes)throw new AppError('agent_not_found','Registered agent and hash commitments are required.');
    return {agent,hashes,operator:getAddress(String(agent.operator)),runtime:getAddress(String(agent.runtime))};
  }
  async prepare(input:ActivationInput) {
    const {ctx}=this;
    const name=ensName(input.name);
    if(input.expiresAt<=ctx.now() || input.expiresAt>ctx.now()+900)throw new AppError('invalid_expiry','Activation authorization must expire within fifteen minutes.');
    const {agent,hashes,operator,runtime}=await this.current(input.agentId);
    if(Number(agent.status)===3)throw new AppError('agent_ineligible','A retired agent cannot activate a new ENS identity.');
    const currentDoc=await trustedMetadata(ctx,this.repository,String(agent.metadataURI));
    const supplied=input.profile ? Profile.parse(input.profile):null;
    const original=committedProfile(currentDoc,hashes.metadataHash) ?? (supplied && hashCanonicalJson(supplied).toLowerCase()===hashes.metadataHash.toLowerCase()?supplied:null);
    if(!original)throw new AppError('metadata_hash_mismatch','Supply the current canonical profile or restore its registration document. Its hash must match Hedera.');
    const profile=Profile.parse({...original,ensName:name});
    const metadataHash=hashCanonicalJson(profile);
    const intent={purpose:'InstiFi ENS identity activation v1',api:ctx.config.apiBase,ensChainId:11155111,chainId:HEDERA_CHAIN_ID,registry:ctx.config.contracts.LenderAgentRegistry,agentId:input.agentId,operator,runtime,name,mode:input.mode,previousMetadataURI:String(agent.metadataURI),previousMetadataHash:hashes.metadataHash,metadataHash,policyHash:hashes.policyHash,expiresAt:input.expiresAt};
    const message=canonicalJson(intent);
    const id=keccak256(stringToHex(message)).slice(2);
    const metadataURI=`${ctx.config.apiBase}/api/ens/metadata/${id}.json`;
    const document={type:'instifi.agent.registration.v1',name:profile.name,description:profile.description,services:profile.services,ensName:name,
      instifi:{chainId:HEDERA_CHAIN_ID,registry:ctx.config.contracts.LenderAgentRegistry,agentId:input.agentId,operator,runtime,vault:agent.vault,metadataHash,metadataHashInput:profile,policyHash:hashes.policyHash,previousMetadataURI:agent.metadataURI,identityVersion:id}};
    await assertEnsNetwork(this.client);
    let resolver:Address;
    const plans:PlannedTransaction[]=[];
    let issuance:PlannedTransaction|null=null;
    if(input.mode==='create') {
      if(!this.config.parent || !this.config.namespaceRegistry || name.split('.').slice(1).join('.')!==this.config.parent)throw new AppError('invalid_request','Choose a direct child of the configured ENS namespace.');
      const parent=await nameLocation(this.client,this.config.parent);
      const linked=await this.client.readContract({address:parent.registry,abi:UserRegistryImplAbi,functionName:'getSubregistry',args:[parent.label]});
      if(!sameAddress(linked,this.config.namespaceRegistry) || Number(parent.expiry)<=ctx.now()+86400)throw new AppError('not_configured','Parent registry is not linked or its registration expires too soon.');
      const owner=await this.client.readContract({address:this.config.namespaceRegistry,abi:UserRegistryImplAbi,functionName:'findOwner',args:[name.split('.')[0]]});
      if(!sameAddress(owner,zeroAddress))throw new AppError('conflict','That name is already registered. Choose another label or attach the name you own.');
      const deployed=await resolverDeployment(this.client,operator,id,initialRecords({name,agentId:input.agentId,registry:ctx.config.contracts.LenderAgentRegistry,operator,runtime,token:ctx.config.loanAsset.address,apiBase:ctx.config.apiBase,webBase:ctx.config.publicOrigin,description:profile.description}));
      resolver=deployed.resolver;plans.push(deployed.transaction);
      const expiry=BigInt(Math.min(Number(parent.expiry),input.expiresAt+365*86400));
      issuance=issueName(this.config,name,operator,resolver,expiry);
    } else {
      const location=await nameLocation(this.client,name);
      if(!sameAddress(location.owner,operator))throw new AppError('forbidden','The current Hedera operator must own this ENS name.');
      const records=initialRecords({name,agentId:input.agentId,registry:ctx.config.contracts.LenderAgentRegistry,operator,runtime,token:ctx.config.loanAsset.address,apiBase:ctx.config.apiBase,webBase:ctx.config.publicOrigin,description:profile.description});
      let managed=false;
      try{await assertDedicatedResolver(this.client,location.resolver,operator);const pointer=JSON.parse((await readRecord(this.client,name,'text','instifi.agent')).value);managed=pointer.chainId===296&&sameAddress(pointer.registry,ctx.config.contracts.LenderAgentRegistry)&&pointer.agentId===input.agentId;}catch{/* prepare explicit replacement below */}
      if(managed){resolver=location.resolver;plans.push(recordBatch(resolver,records,'Refresh agent records and reset account listing for fresh consent'));}
      else {
        const allowed=await this.client.readContract({address:location.registry,abi:UserRegistryImplAbi,functionName:'hasRoles',args:[location.tokenId,1n<<24n,operator]});
        if(!allowed)throw new AppError('forbidden','Operator lacks SET_RESOLVER permission for the owned name.');
        const deployed=await resolverDeployment(this.client,operator,id,records);resolver=deployed.resolver;plans.push(deployed.transaction);
        plans.push({chainId:11155111,to:location.registry,data:encodeFunctionData({abi:UserRegistryImplAbi,functionName:'setResolver',args:[location.tokenId,resolver]}),label:'Replace this name resolver with a dedicated agent resolver (previous records stop resolving)'});
      }
    }
    plans.push(...metadataTransactions(ctx.config.contracts.LenderAgentRegistry,ctx.config.contracts.MetadataRegistry,input.agentId,metadataURI,metadataHash,hashes.policyHash));
    const operation:EnsOperation={id,agentId:input.agentId,name,operator,runtime,resolver,mode:input.mode,documentId:id,metadataURI,metadataHash,policyHash:hashes.policyHash,plans,receipts:{},issuance,issuer:this.issuer?.address ?? null,state:'PENDING',createdAt:ctx.now()};
    return {intent,message,document,operation,input:{...input,name}};
  }
  async activate(input:ActivationInput,signature:Hex) {
    const prepared=await this.prepare(input);
    const valid=await this.hedera.verifyMessage({address:prepared.operation.operator,message:prepared.message,signature}).catch(()=>false);
    if(!valid)throw new AppError('unauthorized','Only the current registry operator can authorize identity attachment.');
    await this.repository.putDocument({id:prepared.operation.id,agentId:input.agentId,name:prepared.operation.name,operator:prepared.operation.operator,document:prepared.document,authorization:{intent:prepared.intent,signature}});
    await this.repository.putOperation(prepared.operation,true);
    return (await this.repository.operation(prepared.operation.id))!;
  }
  async operation(id:string) { const value=await this.repository.operation(id);if(!value)throw new AppError('not_found','ENS operation was not found.');return value; }
  async confirm(id:string,index:number,hash:Hex) {
    let op=await this.operation(id);
    const plan=index===-1?op.issuance:op.plans[index];
    if(!plan)throw new AppError('invalid_request','No transaction at that operation index.');
    let sender=op.operator;
    if(index===-1) {
      const tx=await this.client.getTransaction({hash});sender=tx.from;
      // Registry enforces registrar permission; successful exact calldata binds owner and resolver.
    }
    const receipt=await confirmTransaction(plan.chainId===11155111?this.client:this.hedera,hash,plan,sender);
    if(index===-1){const location=await nameLocation(this.client,op.name);if(!sameAddress(location.owner,op.operator)||!sameAddress(location.resolver,op.resolver))throw new AppError('registration_mismatch','Current name state differs from the issuance transaction.');}
    op=await this.repository.addReceipt(id,index,receipt);
    this.verifier.clear(op.agentId);
    const identity=await this.verifier.verify(op.agentId,op.name,true);
    if(identity.status==='VERIFIED') op=await this.repository.patchOperation(id,{state:'VERIFIED'});
    await this.ctx.store.putAudit('ens','transaction',hash,{agentId:op.agentId,name:op.name,chainId:plan.chainId,label:plan.label,...receipt});
    this.ctx.events.publish('ens.transaction.confirmed',{agentId:op.agentId,name:op.name,ensChainId:plan.chainId,hash,label:plan.label});
    return {operation:op,identity};
  }
  async issue(id:string) {
    const pending=this.issuing.get(id);if(pending)return pending;
    const work=this.repository.serialized('issuer',()=>this.doIssue(id)).finally(()=>this.issuing.delete(id));this.issuing.set(id,work);return work;
  }
  private async doIssue(id:string) {
    const op=await this.operation(id);
    if(!this.issuer || !op.issuance)throw new AppError('not_configured','Namespace owner must submit the issuance transaction with its wallet.');
    const {operator,runtime,agent,hashes}=await this.current(op.agentId);
    if(!sameAddress(operator,op.operator)||!sameAddress(runtime,op.runtime)||Number(agent.status)===3||hashes.policyHash!==op.policyHash)throw new AppError('conflict','Registry state changed. Prepare a fresh identity operation.');
    if(!op.receipts['0'])throw new AppError('invalid_state_transition','Confirm the resolver deployment first.');
    await assertEnsNetwork(this.client);await assertDedicatedResolver(this.client,op.resolver,op.operator);
    const location=await nameLocation(this.client,op.name);
    if(sameAddress(location.owner,op.operator)&&sameAddress(location.resolver,op.resolver)){if(op.issuanceHash&&!op.receipts['-1'])return (await this.confirm(op.id,-1,op.issuanceHash)).operation;return op;}
    if(!sameAddress(location.owner,zeroAddress))throw new AppError('conflict','The subname was claimed by another operation.');
    const wallet=createWalletClient({account:this.issuer,chain:sepolia,transport:http(this.config.rpcUrl)});
    // Never accept user-supplied calldata or arbitrary transaction destinations.
    const gas=await this.client.estimateGas({account:this.issuer.address,to:op.issuance.to,data:op.issuance.data});
    if(!op.issuanceSigned) {
      const request=await wallet.prepareTransactionRequest({to:op.issuance.to,data:op.issuance.data,gas});
      op.issuanceSigned=await wallet.signTransaction(request);
      op.issuanceHash=keccak256(op.issuanceSigned);
      await this.repository.patchOperation(op.id,{issuanceSigned:op.issuanceSigned,issuanceHash:op.issuanceHash});
    }
    const hash=op.issuanceHash!;
    const found=await this.client.getTransaction({hash}).catch(()=>null);
    if(!found)await this.client.sendRawTransaction({serializedTransaction:op.issuanceSigned});
    // Signed transaction is persisted before broadcasting; retries use the same nonce and hash.
    await this.ctx.store.putAudit('ens','issuance',op.id,{agentId:op.agentId,name:op.name,hash,chainId:11155111});
    await this.client.waitForTransactionReceipt({hash,confirmations:2,timeout:45_000});
    return (await this.confirm(op.id,-1,hash)).operation;
  }
  async management(input:ManagementInput) {
    const {agent,operator,runtime}=await this.current(input.agentId);
    const name=ensName(input.name);
    await assertEnsNetwork(this.client);
    const location=await nameLocation(this.client,name);
    if(!sameAddress(location.owner,operator))throw new AppError('forbidden','The registry operator does not own this name.');
    await assertDedicatedResolver(this.client,location.resolver,operator);
    const pointer=JSON.parse((await readRecord(this.client,name,'text','instifi.agent')).value);
    if(pointer.chainId!==HEDERA_CHAIN_ID||!sameAddress(pointer.registry,this.ctx.config.contracts.LenderAgentRegistry)||pointer.agentId!==input.agentId)throw new AppError('forbidden','Resolver belongs to another registry identity.');
    const oldRuntimes=(await this.repository.knownRuntimes(input.agentId)).filter(x=>!sameAddress(x,runtime));
    let transaction:PlannedTransaction;
    let sender=operator;
    if(input.action==='consents') {
      const proofs=input.proofs ?? [];
      if(proofs.length!==2 || !proofs.some(x=>sameAddress(x.account,operator)) || !proofs.some(x=>sameAddress(x.account,runtime)))throw new AppError('invalid_request','Supply consent for the current operator and runtime.');
      for(const proof of proofs)if(!await verifyAccountConsent(this.hedera,name,proof.account,encodeConsentProof(proof.expiresAt,proof.signature),this.ctx.now()))throw new AppError('consent_signature_invalid','Invalid, expired or wrong-name account consent.');
      transaction=consentRecords(name,location.resolver,proofs,[...oldRuntimes,...(input.oldAccounts ?? [])]);
    } else if(input.action==='grant'||input.action==='revoke') {
      const target=input.target ?? runtime;
      if(input.action==='grant' && (!sameAddress(target,runtime)||Number(agent.status)===3))throw new AppError('forbidden','Only the current non-retired runtime may receive public-record permissions.');
      if(input.action==='grant')for(const old of oldRuntimes)for(const key of RUNTIME_TEXT_KEYS){const granted=await this.client.readContract({address:location.resolver,abi:PermissionedResolverImplAbi,functionName:'hasRoles',args:[BigInt(keccak256(stringToHex(key))),16n,old]});if(granted)throw new AppError('conflict','Revoke the previous runtime permissions before granting the new runtime.');}
      transaction=runtimePermissions(name,location.resolver,target,input.action==='grant',input.keys);
    } else if(input.action==='text') {
      if(!(RUNTIME_TEXT_KEYS as readonly string[]).includes(input.key ?? '') || !input.value || input.value.length>8000)throw new AppError('invalid_request','Only bounded public context and endpoint updates are supported.');
      if(input.key?.startsWith('agent-endpoint')){const url=new URL(input.value);if(url.protocol!=='https:')throw new AppError('invalid_request','Endpoint updates must use HTTPS.');}
      sender=runtime;transaction=recordBatch(location.resolver,[textSetter(name,input.key!,input.value)],'Update delegated public agent record');
    } else {
      const oldAccounts=[...new Set([runtime,...oldRuntimes,...(input.oldAccounts ?? [])])];
      const calls=[textSetter(name,registrationKey(this.ctx.config.contracts.LenderAgentRegistry,input.agentId),''),dataSetter(name,accountsKey(),'0x'),dataSetter(name,proofKey(operator),'0x')];
      for(const address of oldAccounts) {
        calls.push(dataSetter(name,proofKey(address),'0x'));
        for(const key of RUNTIME_TEXT_KEYS)calls.push(encodeFunctionData({abi:PermissionedResolverImplAbi,functionName:'revokeRoles',args:[BigInt(keccak256(stringToHex(key))),16n,address]}));
      }
      transaction=recordBatch(location.resolver,calls,'Revoke ENS attestation, account listings and runtime permissions');
    }
    return {transaction,sender,operator,runtime,resolver:location.resolver};
  }
  async confirmManagement(input:ManagementInput,hash:Hex) {
    const plan=await this.management(input);
    const receipt=await confirmTransaction(this.client,hash,plan.transaction,plan.sender);
    // A successful historical receipt does not prove the record or role is still current.
    const expectedRecords:{kind:'text'|'data';key:string;value:string}[]=[];
    const expectedRoles:{target:Address;key:string;granted:boolean}[]=[];
    if(input.action==='text')expectedRecords.push({kind:'text',key:input.key!,value:input.value!});
    if(input.action==='grant'||input.action==='revoke')for(const key of input.keys??RUNTIME_TEXT_KEYS)expectedRoles.push({target:input.target??plan.runtime,key,granted:input.action==='grant'});
    if(input.action==='consents') {
      expectedRecords.push({kind:'data',key:accountsKey(),value:encodeAccounts(input.proofs!.map(p=>p.account))});
      for(const p of input.proofs!)expectedRecords.push({kind:'data',key:proofKey(p.account),value:encodeConsentProof(p.expiresAt,p.signature)});
    }
    if(input.action==='retire') {
      expectedRecords.push({kind:'text',key:registrationKey(this.ctx.config.contracts.LenderAgentRegistry,input.agentId),value:''},{kind:'data',key:accountsKey(),value:'0x'});
      for(const target of [plan.runtime,...await this.repository.knownRuntimes(input.agentId),...(input.oldAccounts??[])])for(const key of RUNTIME_TEXT_KEYS)expectedRoles.push({target,key,granted:false});
    }
    for(const record of expectedRecords){const actual=(await readRecord(this.client,input.name,record.kind,record.key)).value;if(actual!==record.value)throw new AppError('registration_mismatch','Transaction succeeded, but the current ENS record differs from the requested update. Refresh identity evidence.');}
    for(const role of expectedRoles){const granted=await this.client.readContract({address:plan.resolver,abi:PermissionedResolverImplAbi,functionName:'hasRoles',args:[BigInt(keccak256(stringToHex(role.key))),16n,role.target]});if(granted!==role.granted)throw new AppError('registration_mismatch','Transaction succeeded, but the current ENS permission differs from the requested update. Refresh identity evidence.');}
    await this.ctx.store.putAudit('ens','transaction',hash,{agentId:input.agentId,name:input.name,chainId:11155111,label:plan.transaction.label,...receipt});
    this.ctx.events.publish('ens.transaction.confirmed',{agentId:input.agentId,name:input.name,ensChainId:11155111,hash,action:input.action});
    this.verifier.clear(input.agentId);
    return {receipt,postconditionsVerified:true,identity:await this.verifier.verify(input.agentId,input.name,true)};
  }
  consentRequest(agentId:string,name:string,account:Address,expiresAt:number) {
    return {agentId,name:ensName(name),account,expiresAt,typedData:accountConsent(name,account,expiresAt),recordKey:proofKey(account),purpose:'Associate this Hedera account with the ENS name. No spending, runtime rotation or lending permission is granted.'};
  }
}
