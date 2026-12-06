import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import {
  DEFAULT_ANVIL_MNEMONIC,
  DEFAULT_ANVIL_PORT,
  DEFAULT_ANVIL_RPC_URL,
  fail,
  isMain,
} from "./lib/common.ts";
import { foundryCommand, removeContainer } from "./lib/foundry.ts";

export type AnvilHandle = {
  proc: ChildProcess;
  port: number;
  rpcUrl: string;
  mnemonic: string;
  stop: () => Promise<void>;
};

type StartOptions = {
  port?: number;
  mnemonic?: string;
  accounts?: number;
  balance?: number;
  timeoutMs?: number;
};

function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => server.close(() => resolve(true)));
    server.listen(port, "127.0.0.1");
  });
}

async function chainId(rpcUrl: string): Promise<number | null> {
  try {
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { result?: string };
    return body.result ? Number.parseInt(body.result, 16) : null;
  } catch {
    return null;
  }
}

async function waitForChain(rpcUrl: string, expectedChainId: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await chainId(rpcUrl)) === expectedChainId) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`anvil did not answer on ${rpcUrl} with chain ${expectedChainId}`);
}

function stopProcess(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();

  return new Promise((resolve) => {
    const kill = setTimeout(() => {
      proc.kill("SIGKILL");
      resolve();
    }, 5000);

    proc.once("exit", () => {
      clearTimeout(kill);
      resolve();
    });
    proc.kill("SIGTERM");
  });
}

/**
 * Starts a deterministic Anvil instance on the requested port and resolves once
 * eth_chainId reports 31337. The caller owns the returned handle and must stop it.
 */
export async function startAnvil(options: StartOptions = {}): Promise<AnvilHandle> {
  const port = options.port ?? DEFAULT_ANVIL_PORT;
  const rpcUrl =
    port === DEFAULT_ANVIL_PORT ? DEFAULT_ANVIL_RPC_URL : `http://127.0.0.1:${port}`;
  const mnemonic = options.mnemonic ?? DEFAULT_ANVIL_MNEMONIC;
  const accounts = String(options.accounts ?? 10);
  const balance = String(options.balance ?? 10000);

  if (!(await portIsFree(port))) {
    throw new Error(`port_in_use: 127.0.0.1:${port} is already listening`);
  }

  const containerName = `instifi-anvil-${port}-${process.pid}`;
  const resolved = foundryCommand(
    "anvil",
    [
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--chain-id",
      "31337",
      "--mnemonic",
      mnemonic,
      "--accounts",
      accounts,
      "--balance",
      balance,
      "--silent",
    ],
    { containerName },
  );
  const proc = spawn(resolved.command, resolved.args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env,
  });

  let stderr = "";
  let spawnError: Error | null = null;
  proc.once("error", (error) => {
    spawnError = error;
  });
  proc.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  const stop = async () => {
    await stopProcess(proc);
    if (resolved.docker) removeContainer(containerName);
  };

  try {
    // The Docker fallback may need to start a container first.
    await waitForChain(rpcUrl, 31337, options.timeoutMs ?? (resolved.docker ? 90000 : 30000));
  } catch (error) {
    await stop();
    const detail = spawnError
      ? `: ${(spawnError as Error).message}`
      : stderr
        ? `\n${stderr.trim()}`
        : "";
    throw new Error(`${(error as Error).message}${detail}`);
  }

  proc.once("exit", (code, signal) => {
    // 143/130: the Docker client reports the forwarded SIGTERM/SIGINT as a code.
    if (code !== 0 && code !== 143 && code !== 130 && signal !== "SIGTERM" && signal !== "SIGINT") {
      console.error(`anvil exited unexpectedly: code=${code} signal=${signal}`);
    }
  });

  return { proc, port, rpcUrl, mnemonic, stop };
}

if (isMain(import.meta.url)) {
  startAnvil()
    .then((handle) => {
      console.log(`anvil: ${handle.rpcUrl} chain=31337 mnemonic="${handle.mnemonic}"`);
      console.log("press ctrl-c to stop");

      const shutdown = async () => {
        await handle.stop();
        process.exit(0);
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    })
    .catch(fail);
}