import { HarnessErrorData } from "../schemas/contracts.mjs";

/** @type {Record<string, [boolean, string]>} */
const errors = {
  invalid_input: [false, "运行输入格式无效"],
  forbidden: [false, "没有执行此操作的权限"],
  not_found: [false, "没有找到这项运行"],
  conflict: [true, "运行状态已更新，请刷新后重试"],
  cancelled: [false, "运行已取消"],
  interrupted: [true, "服务重启，回复中断"],
  model_timeout: [true, "模型回复超时，请稍后重试"],
  model_authentication: [false, "模型网关认证失败，请检查模型设置"],
  model_rate_limited: [true, "模型网关请求过于频繁，请稍后重试"],
  model_incompatible: [false, "当前模型缺少任务需要的能力，请选择支持该能力的模型"],
  model_network: [true, "模型网关连接失败，请稍后重试"],
  model_context_limit: [false, "模型上下文超出限制，请缩小输入范围"],
  model_provider: [true, "模型供应商暂时不可用，请稍后重试"],
  model_content_filtered: [false, "模型未能提供符合内容限制的回复"],
  model_output_limit: [false, "模型输出达到限制，请缩小任务范围"],
  model_step_limit: [false, "模型执行达到最大步数，任务未完成"],
  run_timeout: [true, "运行超过执行期限，已终止"],
  model_error: [true, "模型未能完成请求，请稍后重试"],
  internal_error: [false, "服务暂时无法处理请求"],
  invalid_transition: [false, "当前状态不允许这个操作"],
  resume_not_ready: [false, "恢复条件尚未满足"],
  approval_expired: [false, "审批已过期，运行已终止"],
  approval_denied: [false, "这项操作未获批准"],
  budget_exceeded: [false, "没有足够的已授权预算，运行已终止"],
  external_failed: [false, "外部任务失败，运行已终止"],
  tool_error: [false, "工具调用未能完成"],
  tool_timeout: [true, "工具调用超时"],
  tool_invalid_output: [false, "工具返回了无法读取的结果"],
  tool_result_unknown: [false, "工具结果需要核实"],
  tool_output_limit: [false, "资料大小超过本轮工具读取上限"],
  cancellation_failed: [false, "未能确认取消，运行已失败"],
  storage_busy: [true, "存储暂时繁忙，请稍后重试"],
  event_gap: [true, "运行事件不完整，请从已确认位置重新读取"],
  event_conflict: [false, "运行事件内容冲突，请重新加载并检查记录"],
  sensitive_data: [false, "内容包含不可持久化的凭据字段或已知密钥"],
};

export class HarnessError extends Error {
  /** @param {string} code
   * @param {{traceId?: string, cause?: unknown}} options */
  constructor(code, { traceId = globalThis.crypto.randomUUID(), cause } = {}) {
    const [retryable, userMessage] = Object.hasOwn(errors, code) ? errors[code] : errors.internal_error;
    super(userMessage, { cause });
    this.name = "HarnessError";
    const data = HarnessErrorData.parse({
      code: Object.hasOwn(errors, code) ? code : "internal_error", retryable, userMessage, traceId,
    });
    this.code = data.code;
    this.retryable = data.retryable;
    this.userMessage = data.userMessage;
    this.traceId = data.traceId;
  }

  toJSON() {
    return { code: this.code, retryable: this.retryable, userMessage: this.userMessage };
  }
}

export function publicError(error) {
  // Project only allowlisted messages; upstream Error/cause may contain credentials.
  return (error instanceof HarnessError ? new HarnessError(error.code) : new HarnessError("internal_error")).toJSON();
}
