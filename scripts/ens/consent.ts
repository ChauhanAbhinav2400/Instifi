import 'dotenv/config';
import fs from 'node:fs';
import { privateKeyToAccount } from 'viem/accounts';
import { accountConsent, ensName } from '../../packages/ens/src/standards.ts';
import type { Hex } from 'viem';
const name=ensName(process.argv[2] || '');
const expiresAt=Number(process.argv[3] || Math.floor(Date.now()/1000)+604800);
if(!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now()/1000||expiresAt>Date.now()/1000+30*86400)throw new Error('Choose an expiration within thirty days.');
const keyPath=process.env.RUNTIME_KEY_FILE;
if(!keyPath)throw new Error('Set RUNTIME_KEY_FILE to a private local key file. Never paste keys into chat or pass them as command arguments.');
const stat=fs.lstatSync(keyPath);
if(!stat.isFile()||stat.isSymbolicLink())throw new Error('Runtime key must be a regular file.');
if(process.platform!=='win32'&&(stat.mode&0o777)!==0o600)throw new Error('Runtime key permissions must be 0600.');
let account;
try{account=privateKeyToAccount(fs.readFileSync(keyPath,'utf8').trim() as Hex);}catch{throw new Error('Could not load runtime key.');}
const signature=await account.signTypedData(accountConsent(name,account.address,expiresAt));
console.log(JSON.stringify({account:account.address,expiresAt,signature},null,2));
