import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeFunctionData, zeroAddress, type Address, type PublicClient } from 'viem';
import { namespacePlan } from '../packages/ens/src/namespace.ts';
import { ensAddresses, confirmTransaction } from '../packages/ens/src/client.ts';
import { UserRegistryImplAbi, VerifiableFactoryAbi } from '../packages/ens/src/abis.ts';
import { ADDR, HASH } from './api-support.ts';

test('namespace plan grants issuer only registrar authority and refuses replacing an existing namespace',async()=>{
  let linked:Address=zeroAddress;
  const client={getChainId:async()=>11155111,getCode:async()=>undefined,readContract:async(input:{functionName:string;args:unknown[]})=>{
    switch(input.functionName){case 'getSubregistry':return input.args[0]==='eth'?ensAddresses.ethRegistry:linked;case 'findOwner':return ADDR(1);case 'getResolver':return ADDR(2);case 'findTokenId':return 7n;case 'findExpiry':return 2_000_000_000n;case 'hasRoles':return true;case 'predictProxyAddress':return ADDR(3);default:throw new Error('Unexpected call');}
  }} as unknown as PublicClient;
  const plan=await namespacePlan(client,'project.eth',ADDR(1),ADDR(9));assert.equal(plan.plans.length,3);
  const deploy=decodeFunctionData({abi:VerifiableFactoryAbi,data:plan.plans[0].data});assert.equal(deploy.functionName,'deployProxy');
  const initialize=decodeFunctionData({abi:UserRegistryImplAbi,data:deploy.args![2] as `0x${string}`});assert.equal(initialize.functionName,'initialize');
  if(initialize.functionName==='initialize')assert.deepEqual(initialize.args[0][1],{account:ADDR(9),roleBitmap:1n});
  linked=ADDR(55);await assert.rejects(()=>namespacePlan(client,'project.eth',ADDR(1),ADDR(9)),/already has another/);
});
test('receipt confirmation rejects wrong networks, wrong senders, different calldata and unconfirmed blocks',async()=>{
  let chainId=11155111,head=11n;let from=ADDR(1),input='0x1234';
  const client={getChainId:async()=>chainId,getTransactionReceipt:async()=>({status:'success',blockNumber:10n,blockHash:HASH(2)}),getTransaction:async()=>({to:ADDR(3),from,input,value:0n}),getBlockNumber:async()=>head} as unknown as PublicClient;
  const plan={chainId:11155111,to:ADDR(3),data:'0x1234' as const,label:'test'};
  assert.equal((await confirmTransaction(client,HASH(1),plan,ADDR(1))).blockNumber,'10');
  chainId=296;await assert.rejects(()=>confirmTransaction(client,HASH(1),plan,ADDR(1)),/network/);chainId=11155111;
  from=ADDR(2);await assert.rejects(()=>confirmTransaction(client,HASH(1),plan,ADDR(1)),/does not match/);from=ADDR(1);
  input='0xabcd';await assert.rejects(()=>confirmTransaction(client,HASH(1),plan,ADDR(1)),/does not match/);input='0x1234';
  head=10n;await assert.rejects(()=>confirmTransaction(client,HASH(1),plan,ADDR(1)),/confirmation/);
});
