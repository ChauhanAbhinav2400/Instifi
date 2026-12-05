import 'dotenv/config';
import { ensClient, ensConfig, deploymentDiagnostic } from '../../packages/ens/src/client.ts';
const config=ensConfig(process.env);
try {
  const report=await deploymentDiagnostic(ensClient(config.rpcUrl));
  console.log(JSON.stringify(report,null,2));
  if(!report.ok)process.exitCode=1;
} catch { console.error('ENS deployment diagnosis failed: Sepolia RPC unavailable or deployment mismatch. No live verification claimed.');process.exitCode=1; }
