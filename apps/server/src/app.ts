import swagger from "@fastify/swagger";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import {
  HarnessError,
  RunNotActiveError,
  RunNotFoundError,
  SessionNotFoundError,
  toSessionMessage,
  type ModelGateway,
  type RunManager,
} from "@cocraft/harness";
import {
  ApiError,
  CreateRunBody,
  CreateSessionBody,
  DiscoveredModel,
  ModelRunOptions,
  ThinkingLevel,
  Run,
  Session,
  SessionMessage,
  type RunEvent,
} from "@cocraft/protocol";
import Fastify, { type FastifyBaseLogger } from "fastify";
import Type from "typebox";
import type { PostgresStore } from "./db/store.ts";

export interface AppDeps {
  store: PostgresStore;
  runs: RunManager;
  gateway: ModelGateway;
  logger?: FastifyBaseLogger;
  /** Interval of SSE keep-alive comments. */
  heartbeatMs?: number;
}

const HTTP_STATUS: Record<string, number> = {
  session_not_found: 404,
  run_not_found: 404,
  unknown_model: 400,
  unknown_provider: 404,
  invalid_model_options: 400,
  provider_error: 502,
  session_busy: 409,
  run_not_active: 409,
  run_service_unavailable: 503,
};

const Id = Type.String({ format: "uuid" });
const errors = { 400: ApiError, 404: ApiError, 409: ApiError };

export async function buildApp(deps: AppDeps) {
  const app = Fastify(
    deps.logger ? { loggerInstance: deps.logger } : { logger: false },
  ).withTypeProvider<TypeBoxTypeProvider>();

  await app.register(swagger, {
    openapi: { info: { title: "CoCraft API", version: "0.1.0" } },
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HarnessError && HTTP_STATUS[error.code]) {
      return reply
        .status(HTTP_STATUS[error.code]!)
        .send({ error: { code: error.code, message: error.message } });
    }
    if ((error as { validation?: unknown }).validation) {
      return reply
        .status(400)
        .send({ error: { code: "invalid_request", message: (error as Error).message } });
    }
    request.log.error({ err: error }, "request failed");
    return reply
      .status(500)
      .send({ error: { code: "internal_error", message: "Internal server error" } });
  });

  app.get("/openapi.json", { schema: { hide: true } }, async () => app.swagger());

  app.get(
    "/health",
    { schema: { response: { 200: Type.Object({ status: Type.Literal("ok") }) } } },
    async () => ({ status: "ok" as const }),
  );

  app.get(
    "/models",
    {
      schema: {
        response: {
          200: Type.Object({
            default: Type.String(),
            models: Type.Array(Type.String()),
            profiles: Type.Array(
              Type.Object({
                key: Type.String(),
                name: Type.String(),
                api: Type.String(),
                maxTokens: Type.Integer(),
                thinkingLevels: Type.Array(ThinkingLevel),
                defaults: ModelRunOptions,
              }),
            ),
          }),
        },
      },
    },
    async () => ({
      default: deps.gateway.defaultModel,
      models: deps.gateway.list(),
      profiles: deps.gateway.listProfiles(),
    }),
  );

  app.get(
    "/providers/:providerId/models",
    {
      schema: {
        params: Type.Object({ providerId: Type.String({ pattern: "^[a-z0-9][a-z0-9-]*$" }) }),
        response: {
          200: Type.Object({ models: Type.Array(DiscoveredModel) }),
          ...errors,
          502: ApiError,
        },
      },
    },
    async (request) => ({
      models: await deps.gateway.discover(request.params.providerId),
    }),
  );

  app.post(
    "/models/test",
    {
      schema: {
        body: Type.Object(
          { model: Type.String({ minLength: 1 }) },
          { additionalProperties: false },
        ),
        response: { 200: Type.Object({ status: Type.Literal("ok") }), ...errors, 502: ApiError },
      },
    },
    async (request) => {
      await deps.gateway.test(request.body.model);
      return { status: "ok" as const };
    },
  );

  app.post(
    "/sessions",
    { schema: { body: CreateSessionBody, response: { 201: Session, ...errors } } },
    async (request, reply) => {
      const session = await deps.store.createSession(request.body);
      return reply.status(201).send(session);
    },
  );

  app.get(
    "/sessions/:sessionId",
    { schema: { params: Type.Object({ sessionId: Id }), response: { 200: Session, ...errors } } },
    async (request) => {
      const session = await deps.store.getSession(request.params.sessionId);
      if (!session) throw new SessionNotFoundError(request.params.sessionId);
      return session;
    },
  );

  app.get(
    "/sessions/:sessionId/messages",
    {
      schema: {
        params: Type.Object({ sessionId: Id }),
        response: { 200: Type.Object({ messages: Type.Array(SessionMessage) }), ...errors },
      },
    },
    async (request) => {
      const { sessionId } = request.params;
      if (!(await deps.store.getSession(sessionId))) throw new SessionNotFoundError(sessionId);
      const stored = await deps.store.listMessages(sessionId);
      return { messages: stored.map(toSessionMessage) };
    },
  );

  app.post(
    "/sessions/:sessionId/runs",
    {
      schema: {
        params: Type.Object({ sessionId: Id }),
        body: CreateRunBody,
        response: { 202: Run, ...errors, 503: ApiError },
      },
    },
    async (request, reply) => {
      const run = await deps.runs.startRun({
        sessionId: request.params.sessionId,
        ...request.body,
      });
      return reply.status(202).send(run);
    },
  );

  app.get(
    "/runs/:runId",
    { schema: { params: Type.Object({ runId: Id }), response: { 200: Run, ...errors } } },
    async (request) => {
      const run = await deps.store.getRun(request.params.runId);
      if (!run) throw new RunNotFoundError(request.params.runId);
      return run;
    },
  );

  app.post(
    "/runs/:runId/cancel",
    { schema: { params: Type.Object({ runId: Id }), response: { 202: Run, ...errors } } },
    async (request, reply) => {
      const { runId } = request.params;
      const run = await deps.store.getRun(runId);
      if (!run) throw new RunNotFoundError(runId);
      if (!deps.runs.cancel(runId)) throw new RunNotActiveError(runId);
      return reply.status(202).send(run);
    },
  );

  app.get(
    "/runs/:runId/events",
    {
      schema: {
        description:
          "Server-sent events of a run, replayed from `after` (or the Last-Event-ID header) and then live. The stream ends after `run.completed`.",
        params: Type.Object({ runId: Id }),
        querystring: Type.Object({ after: Type.Optional(Type.Integer({ minimum: 0 })) }),
        headers: Type.Object({
          "last-event-id": Type.Optional(Type.String({ pattern: "^[0-9]+$" })),
        }),
        response: { ...errors },
      },
    },
    async (request, reply) => {
      const { runId } = request.params;
      const run = await deps.store.getRun(runId);
      if (!run) throw new RunNotFoundError(runId);
      const lastEventId = request.headers["last-event-id"];
      let last = lastEventId !== undefined ? Number(lastEventId) : (request.query.after ?? 0);

      reply.hijack();
      const raw = reply.raw;
      raw.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });

      let ended = false;
      let replaying = true;
      const pending: RunEvent[] = [];
      const heartbeat = setInterval(() => raw.write(": ping\n\n"), deps.heartbeatMs ?? 15_000);
      const end = () => {
        if (ended) return;
        ended = true;
        unsubscribe();
        clearInterval(heartbeat);
        raw.end();
      };
      const write = (event: RunEvent) => {
        if (ended || event.seq <= last) return;
        if (event.seq !== last + 1) {
          // Reconnect from the last seen ID to replay a write whose acknowledgement was lost.
          end();
          return;
        }
        raw.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        last = event.seq;
        if (event.type === "run.completed") end();
      };
      // Subscribe before reading history so no committed event falls between the two.
      const unsubscribe = deps.runs.subscribe(runId, (event) => {
        if (replaying) pending.push(event);
        else write(event);
      });
      raw.on("close", () => end());

      try {
        for (const event of await deps.store.listEvents(runId, last)) write(event);
        replaying = false;
        for (const event of pending.splice(0)) write(event);
        if (!ended && !deps.runs.isActive(runId)) {
          // Finished while we were replaying: read what was committed after our first read.
          for (const event of await deps.store.listEvents(runId, last)) write(event);
          end();
        } else if (!ended) {
          // A permanently failed terminal write must not leave an idle SSE connection.
          void deps.runs.waitForRun(runId).then(
            () => end(),
            () => end(),
          );
        }
      } catch (error) {
        request.log.error({ err: error, runId }, "event stream failed");
        end();
      }
    },
  );

  return app;
}
