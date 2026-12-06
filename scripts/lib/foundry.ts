import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { REPO_ROOT } from "./common.ts";

export const FOUNDRY_IMAGE = process.env.FOUNDRY_IMAGE ?? "ghcr.io/foundry-rs/foundry:latest";

export type FoundryCommand = { command: string; args: string[]; docker: boolean };

/** True when `tool` resolves on PATH. */
export function onPath(tool: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const dirs = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  return dirs.some((dir) => {
    try {
      fs.accessSync(path.join(dir, tool), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:=@,+-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Resolves how to run a Foundry tool. Uses the local binary when it is on
 * PATH, otherwise the official Docker image with the repository mounted at the
 * same path, host networking, and the caller's uid/gid so build output is not
 * root-owned. FOUNDRY_DOCKER=1 forces the image, FOUNDRY_DOCKER=0 forbids it.
 */
export function foundryCommand(
  tool: "forge" | "anvil" | "cast",
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    containerName?: string;
    hasLocal?: boolean;
    uid?: number;
    gid?: number;
  } = {},
): FoundryCommand {
  const env = options.env ?? process.env;
  const forced = env.FOUNDRY_DOCKER;
  const hasLocal = options.hasLocal ?? onPath(tool, env);
  if (forced !== "1" && (hasLocal || forced === "0")) {
    return { command: tool, args, docker: false };
  }

  const cwd = options.cwd ?? REPO_ROOT;
  const uid = options.uid ?? process.getuid?.() ?? 1000;
  const gid = options.gid ?? process.getgid?.() ?? 1000;
  // svm downloads solc into $HOME; keep it in a host cache so it survives runs.
  const home = path.join(os.homedir(), ".cache", "instifi-foundry");
  fs.mkdirSync(home, { recursive: true });

  const dockerArgs = [
    "run",
    "--rm",
    // Forward SIGTERM to the tool; a bare PID 1 ignores it.
    "--init",
    "--network",
    "host",
    "--user",
    `${uid}:${gid}`,
    "-e",
    "HOME=/foundry-home",
    "-v",
    `${home}:/foundry-home`,
    "-v",
    `${REPO_ROOT}:${REPO_ROOT}`,
    "-w",
    cwd,
  ];
  if (options.containerName) dockerArgs.push("--name", options.containerName);
  // The image's entrypoint is `/bin/sh -c`, so the command is one string.
  dockerArgs.push(FOUNDRY_IMAGE, [tool, ...args].map(shellQuote).join(" "));
  return { command: "docker", args: dockerArgs, docker: true };
}

/** Removes a named container; ignores "no such container". */
export function removeContainer(name: string): void {
  spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
}
