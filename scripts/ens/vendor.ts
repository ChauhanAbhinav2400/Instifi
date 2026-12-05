/** Regenerate from the official contracts-v2 checkout pinned below. No network or secrets. */
import fs from 'node:fs';
import path from 'node:path';
import { keccak256, type Hex } from 'viem';
const revision = '5026725d2a927f84de3a3a34b5bfe6cb92ae7cbb';
const root = process.argv[2];
if (!root) throw new Error('Usage: tsx scripts/ens/vendor.ts <contracts-v2 checkout>');
const selections: Record<string, string[]> = {
  VerifiableFactory: ['deployProxy', 'predictProxyAddress', 'verifyContract'],
  UserRegistryImpl: ['initialize','register','findOwner','findExpiry','findTokenId','getSubregistry','getResolver','getParent','setParent','setSubregistry','setResolver','unregister','hasRoles','roles','grantRootRoles','revokeRootRoles','getResource'],
  PermissionedResolverImpl: ['initialize','setText','setData','setAddress','resolve','multicall','grantSetterRoles','revokeRoles','hasRoles','roles','getRecordId','decodeSetter'],
  UniversalResolverV2: ['findResolver','resolve'],
  ETHRegistry: ['findOwner','findExpiry','findTokenId','getSubregistry','getResolver','setSubregistry','hasRoles'],
  RootRegistry: ['getSubregistry','getResolver'],
};
const dir = path.resolve('packages/ens/src');
fs.mkdirSync(dir, { recursive: true });
let source = `// Generated from ensdomains/contracts-v2 @ ${revision}. MIT.\n// Regenerate: pnpm exec tsx scripts/ens/vendor.ts <pinned checkout>\n`;
const manifest: Record<string, unknown> = { chainId:11155111, revision, source:`https://github.com/ensdomains/contracts-v2/tree/${revision}/contracts/deployments/sepolia`, universalResolver:'0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe', contracts:{} };
for (const [name, methods] of Object.entries(selections)) {
  const artifact = JSON.parse(fs.readFileSync(path.join(root,'contracts/deployments/sepolia',`${name}.json`),'utf8'));
  const abi = artifact.abi.filter((x: { type:string; name?:string }) => x.type === 'function' && methods.includes(x.name!));
  source += `export const ${name}Abi = ${JSON.stringify(abi,null,2)} as const;\n`;
  const immutableRanges = Object.values(artifact.immutableReferences ?? {}).flat() as {start:number;length:number}[];
  let masked = artifact.deployedBytecode.slice(2);
  for (const range of immutableRanges) masked = masked.slice(0,range.start*2)+'0'.repeat(range.length*2)+masked.slice((range.start+range.length)*2);
  (manifest.contracts as Record<string,unknown>)[name] = { address:artifact.address, codeHash:keccak256(artifact.deployedBytecode as Hex), normalizedCodeHash:keccak256(`0x${masked}`),codeLength:masked.length/2,immutableRanges };
}
fs.writeFileSync(path.join(dir,'abis.ts'),source);
fs.writeFileSync('deployments/ens-sepolia.json',JSON.stringify(manifest,null,2)+'\n');
