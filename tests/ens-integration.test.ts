import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeFunctionData, encodeFunctionResult, verifyMessage, verifyTypedData, zeroAddress, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { buildApi } from '../apps/api/src/server.ts';
import { testConfig, FakeChain, seededStore, agentRecord, ADDR, HASH, CLOCK, OPERATOR_KEY, RUNTIME_KEY } from './api-support.ts';
import { hashCanonicalJson } from '../apps/api/src/hashing.ts';
import { EnsService } from '../apps/api/src/ens/service.ts';
import { ensAddresses, profileAbi } from '../packages/ens/src/client.ts';
import { accountConsent, encodeAccounts, encodeConsentProof, proofKey, registrationKey } from '../packages/ens/src/standards.ts';
const operator=privateKeyToAccount(OPERATOR_KEY),runtime=privateKeyToAccount(RUNTIME_KEY);
const name='alpha.project.eth', resolver=ADDR(500),registry=ADDR(3),id='a'.repeat(64);
async function fixture(){
  let now=CLOCK;let owner:Address=operator.address;let fail=false;let reads=0;
  const chain=new FakeChain(()=>now);chain.chainId=async()=>296;
  const config=testConfig({chainId:296,ensEnabled:true,contracts:{LenderAgentRegistry:registry,MetadataRegistry:ADDR(8)}});
  const store=seededStore({agents:[agentRecord({chainId:296,operator:operator.address,runtime:runtime.address})]});
  const api=await buildApi({config,chain,store,now:()=>now,env:{NODE_ENV:'test',ENS_ENABLED:'1',ENS_PARENT_NAME:'project.eth',ENS_NAMESPACE_REGISTRY:ADDR(600)},hcsWorkers:false,chainSync:false,eventIndexer:false});
  const service=api.ctx.ens!;
  const profile={name:'Alpha',description:'Lender',services:[],ensName:name};
  const uri=`${config.apiBase}/api/ens/metadata/${id}.json`;
  chain.agents.set('7',{agentId:'7',operator:operator.address,runtime:runtime.address,vault:ADDR(12),status:1,metadataURI:uri,registeredAt:now-100,updatedAt:now});
  chain.metadata.set('7',{metadataHash:hashCanonicalJson(profile),policyHash:HASH(2)});
  await service.repository.putDocument({id,agentId:'7',name,operator:operator.address,authorization:{},document:{ensName:name,instifi:{chainId:296,registry,agentId:'7',operator:operator.address,runtime:runtime.address,metadataHashInput:profile,policyHash:HASH(2)}}});
  const records:Record<string,string>={
    [registrationKey(registry,'7')]:'1','instifi.agent':JSON.stringify({chainId:296,registry,agentId:'7'}),'agent-context':'A lender','agent-endpoint[web]':'https://example.test/agents/7','agent-endpoint[mcp]':`${config.apiBase}/mcp`,
    'accounts[296]':encodeAccounts([operator.address,runtime.address]),'payment-preference':'0x00010000020128140000000000000000000000000000000000b2e15a',
  };
  for(const account of [operator,runtime])records[proofKey(account.address)]=encodeConsentProof(now+600,await account.signTypedData(accountConsent(name,account.address,now+600)));
  const grants=new Map<string,boolean>();
  Object.assign(service.client,{
    getChainId:async()=>11155111,getBlockNumber:async()=>1000n,getCode:async()=> '0x1234',
    readContract:async(args:{functionName:string;args:unknown[]})=>{
      reads++;if(fail)throw new Error('RPC offline');
      switch(args.functionName){
        case 'getSubregistry':return ADDR(600);
        case 'findOwner':return owner;
        case 'getResolver':return resolver;
        case 'findTokenId':return 20n;
        case 'findExpiry':return BigInt(now+86400*365);
        case 'verifyContract':return ensAddresses.resolverImpl;
        case 'getRecordCount':return 1n;
        case 'hasRoles':return (args.args[2] as string).toLowerCase()===operator.address.toLowerCase()||grants.get(String(args.args[2]).toLowerCase())||false;
        case 'roles':return 0n;
        case 'predictProxyAddress':return ADDR(700);
        case 'resolve':{
          const decoded=decodeFunctionData({abi:profileAbi,data:args.args[1] as Hex});
          const key=decoded.args[1];const value=records[key]??(decoded.functionName==='data'?'0x':'');
          return [encodeFunctionResult({abi:profileAbi,functionName:decoded.functionName,result:value as Hex}),resolver];
        }
        default:throw new Error(`Unsupported fixture call ${args.functionName}`);
      }
    },
  });
  Object.assign(service.hedera,{getChainId:async()=>296,getCode:async()=> '0x',verifyMessage,verifyTypedData});
  return {api,service,chain,records,grants,profile,advance:(n:number)=>{now+=n;},owner:(v:Address)=>{owner=v;},fail:()=>{fail=true;},reads:()=>reads};
}
test('bidirectional ENS identity verification records independent consent and payment checks',async()=>{
  const f=await fixture();try{
    const result=await f.service.verifier.discover(name);
    assert.equal(result.status,'VERIFIED');assert.equal(result.accounts.length,2);assert.ok(result.accounts.every(x=>x.valid));assert.equal(result.paymentPreferences.length,1);
    const history=await f.service.repository.history('7');assert.equal(history.length,1);
    const before=f.reads();await f.service.verifier.verify('7');assert.equal(f.reads(),before,'fresh ENS evidence is cached');
    f.records[registrationKey(registry,'7')]='';f.advance(61);
    assert.equal((await f.service.verifier.verify('7')).status,'REVOKED');
  }finally{await f.api.close();}
});
test('ownership mismatch, runtime rotation and RPC failure never reuse a verified badge',async()=>{
  const f=await fixture();try{
    assert.equal((await f.service.verifier.verify('7')).status,'VERIFIED');
    f.owner(ADDR(99));assert.equal((await f.service.verifier.verify('7',undefined,true)).status,'MISMATCH');
    f.owner(operator.address);f.chain.agents.get('7')!.runtime=ADDR(98);
    assert.equal((await f.service.verifier.verify('7')).status,'STALE');
    f.chain.agents.get('7')!.runtime=runtime.address;f.fail();
    assert.equal((await f.service.verifier.verify('7',undefined,true)).status,'RESOLUTION_ERROR');
  }finally{await f.api.close();}
});
test('expired consent stays separate from ENSIP-25 verification',async()=>{
  const f=await fixture();try{f.advance(601);const identity=await f.service.verifier.verify('7');assert.equal(identity.status,'VERIFIED');assert.ok(identity.accounts.every(x=>!x.valid));}finally{await f.api.close();}
});
test('operator signed versioned attachment preserves policy and rejects runtime impersonation',async()=>{
  const f=await fixture();try{
    const input={agentId:'7',name,mode:'attach' as const,expiresAt:CLOCK+900};
    const prepared=await f.service.prepare(input);
    await assert.rejects(()=>f.service.activate(input,'0x1234'));
    const wrongSignature=await runtime.signMessage({message:prepared.message});
    await assert.rejects(()=>f.service.activate(input,wrongSignature));
    const signature=await operator.signMessage({message:prepared.message});
    const op=await f.service.activate(input,signature);
    assert.equal(op.policyHash,HASH(2));assert.equal(op.plans.at(-1)?.chainId,296);
    assert.equal((await f.service.activate(input,signature)).id,op.id);
    assert.equal((await f.service.repository.document(op.documentId))?.document.ensName,name);
  }finally{await f.api.close();}
});
test('unsigned malformed API mutations and arbitrary metadata URLs are rejected',async()=>{
  const f=await fixture();try{
    const response=await f.api.app.inject({method:'POST',url:'/api/ens/activate',payload:{agentId:'7',name}});assert.equal(response.statusCode,400);
    f.chain.agents.get('7')!.metadataURI='http://169.254.169.254/latest/meta-data';
    assert.equal((await f.service.verifier.verify('7')).status,'UNVERIFIED');
    await assert.rejects(()=>f.service.management({agentId:'7',name,action:'grant',target:ADDR(55)}));
  }finally{await f.api.close();}
});

test('management confirmation checks current records after a successful receipt',async()=>{
  const f=await fixture();try{
    const input={agentId:'7',name,action:'text' as const,key:'agent-context',value:'Updated public context'};
    const plan=await f.service.management(input);
    Object.assign(f.service.client,{
      getTransactionReceipt:async()=>({status:'success',blockNumber:998n,blockHash:HASH(5)}),
      getTransaction:async()=>({to:plan.transaction.to,from:runtime.address,input:plan.transaction.data,value:0n}),
    });
    await assert.rejects(()=>f.service.confirmManagement(input,HASH(6)),/current ENS record differs/);
    f.records['agent-context']=input.value;
    assert.equal((await f.service.confirmManagement(input,HASH(6))).postconditionsVerified,true);
    const invalid=await f.api.app.inject({method:'GET',url:'/api/ens/resolve?name=invalid..eth'});
    assert.equal(invalid.statusCode,400);
  }finally{await f.api.close();}
});

test('invalid optional ENS settings do not stop Hedera API construction',async()=>{
  const f=await fixture();try{
    const disabled=new EnsService(f.api.ctx,{ENS_ENABLED:'1',ENS_NAMESPACE_REGISTRY:'invalid'});
    assert.equal(disabled.publicConfig().enabled,false);
    assert.match(disabled.publicConfig().configurationError!,/ENS is disabled/);
    const walletOnly=new EnsService(f.api.ctx,{ENS_ENABLED:'1',ENS_NAMESPACE_PRIVATE_KEY:'invalid'});
    assert.equal(walletOnly.publicConfig().issuance,'namespace-owner-wallet');
    assert.match(walletOnly.publicConfig().configurationError!,/signer/);
  }finally{await f.api.close();}
});
