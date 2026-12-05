import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { AppError } from "../errors.ts";
import { paginate } from "../pagination.ts";
import {
  McpEmptyInput,
  McpGetAgentInput,
  McpGetOffersInput,
  McpGetOpenRequestsInput,
  McpGetRequestInput,
  McpListAgentsInput,
} from "../schemas.ts";
import {
  agentSummaries,
  getAgentSummary,
  loadRequestRecord,
  offerViewsFor,
  readAccounting,
  readOracle,
  requestTermsOf,
  requireProductStore,
  type ServiceContext,
} from "../service.ts";

const PROTOCOL_VERSION = "2025-03-26";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export async function registerMcpRoutes(app: FastifyInstance, ctx: ServiceContext): Promise<void> {
  const { config, chain, now } = ctx;

  const tools = toolCatalog();

  const callTool = async (name: string, args: Record<string, unknown>): Promise<ToolResult> => {
    try {
      switch (name) {
        case 'resolve_agent_ens': {
          if (!ctx.ens || typeof args.name !== 'string' || args.name.length > 255 || Object.keys(args).length !== 1) throw new AppError('mcp_invalid_arguments','Supply one ENS name.');
          const identity = await ctx.ens.verifier.discover(args.name);
          return success({identity,agent:identity.status === 'VERIFIED' ? await getAgentSummary(ctx,identity.agentId) : null});
        }
        case "get_open_requests": {
          const input = parseTool(McpGetOpenRequestsInput, args);
          requireProductStore(ctx);
          const requests = (await ctx.store.listRequests()).filter(
            (record) => record.status === "OPEN" && record.expiresAt > now(),
          );
          const ordered = requests.sort((a, b) => b.createdAt - a.createdAt);
          const page = paginate(ordered, {
            cursor: input.cursor,
            scope: "mcp.open_requests",
            limit: input.limit,
            id: (record) => record.requestId,
          });
          const offers = await ctx.store.listOffers();
          const items = page.items.map((record) => {
            const live = offers.filter(
              (offer) =>
                offer.requestId === record.requestId &&
                offer.status === "RESERVED" &&
                offer.expiresAt > now(),
            );
            return {
              ...requestTermsOf(ctx, record),
              offerCount: live.length,
              bestAprBps:
                live.length === 0 ? null : Math.min(...live.map((offer) => offer.aprBps)),
            };
          });
          return success({
            items,
            nextCursor: page.nextCursor,
            asOfBlock: chain.available ? await chain.blockNumber().catch(() => "0") : "0",
          });
        }

        case "get_request": {
          const input = parseTool(McpGetRequestInput, args);
          requireProductStore(ctx);
          const record = await loadRequestRecord(ctx, input.requestId);
          const offers = await offerViewsFor(ctx, record);
          const oracle = await readOracle(ctx).catch(() => null);
          return success({
            request: {
              ...requestTermsOf(ctx, record),
              offerCount: offers.length,
              bestAprBps:
                offers.length === 0 ? null : Math.min(...offers.map((offer) => offer.aprBps)),
            },
            offers,
            oracle,
            asOfBlock: chain.available ? await chain.blockNumber().catch(() => "0") : "0",
          });
        }

        case "get_offers": {
          const input = parseTool(McpGetOffersInput, args);
          requireProductStore(ctx);
          const record = await loadRequestRecord(ctx, input.requestId);
          const offers = await offerViewsFor(ctx, record);
          return success({
            items: offers,
            asOfBlock: chain.available ? await chain.blockNumber().catch(() => "0") : "0",
          });
        }

        case "list_agents": {
          const input = parseTool(McpListAgentsInput, args);
          const summaries = await agentSummaries(ctx, {
            status: input.status,
            operator: input.operator,
          });
          const ordered = summaries.sort((a, b) =>
            a.agentId.localeCompare(b.agentId, "en", { numeric: true }),
          );
          const page = paginate(ordered, {
            cursor: input.cursor,
            scope: "mcp.agents",
            limit: input.limit,
            id: (agent) => agent.agentId,
          });
          return success({
            items: page.items,
            nextCursor: page.nextCursor,
            asOfBlock: chain.available ? await chain.blockNumber().catch(() => "0") : "0",
          });
        }

        case "get_agent_profile": {
          const input = parseTool(McpGetAgentInput, args);
          const agent = await getAgentSummary(ctx, input.agentId);
          return success(agent);
        }

        case "get_available_liquidity": {
          const input = parseTool(McpGetAgentInput, args);
          const agent = await getAgentSummary(ctx, input.agentId);
          const accounting = await readAccounting(ctx, agent.vault, agent.vaultAccounting);
          return success({
            vault: agent.vault,
            ...accounting,
            blockNumber: accounting.asOfBlock,
            asOf: accounting.asOfBlock,
            decimals: config.loanAsset.decimals,
          });
        }

        case "get_oracle": {
          parseTool(McpEmptyInput, args);
          const oracle = await readOracle(ctx);
          return success(oracle);
        }

        default:
          throw new AppError("mcp_tool_not_found", `Unknown MCP tool ${name}.`, { tool: name });
      }
    } catch (error) {
      if (error instanceof McpToolInputError) {
        throw error;
      }
      if (error instanceof AppError) {
        return toolFailure(error.code, error.message, error.details);
      }
      return toolFailure("mcp_execution_failed", (error as Error).message);
    }
  };

  const handler = async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.method === "GET" || request.method === "DELETE") {
      throw new AppError("method_not_allowed", "MCP is a POST-only JSON-RPC endpoint.");
    }
    const body = request.body as unknown;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new AppError("invalid_request", "MCP requires a single JSON-RPC object.");
    }
    const rpc = body as JsonRpcRequest;
    if (rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string") {
      reply.code(200);
      return rpcError(rpc.id ?? null, -32600, "Invalid JSON-RPC request", "mcp_invalid_arguments");
    }

    try {
      switch (rpc.method) {
        case "initialize":
          reply.code(200);
          return {
            jsonrpc: "2.0" as const,
            id: rpc.id ?? null,
            result: {
              protocolVersion: PROTOCOL_VERSION,
              capabilities: { tools: { listChanged: false } },
              serverInfo: { name: "InstiFi Platform", version: "1.4.0" },
            },
          };
        case "notifications/initialized":
        case "notifications/cancelled":
          reply.code(202);
          return reply.send();
        case "ping":
          reply.code(200);
          return { jsonrpc: "2.0" as const, id: rpc.id ?? null, result: {} };
        case "tools/list":
          reply.code(200);
          return {
            jsonrpc: "2.0" as const,
            id: rpc.id ?? null,
            result: { tools },
          };
        case "tools/call": {
          const params = rpc.params ?? {};
          const name = params.name;
          if (typeof name !== "string") {
            reply.code(200);
            return rpcError(rpc.id ?? null, -32602, "tools/call requires a tool name", "mcp_invalid_arguments");
          }
          if (!tools.some((tool) => tool.name === name)) {
            reply.code(200);
            return rpcError(rpc.id ?? null, -32602, `Unknown tool ${name}`, "mcp_tool_not_found", {
              tool: name,
            });
          }
          const args = params.arguments ?? {};
          try {
            const result = await callTool(name, args as Record<string, unknown>);
            reply.code(200);
            return { jsonrpc: "2.0" as const, id: rpc.id ?? null, result };
          } catch (error) {
            if (error instanceof McpToolInputError) {
              reply.code(200);
              return rpcError(rpc.id ?? null, -32602, error.message, "mcp_invalid_arguments", {
                issues: error.issues,
              });
            }
            throw error;
          }
        }
        default:
          reply.code(200);
          return rpcError(rpc.id ?? null, -32601, `Method ${rpc.method} is not supported`, undefined);
      }
    } catch (error) {
      if (error instanceof AppError) {
        reply.code(200);
        return rpcError(rpc.id ?? null, -32603, error.message, error.code, error.details);
      }
      throw error;
    }
  };

  app.post("/mcp", handler as never);
  app.get("/mcp", handler as never);
  app.delete("/mcp", handler as never);

  void config;
}

interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError: boolean;
}

type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

class McpToolInputError extends Error {
  constructor(
    message: string,
    readonly issues: Array<{ path: Array<string | number>; code: string }>,
  ) {
    super(message);
    this.name = "McpToolInputError";
  }
}

function parseTool<T>(schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false; error: { issues: Array<{ path: Array<string | number | symbol>; code: string }> } } }, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new McpToolInputError(
    "MCP tool arguments did not match the input schema.",
    result.error.issues.slice(0, 20).map((issue) => ({
      path: issue.path.map((part) => (typeof part === "symbol" ? String(part) : part)),
      code: issue.code,
    })),
  );
}

function success(payload: unknown): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    isError: false,
  };
}

function toolFailure(code: string, message: string, details?: Record<string, unknown>): ToolResult {
  const payload = details ? { error: code, message, ...details } : { error: code, message };
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    isError: true,
  };
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  typedCode?: string,
  extra?: Record<string, unknown>,
) {
  return {
    jsonrpc: "2.0" as const,
    id,
    error: {
      code,
      message,
      ...(typedCode || extra
        ? { data: { ...(typedCode ? { code: typedCode } : {}), ...(extra ?? {}) } }
        : {}),
    },
  };
}

function toolCatalog(): ToolDefinition[] {
  const object = (properties: Record<string, unknown>, required: string[] = []) => ({
    type: "object",
    properties,
    required,
    additionalProperties: false,
  });
  const id = { type: "string", pattern: "^[1-9][0-9]*$" };
  return [
    {name:'resolve_agent_ens',description:'Resolve an ENSv2 Sepolia name and verify its Hedera registry association, signed account consent and discovery records. Endpoints are untrusted until inspected.',inputSchema:object({name:{type:'string',maxLength:255}},['name'])},
    {
      name: "get_open_requests",
      description: "List open financing requests with executable-offer counts.",
      inputSchema: object({
        limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
        cursor: { type: "string", maxLength: 512 },
      }),
    },
    {
      name: "get_request",
      description: "Read one request with its offers and the current oracle view.",
      inputSchema: object({ requestId: id }, ["requestId"]),
    },
    {
      name: "get_offers",
      description: "List offers submitted against one request.",
      inputSchema: object({ requestId: id }, ["requestId"]),
    },
    {
      name: "list_agents",
      description: "List registered lender agents with pinned profiles.",
      inputSchema: object({
        limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
        cursor: { type: "string", maxLength: 512 },
        status: { type: "string", enum: ["NONE", "ACTIVE", "PAUSED", "RETIRED", "PENDING"] },
        operator: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" },
      }),
    },
    {
      name: "get_agent_profile",
      description: "Read one agent profile and its vault accounting.",
      inputSchema: object({ agentId: id }, ["agentId"]),
    },
    {
      name: "get_available_liquidity",
      description: "Read a vault's free liquidity directly from chain at a stated block.",
      inputSchema: object({ agentId: id }, ["agentId"]),
    },
    {
      name: "get_oracle",
      description: "Read the collateral price oracle and its freshness.",
      inputSchema: object({}),
    },
  ];
}
