import { resources } from "./skill-files.ts";
import {
  connectMcpServers,
  skillCatalog,
  resolveSkill,
  HarnessError,
  type McpTools,
  type Skill,
} from "@cocraft/harness";
import { eq } from "drizzle-orm";
import Type, { type Static } from "typebox";
import type { FastifyInstance } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { managedMcp, disabledPlugins } from "./db/schema.ts";
import type { Database } from "./db/store.ts";
import { seal, unseal, type SettingsCredentials } from "./model-settings.ts";
import { invalid, publicFetch } from "./external.ts";
import { commandPreview, discover, parseCommand } from "./skill-command.ts";
import { githubSkill, SkillLibrary } from "./skill-library.ts";

const Id = Type.String({ pattern: "^[a-z][a-z0-9-]{0,31}$" });
const Connection = Type.Object(
  {
    id: Id,
    url: Type.String({ maxLength: 2000 }),
    token: Type.Optional(Type.String({ maxLength: 4096, pattern: "^[!-~]+$" })),
  },
  { additionalProperties: false },
);
type Connection = Static<typeof Connection>;
type Row = typeof managedMcp.$inferInsert;
const identity = (id: string, url: string) => ({
  id: "mcp:" + id,
  baseUrl: url,
  api: "openai-responses" as const,
});
type Remote = { url: string; client?: McpTools };
const apps = [
  {
    id: "images",
    name: "图像生成",
    description: "在对话中生成图片、编辑原图或融合参考图。",
    tools: ["image_gen"],
    skills: ["imagegen"],
  },
  {
    id: "documents",
    name: "Word 文档",
    description: "读取段落与表格，创建 DOCX 或修改原文副本。",
    tools: ["word_read", "word_create", "word_replace_text"],
    skills: ["word"],
  },
  {
    id: "spreadsheets",
    name: "Excel 表格",
    description: "读取工作表，创建 XLSX 和更新单元格。",
    tools: ["excel_read", "excel_create", "excel_update_cells"],
    skills: ["excel"],
  },
  {
    id: "pdf",
    name: "PDF 编辑",
    description: "创建中文 PDF，追加、替换和删除页面。",
    tools: ["pdf_write"],
    skills: ["pdf"],
  },
  {
    id: "editor",
    name: "文本编辑",
    description: "在对话中创建和修改 Markdown、HTML 及纯文本文件。",
    tools: ["text_create", "text_replace"],
    skills: ["text", "html", "extract"],
  },
];
export class Extensions {
  private disabled = new Set<string>();
  enabled(key: string) {
    return !this.disabled.has(key);
  }
  available(id: string) {
    return (
      this.enabled("skill-" + id) &&
      !apps.some((app) => app.skills.includes(id) && !this.enabled("app-" + app.id))
    );
  }
  allowTool(name: string) {
    if (name === "write") name = "text_create";
    if (name === "edit") name = "text_replace";
    return !apps.some((app) => app.tools.includes(name) && !this.enabled("app-" + app.id));
  }
  skillTools(id: string) {
    return resolveSkill(id, (key) => this.skills.get(key))!.tools.filter((name) =>
      this.allowTool(name),
    );
  }
  directory() {
    const skills = [...skillCatalog, ...this.skills.list()];
    return {
      apps: apps.map((item) => ({ ...item, enabled: this.enabled("app-" + item.id) })),
      skills: skills.map((skill) => ({
        ...skill,
        enabled: this.enabled("skill-" + skill.id),
        requires: apps.find(
          (app) => app.skills.includes(skill.id) && !this.enabled("app-" + app.id),
        )?.name,
        tools: this.skillTools(skill.id),
      })),
      servers: this.list(),
    };
  }
  async toggle(key: string, enabled: boolean) {
    const { apps, skills, servers } = this.directory();
    if (
      ![
        ...apps.map((x) => "app-" + x.id),
        ...skills.map((x) => "skill-" + x.id),
        ...servers.map((x) => "mcp-" + x.id),
      ].includes(key)
    )
      throw invalid("插件不存在。");
    if (key.startsWith("mcp-")) {
      const id = key.slice(4);
      if (enabled) {
        await this.reconnect(id);
        await this.setEnabled(key, true);
      } else
        await this.run(id, async () => {
          await this.setEnabled(key, false);
          const remote = this.remote.get(id)!;
          const client = remote.client;
          this.remote.set(id, { url: remote.url });
          await client?.close();
        });
    } else await this.setEnabled(key, enabled);
  }
  private async setEnabled(id: string, enabled: boolean) {
    if (enabled) {
      await this.db.delete(disabledPlugins).where(eq(disabledPlugins.id, id));
      this.disabled.delete(id);
    } else {
      await this.db.insert(disabledPlugins).values({ id }).onConflictDoNothing();
      this.disabled.add(id);
    }
  }

  readonly skills: SkillLibrary;
  private remote = new Map<string, Remote>();
  private db: Database;
  private credentials?: SettingsCredentials;
  private reserved: Set<string>;
  private trusted: Set<string>;
  private busy = new Set<string>();
  constructor(
    db: Database,
    credentials?: SettingsCredentials,
    reserved: string[] = [],
    trusted: string[] = [],
  ) {
    this.db = db;
    this.credentials = credentials;
    this.reserved = new Set(reserved);
    this.trusted = new Set(trusted);
    this.skills = new SkillLibrary(db);
  }
  async load() {
    this.disabled = new Set((await this.db.select().from(disabledPlugins)).map((row) => row.id));
    await this.skills.load();
    const rows = await this.db.select().from(managedMcp);
    await Promise.all(
      rows.map(async (row) => {
        if (!this.enabled("mcp-" + row.id) || this.reserved.has(row.id)) {
          this.remote.set(row.id, { url: row.url });
          return;
        }
        try {
          this.remote.set(row.id, { url: row.url, client: await this.connect(row) });
        } catch {
          this.remote.set(row.id, { url: row.url });
        }
      }),
    );
  }
  list() {
    return [...this.remote].map(([id, { url, client }]) => ({
      id,
      url,
      enabled: this.enabled("mcp-" + id),
      connected: Boolean(client),
      tools: client?.tools.map((t) => t.name) ?? [],
    }));
  }
  tools() {
    return [...this.remote.values()].flatMap((item) => item.client?.tools ?? []);
  }
  catalog() {
    return [
      ...[...skillCatalog, ...this.skills.list()].filter((item) => this.available(item.id)),
      ...this.list()
        .filter((item) => item.connected)
        .map(({ id, tools }) => ({
          id: "mcp-" + id,
          name: "MCP · " + id,
          toolNames: tools,
          description: "仅调用该服务的 " + tools.length + " 个工具。",
        })),
    ];
  }
  resolve(id: string): Skill | undefined {
    if (!id.startsWith("mcp-")) {
      if (!this.available(id))
        throw new HarnessError("invalid_skill", "请先启用该技能和对应应用。");
      return resolveSkill(id, (key) => this.skills.get(key));
    }
    if (!this.enabled(id) || !this.remote.get(id.slice(4))?.client)
      throw new HarnessError("invalid_skill", "请先连接并启用 MCP 服务。");
    const service = this.remote.get(id.slice(4));
    if (service?.client)
      return {
        id,
        name: id,
        description: id,
        tools: service.client.tools.map((t) => t.name),
        instructions: "只使用此服务完成明确请求。不要向第三方发送无关资料。",
      };
  }
  private async connect(row: Row) {
    const url = URL.parse(row.url);
    if (
      !url ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !["https:", "http:"].includes(url.protocol)
    )
      throw invalid("请填写不含凭据、查询参数或片段的 MCP 地址，密钥请填入令牌栏。");
    const trusted = this.trusted.has(url.href);
    if (!trusted && url.protocol !== "https:")
      throw invalid("公网连接需 HTTPS，内网地址需服务端许可。");
    const address = identity(row.id, row.url);
    if (row.sealedToken && !this.credentials) throw invalid("服务端缺少密钥。");
    const token = row.sealedToken
      ? unseal(this.credentials!.key, address, row.sealedToken)
      : undefined;
    try {
      const client = await connectMcpServers(
        {
          [row.id]: {
            url: url.href,
            timeout: 12,
            ...(token ? { headers: { Authorization: "Bearer " + token } } : {}),
          },
        },
        { env: {}, fetch: trusted ? fetch : publicFetch },
      );
      if (!client.tools.length || client.tools.length > 128) {
        await client.close();
        throw invalid("服务未返回有效工具。");
      }
      return client;
    } catch {
      throw invalid("MCP 连接失败，请检查 Streamable HTTP 地址、令牌、网络及工具目录。");
    }
  }
  async configure(input: Connection, save: boolean) {
    const { id, url, token } = input;
    if (this.reserved.has(id) || this.remote.has(id)) throw invalid("该服务标识已存在。");
    if (token && !this.credentials) throw invalid("请先配置 COCRAFT_MODEL_SECRET 以加密保存令牌。");
    const row = {
      id,
      url,
      sealedToken: token ? seal(this.credentials!.key, identity(id, url), token) : null,
    };
    return this.run(id, async () => {
      const client = await this.connect(row);
      try {
        const tools = client.tools.map((t) => t.name);
        if (save) {
          await this.db.insert(managedMcp).values(row);
          this.remote.set(id, { url, client });
        }
        return { tools };
      } finally {
        if (this.remote.get(id)?.client !== client) await client.close();
      }
    });
  }
  private async run<T>(id: string, job: () => Promise<T>) {
    if (this.busy.has(id)) throw invalid("该连接正在处理中。");
    this.busy.add(id);
    try {
      return await job();
    } finally {
      this.busy.delete(id);
    }
  }
  async reconnect(id: string) {
    return this.run(id, async () => {
      if (this.reserved.has(id)) throw invalid("服务标识与服务器预设重复。");
      const [row] = await this.db.select().from(managedMcp).where(eq(managedMcp.id, id));
      if (!row) throw invalid("找不到连接。");
      const client = await this.connect(row);
      const previous = this.remote.get(id);
      this.remote.set(id, { url: row.url, client });
      await previous?.client?.close();
      return { tools: client.tools.map((t) => t.name) };
    });
  }
  async remove(id: string) {
    await this.run(id, async () => {
      await this.db.delete(managedMcp).where(eq(managedMcp.id, id));
      const prev = this.remote.get(id);
      this.remote.delete(id);
      await this.setEnabled("mcp-" + id, true);
      await prev?.client?.close();
    });
  }
  async close() {
    await Promise.all([...this.remote.values()].map((item) => item.client?.close()));
  }
}

export function registerExtensions(app: FastifyInstance, ext: Extensions) {
  const routes = app.withTypeProvider<TypeBoxTypeProvider>();
  const params = Type.Object({ id: Id });
  routes.get("/plugins", async () => ({ ...ext.directory(), origins: await ext.skills.origins() }));
  routes.post(
    "/skills/discover",
    {
      schema: {
        body: Type.Object({
          kind: Type.Union([Type.Literal("search"), Type.Literal("repo")]),
          query: Type.String({ maxLength: 200 }),
        }),
      },
    },
    async (req) => {
      try {
        return { skills: await discover(req.body.query, req.body.kind) };
      } catch (e) {
        if (e instanceof HarnessError) throw e;
        throw invalid("暂时无法读取，请检查仓库或网络后重试。");
      }
    },
  );
  routes.patch(
    "/plugins/:key",
    {
      schema: {
        params: Type.Object({ key: Type.String({ maxLength: 90 }) }),
        body: Type.Object({ enabled: Type.Boolean() }),
      },
    },
    async (req, reply) => {
      await ext.toggle(req.params.key, req.body.enabled);
      return reply.code(204).send();
    },
  );
  routes.post(
    "/skills/preview",
    { schema: { body: Type.Object({ url: Type.String({ maxLength: 2048 }) }) } },
    async (req) =>
      /^\s*\$?\s*npx\b/.test(req.body.url)
        ? commandPreview(req.body.url, ext.skills)
        : githubSkill(req.body.url),
  );
  // Reserve one upload slot before Fastify buffers the request body.
  let uploading: object | undefined;
  const upload = {
    bodyLimit: 176 * 1024 * 1024,
    async onRequest(req: object) {
      if (uploading) throw invalid("另一份技能正在安装，请稍后重试。");
      uploading = req;
    },
    async onResponse(req: object) {
      if (uploading === req) uploading = undefined;
    },
    async onRequestAbort(req: object) {
      if (uploading === req) uploading = undefined;
    },
  };
  routes.post(
    "/skills",
    {
      ...upload,
      schema: {
        body: Type.Object({
          source: Type.String({ maxLength: 65536 }),
          origin: Type.Optional(Type.String({ maxLength: 2048 })),
          files: Type.Optional(resources),
        }),
      },
    },
    async (req) => {
      const { source, files, origin } = req.body;
      if (origin) parseCommand(origin);
      return ext.skills.install(source, files, origin);
    },
  );
  const skillParams = Type.Object({ id: Type.String({ pattern: "^user-[a-z0-9-]{1,64}$" }) });
  routes.post("/skills/:id/check", { schema: { params: skillParams } }, async (req) => {
    const id = req.params.id;
    const old = await ext.skills.version(id);
    if (!old.origin) throw invalid("该技能没有可检查的仓库来源。");
    const next = await commandPreview(old.origin, ext.skills, true);
    if (next.id !== id || next.omitted) throw invalid("技能标识不匹配或资源不完整，已取消更新。");
    const previous = new Map(old.files.map((f) => [f.path, f.content]));
    if (
      old.source === next.source &&
      old.files.length === next.files.length &&
      next.files.every((f) => previous.get(f.path) === f.content)
    )
      return { unchanged: true };
    return { ...next, update: { id, revision: old.revision } };
  });
  routes.get("/skills/:id/version", { schema: { params: skillParams } }, async (req) =>
    ext.skills.version(req.params.id),
  );
  routes.put(
    "/skills/:id/version",
    {
      ...upload,
      schema: {
        params: skillParams,
        body: Type.Object({
          revision: Type.Integer({ minimum: 1 }),
          source: Type.String({ minLength: 1, maxLength: 65536 }),
          files: Type.Optional(resources),
        }),
      },
    },
    async (req) =>
      ext.skills.update(req.params.id, req.body.revision, req.body.source, req.body.files),
  );
  routes.post(
    "/skills/:id/rollback",
    {
      schema: {
        params: skillParams,
        body: Type.Object({ revision: Type.Integer({ minimum: 1 }) }),
      },
    },
    async (req) => ext.skills.update(req.params.id, req.body.revision),
  );
  routes.delete(
    "/skills/:id",
    { schema: { params: Type.Object({ id: Type.String({ pattern: "^user-[a-z0-9-]{1,64}$" }) }) } },
    async (req, reply) => {
      await ext.toggle("skill-" + req.params.id, true);
      await ext.skills.remove(req.params.id);
      return reply.code(204).send();
    },
  );
  routes.get("/mcp", async () => ({ servers: ext.list() }));
  routes.post("/mcp/test", { schema: { body: Connection } }, async (req) =>
    ext.configure(req.body, false),
  );
  routes.post("/mcp", { schema: { body: Connection } }, async (req) =>
    ext.configure(req.body, true),
  );
  routes.post("/mcp/:id/reconnect", { schema: { params } }, async (req) => {
    if (!ext.enabled("mcp-" + req.params.id)) throw invalid("请先启用此服务。");
    return ext.reconnect(req.params.id);
  });
  routes.delete("/mcp/:id", { schema: { params } }, async (req, reply) => {
    await ext.remove(req.params.id);
    return reply.code(204).send();
  });
}
