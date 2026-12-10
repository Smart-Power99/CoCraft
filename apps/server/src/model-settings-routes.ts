import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import {
  ApiError,
  DiscoveredModel,
  ModelConnection,
  ModelConnectionDraft,
  ModelConnectionInput,
} from "@cocraft/protocol";
import type { FastifyInstance } from "fastify";
import Type from "typebox";
import type { ModelSettings } from "./model-settings.ts";

const ConnectionParams = Type.Object({ id: ModelConnection.properties.id });
const errors = { 400: ApiError, 404: ApiError, 502: ApiError, 503: ApiError };
const Ok = Type.Object({ status: Type.Literal("ok") });

export async function registerModelSettings(
  app: FastifyInstance,
  settings: ModelSettings,
): Promise<void> {
  await app.register(
    async (instance) => {
      const routes = instance.withTypeProvider<TypeBoxTypeProvider>();
      routes.addHook("onRequest", async (_request, reply) => {
        reply.header("cache-control", "no-store");
        settings.ensureAvailable();
      });

      routes.get(
        "/",
        {
          schema: {
            response: { 200: Type.Object({ connections: Type.Array(ModelConnection) }), ...errors },
          },
        },
        async () => ({ connections: settings.list() }),
      );

      routes.post(
        "/discover",
        {
          schema: {
            body: ModelConnectionDraft,
            response: { 200: Type.Object({ models: Type.Array(DiscoveredModel) }), ...errors },
          },
        },
        async (request) => ({ models: await settings.discover(request.body) }),
      );

      routes.post(
        "/:id/test",
        {
          schema: {
            params: ConnectionParams,
            body: ModelConnectionInput,
            response: { 200: Ok, ...errors },
          },
        },
        async (request) => {
          await settings.test(request.params.id, request.body);
          return { status: "ok" as const };
        },
      );

      routes.put(
        "/:id",
        {
          schema: {
            params: ConnectionParams,
            body: ModelConnectionInput,
            response: { 200: ModelConnection, ...errors },
          },
        },
        async (request) => settings.save(request.params.id, request.body),
      );

      routes.patch(
        "/:id",
        {
          schema: {
            params: ConnectionParams,
            body: Type.Object(
              { enabled: Type.Boolean(), modelId: Type.Optional(Type.String()) },
              { additionalProperties: false },
            ),
            response: { 200: ModelConnection, ...errors },
          },
        },
        async (request) =>
          settings.setEnabled(request.params.id, request.body.enabled, request.body.modelId),
      );

      routes.delete(
        "/:id/models",
        {
          schema: {
            params: ConnectionParams,
            body: Type.Object({ modelId: Type.String({ minLength: 1 }) }),
            response: { 200: Ok, ...errors },
          },
        },
        async (request) => {
          await settings.removeModel(request.params.id, request.body.modelId);
          return { status: "ok" as const };
        },
      );

      routes.delete(
        "/:id",
        {
          schema: { params: ConnectionParams, response: { 200: Ok, ...errors } },
        },
        async (request) => {
          await settings.remove(request.params.id);
          return { status: "ok" as const };
        },
      );
    },
    { prefix: "/admin/model-connections" },
  );
}
