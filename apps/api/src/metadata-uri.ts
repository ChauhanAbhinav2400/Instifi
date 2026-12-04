import { AppError } from "./errors.ts";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname);
}

/**
 * The registration document is fetched by an agent, so a public deployment must
 * publish it over HTTPS. A loopback host is fine when the deployment itself is
 * loopback (the local demo) or when the chain is a test chain, because then the
 * only reader is the same machine.
 */
export function assertMetadataUriSafe(
  uri: string,
  options: { apiBase: string; network: string; isTest: boolean },
): void {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new AppError("metadata_uri_invalid", "metadataURI is not a valid absolute URL.");
  }

  const loopback = isLoopbackHost(parsed.hostname);
  const testChain = options.network !== "hedera-testnet" || options.isTest;
  let deploymentIsLoopback = false;
  try {
    deploymentIsLoopback = isLoopbackHost(new URL(options.apiBase).hostname);
  } catch {
    deploymentIsLoopback = false;
  }

  if (parsed.protocol !== "https:" && !(loopback && (testChain || deploymentIsLoopback))) {
    throw new AppError(
      "metadata_uri_invalid",
      "metadataURI must be HTTPS unless it is a loopback host on a local deployment.",
    );
  }
}