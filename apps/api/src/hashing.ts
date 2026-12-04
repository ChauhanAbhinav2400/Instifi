import { encodeAbiParameters, keccak256 } from "viem";
import { canonicalJson } from "../../../packages/protocol/src/index.ts";

/**
 * keccak256 over the UTF-8 bytes of canonical JSON. `viem` expects a hex string,
 * so encode explicitly instead of relying on implicit coercion.
 */
export const hashCanonicalJson = (value: unknown): `0x${string}` =>
  keccak256(utf8ToHex(canonicalJson(value)));

export const hashJson = hashCanonicalJson;

export const hashText = (text: string): `0x${string}` => keccak256(utf8ToHex(text));

export const hashBytes = (hex: `0x${string}`): `0x${string}` => keccak256(hex);

export function utf8ToHex(text: string): `0x${string}` {
  const bytes = new TextEncoder().encode(text);
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `0x${hex}`;
}

export const byteLength = (value: unknown): number =>
  Buffer.byteLength(canonicalJson(value), "utf8");

export function encodeDigest(input: {
  operator: `0x${string}`;
  runtime: `0x${string}`;
  agentId: bigint;
  vault: `0x${string}`;
  metadataURIHash: `0x${string}`;
  nonce: bigint;
  deadline: bigint;
}): `0x${string}` {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "address" },
        { type: "address" },
        { type: "uint64" },
        { type: "address" },
        { type: "bytes32" },
        { type: "uint256" },
        { type: "uint64" },
      ],
      [
        input.operator,
        input.runtime,
        input.agentId,
        input.vault,
        input.metadataURIHash,
        input.nonce,
        input.deadline,
      ],
    ),
  );
}