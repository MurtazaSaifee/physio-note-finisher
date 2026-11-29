import awsLambdaFastify, { type PromiseHandler } from "@fastify/aws-lambda";
import type { APIGatewayProxyEventV2, Context } from "aws-lambda";
import type { FastifyInstance, FastifyRequest } from "fastify";

import { createLogger } from "../observability/logger.js";
import { once, prepareLambdaRuntime } from "./runtime.js";

/**
 * API Lambda: API Gateway (HTTP API, payload v2) → Fastify.
 *
 * The Fastify app is the same one `npm run dev` serves; only the transport
 * differs. It is built once per sandbox and reused across requests.
 */

const logger = createLogger({ component: "lambdaApi" });

/**
 * API Gateway ends TLS and states the scheme in x-forwarded-proto. The
 * gateway's endpoints are HTTPS-only, so this is a second check, not the
 * only one.
 */
export function isSecureLambdaRequest(request: FastifyRequest): boolean {
  const proto = request.headers["x-forwarded-proto"];
  return (Array.isArray(proto) ? proto[0] : proto)?.split(",")[0]?.trim() === "https";
}

export function createApiHandler(
  buildApp: () => Promise<FastifyInstance>,
): PromiseHandler<APIGatewayProxyEventV2> {
  const getProxy = once(async () => {
    const app = await buildApp();
    return awsLambdaFastify(app, {
      // Keep Fastify's own query parsing: "?q=Shah,Mira" stays one string.
      parseCommaSeparatedQueryParams: false,
      decorateRequest: false,
      binaryMimeTypes: ["application/pdf", "application/octet-stream"],
    });
  });

  return async (event: APIGatewayProxyEventV2, context: Context) => {
    const proxy = await getProxy();
    return proxy(event, context);
  };
}

async function buildDeployedApp(): Promise<FastifyInstance> {
  const startedAt = Date.now();
  await prepareLambdaRuntime();
  const [{ resolveVoiceProviders }, { buildServer }] = await Promise.all([
    import("../domain/voice/providers/providerRegistry.js"),
    import("../server.js"),
  ]);
  const app = await buildServer({
    voiceProviders: resolveVoiceProviders(),
    isSecureRequest: isSecureLambdaRequest,
  });
  logger.info("physio.lambda_api.ready", { initMs: Date.now() - startedAt });
  return app;
}

export const handler = createApiHandler(buildDeployedApp);
