import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  RouteShorthandOptions,
} from "fastify";

export type Handler = (request: FastifyRequest, reply: FastifyReply) => unknown;

/**
 * Mount the same handler under every documented base path. The plan documents
 * `/api/v1/*` and `/onboarding/invites/*`; the task brief and web client use
 * `/api/*` and `/agents/onboard/*`. One definition, several aliases, so they can
 * never drift.
 */
export function mount(
  app: FastifyInstance,
  bases: readonly string[],
  path: string,
  handler: Handler,
  options?: RouteShorthandOptions,
): void {
  for (const base of bases) {
    if (options) app.get(`${base}${path}`, options, handler as never);
    else app.get(`${base}${path}`, handler as never);
  }
}

export function mountPost(
  app: FastifyInstance,
  bases: readonly string[],
  path: string,
  handler: Handler,
  options?: RouteShorthandOptions,
): void {
  for (const base of bases) {
    if (options) app.post(`${base}${path}`, options, handler as never);
    else app.post(`${base}${path}`, handler as never);
  }
}

export const API_BASES = ["/api", "/api/v1"] as const;
export const ONBOARDING_BASES = ["/api/agents/onboard", "/api/v1/onboarding/invites"] as const;