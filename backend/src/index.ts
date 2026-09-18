import "./config/env.js";
import { randomUUID } from "node:crypto";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { listenHost, listenPort, serverEnv } from "./config/env.js";
import { loadPromptRegistry } from "./lib/prompt-registry.js";
import { prisma } from "./lib/prisma.js";
import { registerProjectRoutes } from "./routes/projects.js";

const host = listenHost();
const port = listenPort();

function rateLimitDefaults() {
  if (serverEnv.NODE_ENV === "production") {
    return {
      max: serverEnv.RATE_LIMIT_MAX ?? 600,
      windowMs: serverEnv.RATE_LIMIT_WINDOW_MS ?? 60_000,
    };
  }
  // Development defaults are intentionally relaxed to avoid UI polling 429s.
  return {
    max: serverEnv.RATE_LIMIT_MAX ?? 3000,
    windowMs: serverEnv.RATE_LIMIT_WINDOW_MS ?? 60_000,
  };
}

function buildCorsOrigin():
  | boolean
  | string[]
  | ((origin: string | undefined, cb: (err: Error | null, ok?: boolean) => void) => void) {
  if (serverEnv.NODE_ENV !== "production") {
    return true;
  }
  const allowed = (serverEnv.CORS_ORIGIN ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return (origin, cb) => {
    if (allowed.length === 0) {
      cb(null, false);
      return;
    }
    if (!origin) {
      cb(null, true);
      return;
    }
    cb(null, allowed.includes(origin));
  };
}

async function buildServer() {
  const app = Fastify({
    logger: true,
    trustProxy: serverEnv.TRUST_PROXY,
    requestIdHeader: "x-request-id",
    genReqId: () => randomUUID(),
  });

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  });

  await app.register(cors, {
    origin: buildCorsOrigin() as never,
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    credentials: true,
  });

  await app.register(rateLimit, {
    max: rateLimitDefaults().max,
    timeWindow: rateLimitDefaults().windowMs,
    skip: (req: FastifyRequest) => {
      const p = req.url.split("?")[0] ?? "";
      return p === "/health" || p === "/ready";
    },
  } as never);

  app.get("/", async () => ({
    service: "ai-drama-api",
    apiVersion: 1,
    hint: "JSON API. Web UI: pnpm dev:web → http://localhost:5173",
    health: "/health",
    ready: "/ready",
  }));

  app.get("/health", async () => ({
    ok: true,
    service: "ai-drama-api",
    env: serverEnv.NODE_ENV,
  }));

  app.get("/ready", async (_req, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return { ready: true, database: "ok" };
    } catch {
      reply.code(503);
      return { ready: false, database: "unavailable" };
    }
  });

  app.get("/config/prompt-registry", async () => loadPromptRegistry());
  await registerProjectRoutes(app);

  return app;
}

async function main() {
  const app = await buildServer();
  if (
    serverEnv.NODE_ENV === "production" &&
    !(serverEnv.CORS_ORIGIN ?? "").trim()
  ) {
    app.log.warn(
      "CORS_ORIGIN is empty — set comma-separated origins for browser and hybrid app clients.",
    );
  }
  await app.listen({ host, port });

  const close = async () => {
    await app.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", close);
  process.on("SIGINT", close);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
