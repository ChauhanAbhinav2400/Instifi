import 'dotenv/config';
import fs from 'node:fs';
import { createWalletClient, http, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { ensClient, ensConfig, deploymentDiagnostic, readRecord } from '../../packages/ens/src/client.ts';
import { dataSetter, runtimePermissions, textSetter } from '../../packages/ens/src/plans.ts';
import { ensName, proofKey, type IdentityEvidence } from '../../packages/ens/src/standards.ts';
const results:{check:string;status:'PASS'|'FAIL'|'BLOCKED';detail?:string}[]=[];
const config=ensConfig(process.env),client=ensClient(config.rpcUrl);
const base=(process.env.INSTIFI_API_URL||process.env.PUBLIC_API_BASE_URL||'http://127.0.0.1:4000').replace(/\/$/,'').replace(/\/api$/,'');
async function get<T>(path:string):Promise<T>{const response=await fetch(`${base}${path}`,{signal:AbortSignal.timeout(60_000)});if(!response.ok)throw new Error(`API returned ${response.status}`);return await response.json() as T;}
try{
  const diagnostic=await deploymentDiagnostic(client);results.push({check:'Sepolia deployment bytecode',status:diagnostic.ok?'PASS':'FAIL'});
  if(!process.env.ENS_ACCEPTANCE_TEST_NAME){results.push({check:'Live agent acceptance',status:'BLOCKED',detail:'Set ENS_ACCEPTANCE_TEST_NAME to a registered test-agent name after namespace activation.'});}
  else {
    const name=ensName(process.env.ENS_ACCEPTANCE_TEST_NAME);
    const identity=await get<IdentityEvidence>(`/api/ens/resolve?name=${encodeURIComponent(name)}`);
    results.push({check:'Live ENSIP-25 registry association',status:identity.status==='VERIFIED'?'PASS':'FAIL',detail:identity.reason??undefined});
    results.push({check:'Operator and runtime consent',status:identity.accounts.length===2&&identity.accounts.every(x=>x.valid)?'PASS':'FAIL'});
    results.push({check:'Settlement preference',status:identity.paymentPreferences.length>0&&identity.checks.paymentPreferenceValid?'PASS':'FAIL'});
    if(identity.records['agent-endpoint[mcp]']===`${base}/mcp`){
      const response=await fetch(`${base}/mcp`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_agent_profile',arguments:{agentId:identity.agentId}}}),signal:AbortSignal.timeout(30_000)});
      const json=await response.json();results.push({check:'Discovered shared MCP profile',status:response.ok&&json.result&&!json.result.isError?'PASS':'FAIL'});
      await get(`/api/agents/${identity.agentId}/offers`);results.push({check:'Current offers retrieval',status:'PASS'});
    }else results.push({check:'Shared MCP endpoint',status:'FAIL',detail:'Endpoint does not match configured API; no arbitrary URL was fetched.'});
    if(!process.argv.includes('--write-demo'))results.push({check:'Live EAC grant/update/revoke',status:'BLOCKED',detail:'Use --write-demo with dedicated test identity and local ENS_TEST_OPERATOR_KEY_FILE / RUNTIME_KEY_FILE.'});
    else {
      if(identity.status!=='VERIFIED'||!identity.resolver||!identity.runtime||!identity.operator)throw new Error('A verified test identity is required for EAC demo.');
      const operator=privateKeyToAccount(fs.readFileSync(process.env.ENS_TEST_OPERATOR_KEY_FILE!,'utf8').trim() as Hex);
      const runtime=privateKeyToAccount(fs.readFileSync(process.env.RUNTIME_KEY_FILE!,'utf8').trim() as Hex);
      if(operator.address.toLowerCase()!==identity.operator.toLowerCase()||runtime.address.toLowerCase()!==identity.runtime.toLowerCase())throw new Error('Local test keys do not match current registry accounts.');
      const opWallet=createWalletClient({account:operator,chain:sepolia,transport:http(config.rpcUrl)}),runtimeWallet=createWalletClient({account:runtime,chain:sepolia,transport:http(config.rpcUrl)});
      const resolver=identity.resolver,key='agent-context';
      const before=(await readRecord(client,name,'text',key)).value;
      const originallyGranted=identity.permissions.some(p=>p.runtime.toLowerCase()===runtime.address.toLowerCase()&&p.key===key&&p.granted);
      const transact=async(wallet:typeof opWallet,data:Hex)=>{const gas=await client.estimateGas({account:wallet.account.address,to:resolver,data});const hash=await wallet.sendTransaction({to:resolver,data,gas});console.log(`Sepolia transaction: ${hash}`);const receipt=await client.waitForTransactionReceipt({hash,confirmations:2});if(receipt.status!=='success')throw new Error('Demo transaction reverted.');};
      try{
        await transact(opWallet,runtimePermissions(name,resolver,runtime.address,true,[key]).data);
        const value=`${before}\nENS permission acceptance ${new Date().toISOString()}`;
        await transact(runtimeWallet,textSetter(name,key,value));
        results.push({check:'Runtime delegated update readback',status:(await readRecord(client,name,'text',key)).value===value?'PASS':'FAIL'});
        let denied=false;try{await client.estimateGas({account:runtime.address,to:resolver,data:dataSetter(name,proofKey(operator.address),'0x')});}catch(error){if(!/revert|unauthorized|accesscontrol/i.test(String(error)))throw error;denied=true;}
        results.push({check:'Runtime protected DATA write rejected',status:denied?'PASS':'FAIL'});
        await transact(opWallet,runtimePermissions(name,resolver,runtime.address,false,[key]).data);
        denied=false;try{await client.estimateGas({account:runtime.address,to:resolver,data:textSetter(name,key,value)});}catch(error){if(!/revert|unauthorized|accesscontrol/i.test(String(error)))throw error;denied=true;}
        results.push({check:'Runtime update rejected after revocation',status:denied?'PASS':'FAIL'});
      }finally{
        await transact(opWallet,textSetter(name,key,before));
        await transact(opWallet,runtimePermissions(name,resolver,runtime.address,originallyGranted,[key]).data);
      }
    }
  }
}catch{results.push({check:'Acceptance execution',status:'FAIL',detail:'Check configured API, RPC, test identity and local key files. No credentials are printed.'});}
console.log(JSON.stringify({results},null,2));
process.exitCode=results.some(x=>x.status==='FAIL')?1:results.some(x=>x.status==='BLOCKED')?2:0;
