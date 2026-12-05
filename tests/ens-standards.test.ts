import test from 'node:test';
import assert from 'node:assert/strict';
import { hashTypedData, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { accountConsent, childName, decodeAccounts, decodeConsentProof, encodeAccounts, encodeConsentProof, interoperableAddress, parsePaymentPreferences, registrationKey } from '../packages/ens/src/standards.ts';
import { runtimePermissions } from '../packages/ens/src/plans.ts';
const account=privateKeyToAccount(`0x${'01'.repeat(32)}`);
test('ERC-7930 matches official ENSIP-25 vector with chain context',()=>{
  const address='0x8004A169FB4a3325136EB29fA0ceB6D2e539a432' as Address;
  assert.equal(interoperableAddress(1,address),'0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432');
  assert.equal(registrationKey(address,'167',1),'agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][167]');
  assert.match(interoperableAddress(296,address),/^0x0001000002012814/);
});
test('payment preference stream rejects malformed suffix rather than accepting partial preferences',()=>{
  const token=interoperableAddress(296,account.address);
  const native=interoperableAddress(1);
  assert.equal(parsePaymentPreferences(`${token}${native.slice(2)}` as Hex).length,2);
  assert.throws(()=>parsePaymentPreferences(`${token}00` as Hex));
  assert.throws(()=>parsePaymentPreferences('0x0001000002012814'));
});
test('ENSIP-28 uses consecutive address words, with no ABI array offset or count',()=>{
  const encoded=encodeAccounts([account.address,account.address]);
  assert.equal(encoded.length,130);
  assert.deepEqual(decodeAccounts(encoded),[account.address,account.address]);
  assert.throws(()=>decodeAccounts('0x12'));
  assert.throws(()=>decodeAccounts(`0x01${'00'.repeat(31)}`));
});
test('ENSIP-28 signatures bind name, Hedera account chain and expiration',async()=>{
  const consent=accountConsent('alpha.example.eth',account.address,2_000_000_000);
  const signature=await account.signTypedData(consent);
  assert.equal(await recoverTypedDataAddress({...consent,signature}),account.address);
  assert.notEqual(hashTypedData(consent),hashTypedData(accountConsent('beta.example.eth',account.address,2_000_000_000)));
  assert.notEqual(hashTypedData(consent),hashTypedData(accountConsent('alpha.example.eth',account.address,2_000_000_000,1)));
  assert.deepEqual(decodeConsentProof(encodeConsentProof(2_000_000_000,signature)),{expiresAt:2_000_000_000,signature});
});
test('name creation normalizes labels and rejects namespace escape',()=>{
  assert.equal(childName('ALPHA','example.eth'),'alpha.example.eth');
  assert.throws(()=>childName('alpha.evil','example.eth'));
});
test('runtime cannot receive registry attestation or account data permissions',()=>{
  assert.throws(()=>runtimePermissions('alpha.example.eth',account.address,account.address,true,['instifi.agent']));
  assert.throws(()=>runtimePermissions('alpha.example.eth',account.address,account.address,true,['accounts[296]']));
  assert.equal(runtimePermissions('alpha.example.eth',account.address,account.address,true).chainId,11155111);
});
