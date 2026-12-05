// Use the pure codec entrypoint; the package root also initializes remote chain-name discovery.
import { encodeAddress, decodeAddress } from '@wonderland/interop-addresses/dist/src/address/index.js';
import { concatHex, decodeAbiParameters, encodeAbiParameters, getAddress, hashTypedData, hexToBytes, isAddress, keccak256, namehash, parseAbi, stringToHex, type Address, type Hex, type PublicClient } from 'viem';
import { normalize, packetToBytes } from 'viem/ens';

export const ENS_CHAIN_ID = 11155111;
export const HEDERA_CHAIN_ID = 296;
export const IDENTITY_STATES = ['NOT_CONFIGURED','PENDING','UNVERIFIED','VERIFIED','STALE','MISMATCH','REVOKED','RESOLUTION_ERROR'] as const;
export type IdentityState = typeof IDENTITY_STATES[number];
export const RUNTIME_TEXT_KEYS = ['agent-context','agent-endpoint[web]','agent-endpoint[mcp]'] as const;
export const TEXT_ROLE = 1n << 4n;
export const DATA_ROLE = 1n << 24n;
export const ADDRESS_ROLE = 1n;
export const withAdmin = (roles: bigint) => roles | (roles << 128n);
// Deliberately omit link, upgrade and contract naming powers.
export const OPERATOR_RESOLVER_ROLES = withAdmin(TEXT_ROLE | DATA_ROLE | ADDRESS_ROLE);
export const SUBNAME_ROLES = withAdmin((1n << 12n) | (1n << 16n) | (1n << 20n) | (1n << 24n)) | (1n << 156n);
export const keyResource = (key: string) => BigInt(keccak256(stringToHex(key)));
export const sameAddress = (a: unknown, b: unknown) => typeof a === 'string' && typeof b === 'string' && isAddress(a) && isAddress(b) && a.toLowerCase() === b.toLowerCase();

export function ensName(input: string): string {
  const name = normalize(input.trim());
  if (!name || !name.includes('.') || name.length > 255) throw new Error('Enter a complete ENS name.');
  packetToBytes(name); // enforce DNS wire limits as well as ENSIP-15
  return name;
}
export const dnsName = (name: string): Hex => `0x${Array.from(packetToBytes(ensName(name)), x => x.toString(16).padStart(2,'0')).join('')}`;
export function childName(label: string, parent: string): string {
  const normalized = normalize(label.trim());
  if (!normalized || normalized.includes('.')) throw new Error('Use one subname label.');
  return ensName(`${normalized}.${ensName(parent)}`);
}
export function interoperableAddress(chainId: number | bigint, address?: Address): Hex {
  if (BigInt(chainId) <= 0n) throw new Error('A positive chain ID is required.');
  return encodeAddress({version:1,chainType:'eip155',chainReference:String(chainId),...(address ? {address:getAddress(address)} : {})}, {format:'hex'}).toLowerCase() as Hex;
}
export function registrationKey(registry: Address, agentId: string, chainId = HEDERA_CHAIN_ID): string {
  if (!/^[1-9][0-9]*$/.test(agentId)) throw new Error('Invalid permanent agent ID.');
  return `agent-registration[${interoperableAddress(chainId,registry)}][${agentId}]`;
}
export const paymentPreference = (chainId: number, token: Address): Hex => interoperableAddress(chainId,token);
/** Split the length-prefixed ERC-7930 stream, then delegate namespace decoding to the library. */
export function parsePaymentPreferences(value: Hex) {
  const bytes = hexToBytes(value);
  if (bytes.length > 8192) throw new Error('Payment preference record too large.');
  const entries: ReturnType<typeof decodeAddress>[] = [];
  for (let offset = 0; offset < bytes.length;) {
    const start = offset;
    if (offset + 6 > bytes.length || bytes[offset] !== 0 || bytes[offset+1] !== 1) throw new Error('Malformed ERC-7930 version or header.');
    const refLength = bytes[offset+4];
    const addressLengthOffset = offset + 5 + refLength;
    if (addressLengthOffset >= bytes.length) throw new Error('Truncated chain reference.');
    const addressLength = bytes[addressLengthOffset];
    offset = addressLengthOffset + 1 + addressLength;
    if (offset > bytes.length || (!refLength && !addressLength)) throw new Error('Truncated or empty interoperable address.');
    entries.push(decodeAddress(bytes.slice(start,offset)));
  }
  return entries;
}

export const ACCOUNT_CONSENT_TYPES = { Consent:[{name:'node',type:'bytes32'},{name:'accountChainId',type:'uint256'},{name:'account',type:'address'},{name:'expiresAt',type:'uint256'}] } as const;
export function accountConsent(name: string, account: Address, expiresAt: number, accountChainId = HEDERA_CHAIN_ID) {
  return {
    domain:{name:'ENS Name Owned Accounts',version:'1',chainId:ENS_CHAIN_ID},
    types:ACCOUNT_CONSENT_TYPES,primaryType:'Consent' as const,
    message:{node:namehash(ensName(name)),accountChainId:BigInt(accountChainId),account:getAddress(account),expiresAt:BigInt(expiresAt)},
  };
}
export const accountsKey = (chainId = HEDERA_CHAIN_ID) => `accounts[${chainId}]`;
export const proofKey = (account: Address, chainId = HEDERA_CHAIN_ID) => `${accountsKey(chainId)}[${account.toLowerCase()}]`;
export const encodeAccounts = (accounts: Address[]): Hex => concatHex(accounts.map(account => encodeAbiParameters([{type:'address'}],[account])));
export function decodeAccounts(value: Hex): Address[] {
  if ((value.length-2) % 64 || value.length > 2+64*64) throw new Error('Malformed ENSIP-28 account list.');
  const accounts: Address[] = [];
  for (let i=2; i<value.length; i+=64) {
    if (value.slice(i,i+24) !== '0'.repeat(24)) throw new Error('Noncanonical account word.');
    accounts.push(getAddress(`0x${value.slice(i+24,i+64)}`));
  }
  return accounts;
}
export const encodeConsentProof = (expiresAt: number, signature: Hex) => encodeAbiParameters([{type:'uint256'},{type:'bytes'}],[BigInt(expiresAt),signature]);
export function decodeConsentProof(value: Hex) {
  const [expiry,signature] = decodeAbiParameters([{type:'uint256'},{type:'bytes'}],value);
  const expiresAt = Number(expiry);
  if (!Number.isSafeInteger(expiresAt) || encodeConsentProof(expiresAt,signature).toLowerCase() !== value.toLowerCase()) throw new Error('Noncanonical consent proof.');
  return {expiresAt,signature};
}
export async function verifyAccountConsent(client: PublicClient, name: string, account: Address, proof: Hex, now: number): Promise<boolean> {
  try {
    if (await client.getChainId() !== HEDERA_CHAIN_ID) return false;
    const {expiresAt,signature} = decodeConsentProof(proof);
    if (expiresAt <= now || expiresAt > now + 2*365*86400) return false;
    const typed = accountConsent(name,account,expiresAt);
    const code = await client.getCode({address:account});
    if (code && code !== '0x') {
      return await client.readContract({address:account,abi:parseAbi(['function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)']),functionName:'isValidSignature',args:[hashTypedData(typed),signature]}) === '0x1626ba7e';
    }
    return await client.verifyTypedData({address:account,...typed,signature});
  } catch { return false; }
}

export interface PlannedTransaction { chainId: number; to: Address; data: Hex; label: string; value?: string }
export interface IdentityEvidence {
  configured: boolean; status: IdentityState; ensName: string | null; reason: string | null;
  agentId: string; registry: string; executionChainId: number; ensChainId: number;
  resolver?: Address; owner?: Address; operator?: Address; runtime?: Address;
  checkedAt: number; expiresAt: number; ensBlock?: string; hederaBlock?: string;
  checks: Record<string, boolean>; records: Record<string,string>;
  accounts: {account: Address; role: 'operator'|'runtime'; valid: boolean; expiresAt?: number}[];
  paymentPreferences: ReturnType<typeof parsePaymentPreferences>;
  permissions: {runtime: Address; key: string; granted: boolean}[];
}
