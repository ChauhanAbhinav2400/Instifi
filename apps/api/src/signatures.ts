import { verifyMessage } from "viem";
import type { Address, Hex } from "./types.ts";

export function inviteMessage(input: {
  chainId: number;
  operator: Address;
  runtime: Address;
  vault: Address;
  metadataHash: Hex;
  policyHash: Hex;
  deadline: number;
}): string {
  return [
    "InstiFi API v1",
    "action: onboarding.invite",
    `chainId: ${input.chainId}`,
    `operator: ${input.operator}`,
    `runtime: ${input.runtime}`,
    `vault: ${input.vault}`,
    `metadataHash: ${input.metadataHash}`,
    `policyHash: ${input.policyHash}`,
    `deadline: ${input.deadline}`,
  ].join("\n");
}

export function joinMessage(input: {
  chainId: number;
  id: string;
  runtime: Address;
  deadline: number;
}): string {
  return [
    "InstiFi API v1",
    "action: onboarding.join",
    `chainId: ${input.chainId}`,
    `id: ${input.id}`,
    `runtime: ${input.runtime}`,
    `deadline: ${input.deadline}`,
  ].join("\n");
}

export function cancelMessage(input: {
  chainId: number;
  id: string;
  operator: Address;
  deadline: number;
}): string {
  return [
    "InstiFi API v1",
    "action: onboarding.cancel",
    `chainId: ${input.chainId}`,
    `id: ${input.id}`,
    `operator: ${input.operator}`,
    `deadline: ${input.deadline}`,
  ].join("\n");
}

export const sameAddress = (left: string, right: string): boolean =>
  left.toLowerCase() === right.toLowerCase();

export async function recoversTo(
  message: string | { raw: Hex },
  signature: Hex,
  expected: Address,
): Promise<boolean> {
  try {
    return await verifyMessage({
      address: expected,
      message: typeof message === "string" ? message : { raw: message.raw },
      signature,
    });
  } catch {
    return false;
  }
}