import { isIP } from "node:net";
import { HttpError, json, readBody } from "../shared/http.mjs";

const errors = {
  unauthenticated: [401, "请先登录"],
  forbidden: [403, "当前角色不能进行这个操作"],
  not_member: [403, "你已不在这个房间"],
  not_found: [404, "没有找到这项资源"],
  invalid_input: [400, "提交的数据格式无效"],
  bad_origin: [403, "请求来源无效"],
  rate_limited: [429, "操作太频繁，请稍后再试"],
  setup_done: [409, "已经完成首次设置，请登录"],
  setup_code_invalid: [403, "设置码不对，请看服务器启动日志"],
  nickname_taken: [409, "昵称已被占用"],
  nickname_reserved: [400, "这个昵称不能使用"],
  bad_credentials: [401, "昵称或密码不对"],
  password_incorrect: [403, "当前密码不对"],
  invite_invalid: [404, "邀请链接无效"],
  invite_expired: [410, "邀请链接已过期"],
  invite_revoked: [410, "邀请链接已被撤销"],
  room_full: [409, "房间人数已满"],
  ai_busy: [409, "CoCraft AI 正在处理上一项请求，请稍后再试"],
  ai_capacity: [503, "全站 CoCraft AI 任务已满，请稍后再试"],
  model_not_configured: [422, "请先填写个人网关地址和对话模型"],
  model_incompatible: [422, "当前模型缺少任务需要的能力，请选择支持该能力的模型"],
  default_model_unavailable: [422, "管理员还没有配置默认模型"],
  room_ai_unavailable: [422, "管理员尚未配置 CoCraft AI"],
  quota_exceeded: [429, "今天的共享 AI 额度已用完"],
  quota_exceeded_global: [429, "今天的全站共享 AI 额度已用完"],
  user_gateway_disabled: [403, "管理员关闭了自定义网关"],
  gateway_url_invalid: [400, "网关地址必须是 HTTPS 公网地址，且不能包含凭据、查询参数或片段"],
  gateway_key_required: [400, "网关地址已更换，请重新填写或显式清空密钥"],
  gateway_unreachable: [502, "无法读取模型列表，请检查网关地址、网络和密钥"],
  not_streaming: [409, "这条回复已经结束"],
  cannot_retry: [409, "这条回复不能重试"],
  branch_changed: [409, "当前对话分支已切换，请确认后重新发送。"],
  work_edit_busy: [409, "已经有人在编辑这份作品"],
  work_edit_expired: [409, "实时编辑会话已结束"],
  owner_cannot_leave: [409, "房主不能离开房间"],
  block_invalid: [400, "块内容无效"],
  cannot_undo: [409, "不能撤回作品的初始版本"],
  conflict: [409, "草稿与主线存在冲突"],
  head_changed: [409, "主线刚刚更新，请刷新后重试"],
  goal_changed: [409, "共同目标已更新，请核对当前版本后再保存"],
  task_changed: [409, "任务刚刚有变化，请核对后再操作"],
  task_state: [409, "任务当前状态不能执行这个操作"],
  task_taken: [409, "这项任务已经有人领取"],
  no_draft: [404, "你还没有这份作品的草稿"],
  nothing_to_push: [409, "草稿和主线没有差异"],
  not_implemented: [501, "此操作尚未实现"],
  stale_base: [409, "草稿的基线不属于这个作品"],
};

export function fail(code, message, details) {
  const [status, fallback] = errors[code];
  const error = new HttpError(status, message ?? fallback, code);
  if (details) error.details = details;
  throw error;
}

export function securityHeaders(res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
}

const firstHeader = value => value?.split(",")[0].trim();

export function requestNetwork(req, config, isWrite) {
  const forwardedHost = config.trustProxy && firstHeader(req.headers["x-forwarded-host"]);
  const forwardedProto = config.trustProxy && firstHeader(req.headers["x-forwarded-proto"]);
  const proto = forwardedProto || (req.socket.encrypted ? "https" : "http");
  const authority = forwardedHost || req.headers.host;
  if (!["https", "http"].includes(proto) || !authority || /[\s/@?#\\%,]/.test(authority)) fail("bad_origin");

  let host;
  try { host = new URL(`${proto}://${authority}`).host; }
  catch { fail("bad_origin"); }
  if (config.hosts.size && !config.hosts.has(host)) fail("bad_origin");

  const origin = req.headers.origin;
  let originURL;
  if (isWrite) {
    try { originURL = new URL(origin); }
    catch { fail("bad_origin"); }
    if (!["http:", "https:"].includes(originURL.protocol) || origin !== originURL.origin) fail("bad_origin");
    const valid = config.origins.size ? config.origins.has(origin) : originURL.host === host;
    if (!valid) fail("bad_origin");
  }

  const forwardedIP = config.trustProxy && firstHeader(req.headers["x-forwarded-for"]);
  const ip = isIP(forwardedIP || "") ? forwardedIP : req.socket.remoteAddress ?? "unknown";
  const configuredHttps = config.origins.has(`https://${host}`) && !config.origins.has(`http://${host}`);
  const secure = proto === "https"
    || (!forwardedProto && (originURL ? originURL.protocol === "https:" : configuredHttps));
  return { ip, secure };
}

export function validated(schema, value) {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const field = parsed.error.issues[0]?.path.join(".");
  fail("invalid_input", field ? `字段 ${field} 的格式或长度无效` : undefined);
}

export function requireJson(req) {
  const type = req.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (type !== "application/json") fail("invalid_input", "请求需要 application/json");
}

export async function payload(req, schema, byteLimit = 64 * 1024) {
  let body;
  try {
    const bytes = await readBody(req, byteLimit, { destroyOnReturn: false });
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    fail("invalid_input", error instanceof HttpError ? error.message : "JSON 格式无效");
  }
  return validated(schema, body);
}

export function sendError(res, error) {
  if (res.destroyed) return;
  if (res.headersSent) { res.destroy(); return; }
  if (error instanceof HttpError) {
    const code = error.code ?? (error.status === 404 ? "not_found" : "invalid_input");
    return json(res, error.status, { error: { code, message: error.message }, ...error.details });
  }
  // Error objects from upstream libraries can contain credentials and request bodies.
  console.error("Hosted 请求处理失败");
  json(res, 500, { error: { code: "internal_error", message: "服务暂时无法处理请求" } });
}
