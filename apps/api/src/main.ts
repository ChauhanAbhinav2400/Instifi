import "dotenv/config";
import { buildApi } from "./server.ts";

const api = await buildApi();
const origin = await api.listen();
const { config } = api.ctx;

process.stdout.write(
  `${JSON.stringify({
    level: "info",
    message: "api listening",
    origin,
    network: config.network,
    chainId: config.chainId,
    database: api.ctx.store.kind,
    capabilities: config.capabilities,
  })}\n`,
);

const shutdown = async (signal: string) => {
  process.stdout.write(`${JSON.stringify({ level: "info", message: "api stopping", signal })}\n`);
  await api.close();
  process.exit(0);
};

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));