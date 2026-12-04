import { getAddress, recoverMessageAddress } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { Address, Hex } from "./types.ts";
import { readKeyFile } from "./config.ts";
import type { SignerSource } from "./config.ts";

export interface Signer {
  /** The viem account used for local transaction signing. */
  account(): PrivateKeyAccount;
  address(): Promise<Address>;
  /** EIP-191 personal sign over raw 32-byte digest. Consent only. */
  signDigest(digest: Hex): Promise<Hex>;
  /** EIP-191 personal sign over a UTF-8 string. Decisions only. */
  signMessage(text: string): Promise<Hex>;
}

export class SignerError extends Error {
  readonly code: "SIGNATURE" | "WRONG_SIGNER";
  constructor(code: "SIGNATURE" | "WRONG_SIGNER", message: string) {
    super(message);
    this.name = "SignerError";
    this.code = code;
  }
}

export function createSigner(source: SignerSource): Signer {
  let key: Hex;
  if (source.provider === "env") {
    key = source.privateKey;
  } else {
    key = readKeyFile(source.path);
  }

  let account: ReturnType<typeof privateKeyToAccount>;
  try {
    account = privateKeyToAccount(key);
  } catch {
    // Never echo key material or the underlying decoder error.
    throw new SignerError("SIGNATURE", "runtime key could not be loaded");
  }

  return {
    account() {
      return account;
    },
    async address() {
      return getAddress(account.address).toLowerCase() as Address;
    },
    async signDigest(digest: Hex) {
      requireBytes32(digest);
      return account.signMessage({ message: { raw: digest } });
    },
    async signMessage(text: string) {
      return account.signMessage({ message: text });
    },
  };
}

export function createSignerFromKey(key: Hex): Signer {
  return createSigner({ provider: "env", privateKey: key });
}

export function requireBytes32(value: Hex): void {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new SignerError("SIGNATURE", "digest must be a 32-byte hex string");
  }
}

export async function verifyDigestSignature(input: {
  digest: Hex;
  signature: Hex;
  expected: Address;
}): Promise<Address> {
  requireBytes32(input.digest);
  let recovered: Address;
  try {
    recovered = await recoverMessageAddress({
      message: { raw: input.digest },
      signature: input.signature,
    });
  } catch {
    throw new SignerError("SIGNATURE", "consent signature could not be decoded");
  }
  if (recovered.toLowerCase() !== input.expected.toLowerCase()) {
    throw new SignerError("WRONG_SIGNER", "consent signature recovers to another address");
  }
  return recovered;
}

export async function verifyMessageSignature(input: {
  text: string;
  signature: Hex;
  expected: Address;
}): Promise<Address> {
  let recovered: Address;
  try {
    recovered = await recoverMessageAddress({
      message: input.text,
      signature: input.signature,
    });
  } catch {
    throw new SignerError("SIGNATURE", "message signature could not be decoded");
  }
  if (recovered.toLowerCase() !== input.expected.toLowerCase()) {
    throw new SignerError("WRONG_SIGNER", "message signature recovers to another address");
  }
  return recovered;
}

export async function assertSignerMatches(signer: Signer, expected: Address): Promise<Address> {
  const address = await signer.address();
  if (address.toLowerCase() !== expected.toLowerCase()) {
    throw new SignerError("WRONG_SIGNER", "runtime key does not match the invited address");
  }
  return address;
}