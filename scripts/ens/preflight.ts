import 'dotenv/config';
import pg from 'pg';
import { zeroAddress } from 'viem';
import { ensClient, ensConfig, nameLocation } from '../../packages/ens/src/client.ts';
import { UserRegistryImplAbi } from '../../packages/ens/src/abis.ts';
import { namespacePlan } from '../../packages/ens/src/namespace.ts';
import { sameAddress } from '../../packages/ens/src/standards.ts';
import { checkSchema } from '../../apps/api/src/db/migrate.ts';

// Read-only deployment checks. Never print credentials, RPC URLs or database errors.
const results: {check:string;status:'PASS'|'BLOCKED'|'FAIL';detail:string}[]=[];
try {
  const config=ensConfig(process.env),client=ensClient(config.rpcUrl);
  if(await client.getChainId()!==11155111)throw new Error('Wrong network');
  if(!config.parent)results.push({check:'ENS parent',status:'BLOCKED',detail:'Set ENS_PARENT_NAME to a registered name you own.'});
  else {
    const parent=await nameLocation(client,config.parent);
    if(sameAddress(parent.owner,zeroAddress)||Number(parent.expiry)<=Math.floor(Date.now()/1000)) {
      results.push({check:'ENS parent',status:'BLOCKED',detail:`${config.parent} has no unexpired owner in the configured ENSv2 registry. Register or migrate it using the official Sepolia ENS app.`});
    } else {
      results.push({check:'ENS parent',status:'PASS',detail:`${config.parent}: owner ${parent.owner}; expiry ${new Date(Number(parent.expiry)*1000).toISOString()}. Confirm this is your wallet.`});
      const linked=await client.readContract({address:parent.registry,abi:UserRegistryImplAbi,functionName:'getSubregistry',args:[parent.label]});
      if(!config.namespaceRegistry)results.push({check:'Namespace configuration',status:'BLOCKED',detail:'ENS_NAMESPACE_REGISTRY is empty. Complete namespace setup; do not paste the shared ENS registry address.'});
      else results.push({check:'Namespace link',status:sameAddress(linked,config.namespaceRegistry)?'PASS':'FAIL',detail:sameAddress(linked,config.namespaceRegistry)?'Parent points to the configured registry.':'Parent does not point to the configured registry.'});
      try {
        const plan=await namespacePlan(client,config.parent,parent.owner,parent.owner);
        results.push({check:'Namespace setup plan',status:'PASS',detail:`Owner wallet can prepare registry ${plan.registry}; ${plan.plans.length} transaction(s) in the current plan. This is a prediction, not a deployment.`});
      }catch{results.push({check:'Namespace setup plan',status:'BLOCKED',detail:'Parent permissions or an existing different subregistry prevent this setup. Inspect the parent in the ENS app.'});}
    }
  }
  results.push({check:'ENS enabled',status:config.enabled?'PASS':'BLOCKED',detail:config.enabled?'ENS_ENABLED is enabled.':'ENS_ENABLED is disabled. Enable only after database and namespace setup.'});
}catch{results.push({check:'ENS configuration/RPC',status:'FAIL',detail:'Check ENS configuration and Sepolia RPC connectivity. No secrets are printed.'});}

if(!process.env.DATABASE_URL)results.push({check:'Database',status:'BLOCKED',detail:'DATABASE_URL is missing.'});
else {
  const db=new pg.Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:8000,statement_timeout:8000,application_name:'instifi-ens-readonly-preflight'});
  try {
    await db.connect();
    await db.query('BEGIN READ ONLY');
    const schema=await checkSchema(db);
    results.push({check:'Database schema',status:'PASS',detail:`${schema.migrations} migrations applied; ${schema.tables} tables; ${schema.floatColumns} floating-point columns.`});
  }catch(error){
    const message=error instanceof Error?error.message:'';
    const pending=message.startsWith('pending migrations:')?message:null;
    const code=typeof error==='object'&&error!==null&&'code' in error?String(error.code):'';
    const safeCode=['ECONNREFUSED','ETIMEDOUT','ENOTFOUND','EACCES','EPERM','28P01','3D000','42P01'].includes(code)?` (${code})`:'';
    results.push({check:'Database schema',status:'BLOCKED',detail:pending??`Database is unavailable or schema validation failed${safeCode}. Check local DATABASE_URL and run db:check; credentials are hidden.`});
  }finally{await db.query('ROLLBACK').catch(()=>{});await db.end().catch(()=>{});}
}
console.log(JSON.stringify({checkedAt:new Date().toISOString(),results},null,2));
process.exitCode=results.some(x=>x.status==='FAIL')?1:results.some(x=>x.status==='BLOCKED')?2:0;
