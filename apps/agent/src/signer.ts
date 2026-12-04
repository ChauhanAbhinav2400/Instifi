import { getAddress, recoverMessageAddress } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { Address, Hex } from "./types.ts";
import { readKeyFile, type SignerSource } from "./config.ts";
export interface Signer {
  /** The viem account used for local transaction signing. */
  account(): PrivateKeyAccount;
  address(): Promise<Address>;
  /** EIP-191 personal sign over a raw 32-byte digest. Consent only. */
  signDigest(digest: Hex): Promise<Hex>;
  /** EIP-191 personal sign over a UTF-8 string. Decisions only. */
  signMessage(text: string): Promise<Hex>;
}
export class SignerError extends Error {
  readonly code: "SIGNATURE" | "WRONG_SIGNER";
  constructor(code: SignerError["code"], message: string) {
    super(message);
    this.name = "SignerError";
    this.code = code;
  }
}
export function createSigner(source: SignerSource): Signer {
  const key = source.provider === "env" ? source.privateKey : readKeyFile(source.path);
  let account: PrivateKeyAccount;
  try {
    account = privateKeyToAccount(key);
  } catch {
    // Never echo key material or the underlying decoder error.
    throw new SignerError("SIGNATURE", "runtime key could not be loaded");
  }
  return {
    account: () => account,
    async address() {
      return getAddress(account.address).toLowerCase() as Address;
    },
    async signDigest(digest: Hex) {
      requireBytes32(digest);
      return account.signMessage({ message: { raw: digest } });
    },
    signMessage: (text: string) => account.signMessage({ message: text }),
  };
}
export function requireBytes32(value: Hex): void {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new SignerError("SIGNATURE", "digest must be a 32-byte hex string");
  }
}
async function recover(
  message: Parameters<typeof recoverMessageAddress>[0]["message"],
  signature: Hex,
  expected: Address,
  label: string,
): Promise<Address> {
  let recovered: Address;
  try {
    recovered = await recoverMessageAddress({ message, signature });
  } catch {
    throw new SignerError("SIGNATURE", `${label} signature could not be decoded`);
  }
  if (recovered.toLowerCase() !== expected.toLowerCase()) {
    throw new SignerError("WRONG_SIGNER", `${label} signature recovers to another address`);
  }
  return recovered;
}
export function verifyDigestSignature(input: { digest: Hex; signature: Hex; expected: Address }): Promise<Address> {
  requireBytes32(input.digest);
  return recover({ raw: input.digest }, input.signature, input.expected, "consent");
}
export function verifyMessageSignature(input: { text: string; signature: Hex; expected: Address }): Promise<Address> {
  return recover(input.text, input.signature, input.expected, "message");
}
