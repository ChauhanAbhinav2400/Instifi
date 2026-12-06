import { spawn, type ChildProcess } from "node:child_process";
import { compileContracts } from "./compile.ts";
import { deployLocal } from "./deploy.ts";
import { startAnvil, type AnvilHandle } from "./local-chain.ts";
import { isMain } from "./lib/common.ts";

const API_PORT = process.env.API_PORT ?? "4000";
const WEB_PORT = process.env.WEB_PORT ?? "5200";
const API_URL = `http://127.0.0.1:${API_PORT}`;
const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;

type Child = { name: string; proc: ChildProcess };

function spawnApp(name: string, args: string[], env: NodeJS.ProcessEnv): Child {
  const proc = spawn("pnpm", args, { stdio: "inherit", env });
  return { name, proc };
}

function stopChild(child: Child): Promise<void> {
  const { proc } = child;
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      resolve();
    }, 5000);
    proc.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    proc.kill("SIGTERM");
  });
}

function assertRunning(children: Child[]): void {
  for (const child of children) {
    if (child.proc.exitCode !== null || child.proc.signalCode !== null) {
      const detail = child.proc.exitCode ?? child.proc.signalCode ?? "unknown";
      throw new Error(`${child.name} exited (${detail}) before becoming healthy`);
    }
  }
}

async function waitFor(url: string, label: string, children: Child[], timeoutMs = 180_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    assertRunning(children);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`timeout: ${label} did not become healthy at ${url}`);
}

/**
 * The API refuses to become healthy without PostgreSQL, so without
 * DATABASE_URL the demo used to wait the full 180 s health timeout.
 */
export function demoPreflight(env: NodeJS.ProcessEnv, deployOnly: boolean): string | null {
  if (deployOnly) return null;
  if ((env.DATABASE_URL ?? "").trim()) return null;
  return (
    "DATABASE_URL is not set. The API needs PostgreSQL: start one (see README \"Run locally\"), " +
    "run `pnpm db:migrate`, then export DATABASE_URL=postgres://... and retry. " +
    "Use --deploy-only to deploy contracts without the API."
  );
}

async function main(): Promise<void> {
  const deployOnly = process.argv.includes("--deploy-only");
  const skipWeb = process.argv.includes("--skip-web");

  const problem = demoPreflight(process.env, deployOnly);
  if (problem) throw new Error(problem);

  console.log("demo: compiling contracts");
  compileContracts();

  console.log("demo: starting anvil");
  const anvil: AnvilHandle = await startAnvil();

  const children: Child[] = [];
  let stopped = false;
  const shutdown = async () => {
    if (stopped) return;
    stopped = true;
    await Promise.all(children.map(stopChild));
    await anvil.stop();
  };

  process.once("SIGINT", () => {
    shutdown().then(() => process.exit(0));
  });
  process.once("SIGTERM", () => {
    shutdown().then(() => process.exit(0));
  });

  try {
    console.log("demo: deploying local stack");
    await deployLocal({ fresh: true });

    if (deployOnly) {
      console.log(`anvil: ${anvil.rpcUrl} (chain 31337)`);
      console.log("manifest: deployments/local.json");
      await shutdown();
      return;
    }

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DEPLOYMENT_MANIFEST: "deployments/local.json",
      API_HOST: "127.0.0.1",
      API_PORT,
      PUBLIC_API_BASE_URL: API_URL,
      PUBLIC_WEB_URL: WEB_URL,
      CORS_ORIGINS: WEB_URL,
      SIGNER_PROVIDER: "env",
      ALLOW_RAW_KEYS: "1",
      // Match LOCAL_INTERVAL / LOCAL_GRACE in scripts/deploy.ts.
      LOAN_INTERVAL_SECONDS: "300",
      LOAN_GRACE_SECONDS: "60",
      // Anvil account 0 from the default mnemonic; mints the local mocks.
      FAUCET_PRIVATE_KEY: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
    };

    console.log("demo: starting api");
    children.push(spawnApp("api", ["api"], env));

    if (!skipWeb) {
      console.log("demo: starting web");
      children.push(spawnApp("web", ["web"], env));
    }

    await waitFor(`${API_URL}/api/health`, "api", children);
    if (!skipWeb) await waitFor(WEB_URL, "web", children);

    console.log("");
    console.log(`anvil:    ${anvil.rpcUrl} (chain 31337)`);
    console.log(`api:      ${API_URL} (health ${API_URL}/api/health)`);
    if (!skipWeb) console.log(`web:      ${WEB_URL}`);
    console.log("manifest: deployments/local.json");
    console.log("press ctrl-c to stop");

    // Keep the process alive while the child servers run.
    await new Promise<void>(() => {});
  } catch (error) {
    await shutdown();
    throw error;
  }
}

if (isMain(import.meta.url)) {
  main().catch(async (error) => {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}